/**
 * The Export dialog on the core: the engine renders the song (`render song
 * ...`), the dialog shows how far it got and what the engine said, can stop
 * it, shows a refusal as the engine said it, and delivers the file: a browser
 * fetches and downloads it, the desktop app copies it to where the person saves
 * it. The form is the one off the core.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let native = false;
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('../../../ai/tauri', () => ({ isTauri: () => native, openExternal: vi.fn(), getInvoke: () => null }));
vi.mock('../../../keymap/useKeymap', () => ({ useModalKeymap: vi.fn(), useBindingSet: vi.fn() }));

import { CoreSession } from '../../../core/CoreSession';
import { useCoreRuntime } from '../../../core/coreRuntime';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { FakeEngine } from '../../../core/__tests__/fakeEngine';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { ExportDialog } from '../ExportDialog';
import { ExportHost } from '../ExportHost';

const arrangement = {
    name: 'Test song',
    ppq: 960,
    tempoBpm: 120,
    timeSignature: [4, 4],
    tracks: [{ id: 'keys', ref: 'keys', name: 'Keys', clips: [{ id: 'one', sourceId: 'one' }] }],
    sources: {},
    locations: [],
} as unknown as Arrangement;

const HASH = 'cd'.repeat(32);
const PATH = `/home/me/songs/p.oj.blobs/${HASH}`;
const rendered = (fields: Partial<Record<string, string>> = {}) => {
    const all = { seconds: '2.500000', main: '2.000000', frames: '120000', rate: '48000', channels: '2', bits: '24', format: 'wav', bytes: '720044', peak: '0.500000', peak_db: '-6.02', clipped: '0', ...fields };
    return `rendered 1 blob:${HASH}:Test_song.${all.format} "${PATH}" ${Object.entries(all).map(([k, v]) => `${k}=${v}`).join(' ')}`;
};

let engine: FakeEngine;
let session: CoreSession;
let running = false;
const clicked: string[] = [];

async function onEngine(at: string) {
    window.history.replaceState(null, '', at);
    engine = new FakeEngine();
    running = false;
    engine.reply = (line) => {
        if (line === 'render cancel') return running ? ['cancelling 1'] : null;
        if (line.startsWith('render ')) {
            running = true;
            return [`rendering 1 ${line.slice('render '.length)}`];
        }
        if (line === `fetch ${HASH}`) return [`blob ${HASH} 4 0 UklGRg==`];
        return null;
    };
    session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false, autoLoad: false });
    await session.connect();
    useCoreRuntime.setState({ binding: { session } as unknown as CoreGraphBinding, status: 'live' });
}

const asked = () => engine.heard.map((h) => h.line);
const say = (line: string) => act(async () => {
    engine.tellAll(line);
    await new Promise((resolve) => setTimeout(resolve, 0));
});

beforeEach(() => {
    clicked.length = 0;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this.download);
    });
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
});

afterEach(() => {
    cleanup();
    session?.close();
    useCoreRuntime.setState({ binding: null, status: 'idle' });
    window.history.replaceState(null, '', '/');
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    native = false;
    vi.restoreAllMocks();
    vi.clearAllMocks();
});

function open() {
    return render(<ExportDialog open arrangement={arrangement} onClose={vi.fn()} />);
}

async function exportNow() {
    await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Export song' }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await vi.waitFor(() => expect(asked().some((l) => l.startsWith('render '))).toBe(true));
}

describe('Export on the core, in a browser', () => {
    it('offers every format the engine writes, renders with the engine, shows progress and notes, and downloads the file', async () => {
        await onEngine('/?core=1');
        open();
        expect(screen.queryByText('Browser export')).toBeNull();
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Export format' })).getByRole('tab', { name: 'FLAC' }));
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Bit depth' })).getByRole('tab', { name: '16-bit' }));
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Export tail' })).getByRole('tab', { name: 'Fixed' }));
        await exportNow();
        expect(asked()).toContain('render song tail=2 rate=48000 bits=16 format=flac name=Test_song.flac');

        await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Stop export' })).toBeEnabled());
        await say('render 1 progress 0.400 1.00');
        expect(screen.getByRole('progressbar', { name: 'Song export progress' })).toHaveAttribute('aria-valuenow', '40');
        expect(screen.getByText('0:01 made')).toBeInTheDocument();
        await say('render 1 note "audio.in mic heard silence: a render takes no input"');
        expect(within(screen.getByLabelText('Notes from the engine')).getByText('audio.in mic heard silence: a render takes no input')).toBeInTheDocument();

        await say(rendered({ format: 'flac', bits: '16', clipped: '3', peak_db: '0.20' }));
        await vi.waitFor(() => expect(screen.getByLabelText('Export statistics')).toBeInTheDocument());
        expect(asked()).toContain(`fetch ${HASH}`);
        expect(clicked).toEqual(['Test song.flac']);
        const report = screen.getByLabelText('Export statistics');
        expect(within(report).getByText('Exported, but it clipped')).toBeInTheDocument();
        expect(within(report).getByText('0:02.50')).toBeInTheDocument();
        expect(within(report).getByText('0.20 dBFS')).toBeInTheDocument();
        expect(within(report).getByText('3')).toBeInTheDocument();
        expect(within(report).getByText('Test song.flac')).toBeInTheDocument();
        // The note stays beside the report.
        expect(screen.getByLabelText('Notes from the engine')).toBeInTheDocument();
    });

    it('says plainly, with the path, when the file is too large for a page to take', async () => {
        await onEngine('/?core=1');
        open();
        await exportNow();
        await say(rendered({ bytes: String(300 * 1024 * 1024) }));
        await vi.waitFor(() => expect(screen.getByLabelText('Export statistics')).toBeInTheDocument());
        expect(screen.getByText(`The file is 300 MiB, more than the 256 MiB a page can take from the engine. It is on this computer at ${PATH}`)).toBeInTheDocument();
        expect(asked().some((l) => l.startsWith('fetch'))).toBe(false);
        expect(clicked).toEqual([]);
    });

    it('stops the render with render cancel', async () => {
        await onEngine('/?core=1');
        open();
        await exportNow();
        await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Stop export' })).toBeEnabled());
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Stop export' }));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        await vi.waitFor(() => expect(asked()).toContain('render cancel'));
        await say('render 1 cancelled');
        expect(screen.getByText('The export was stopped. Nothing was saved.')).toBeInTheDocument();
        expect(screen.queryByLabelText('Export statistics')).toBeNull();
        expect(screen.getByRole('button', { name: 'Export song' })).toBeEnabled();
    });

    it('shows the engine\'s refusal as it is when another page renders, and a failure with its reason', async () => {
        await onEngine('/?core=1');
        const reason = 'render 4 is under way: one render at a time; its rendered line says when it is done, or say render cancel';
        engine.refuse = (line) => (line.startsWith('render ') ? reason : null);
        open();
        await exportNow();
        await vi.waitFor(() => expect(screen.getByText(reason)).toBeInTheDocument());
        await exportNow();
        await say('render 1 failed "the song has no clip, so it has no length"');
        expect(screen.getByText('the song has no clip, so it has no length')).toBeInTheDocument();
    });
});

describe('Export on the core, in the desktop app', () => {
    function desktop(answer: (args: Record<string, unknown>) => unknown) {
        native = true;
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => (command === 'core_save_render' ? answer(args ?? {}) : null));
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: async () => () => {} } };
        return invoke;
    }

    it('copies the rendered file to where the person saves it, and asks for no folder first', async () => {
        await onEngine('/?core=1&desktop=1');
        let fetched = false;
        const invoke = desktop(() => {
            fetched = asked().some((l) => l.startsWith('fetch'));
            return '/home/me/Music/Test song.wav';
        });
        open();
        expect(screen.queryByLabelText('Destination folder')).toBeNull();
        await exportNow();
        expect(asked()).toContain('render song tail=auto rate=48000 bits=24 format=wav name=Test_song.wav');
        await say(rendered());
        await vi.waitFor(() => expect(screen.getByLabelText('Export statistics')).toBeInTheDocument());
        expect(invoke).toHaveBeenCalledWith('core_save_render', { file: PATH, name: 'Test song.wav' });
        expect(screen.getByText('/home/me/Music/Test song.wav')).toBeInTheDocument();
        // The engine's copy is not fetched for that: the app copies it from the path. How loud it is, is listened for after.
        expect(fetched).toBe(false);
        expect(screen.queryByRole('button', { name: 'Save as…' })).toBeNull();
    });

    it('saves the song and each track into a folder the person picks', async () => {
        await onEngine('/?core=1&desktop=1');
        const invoke = desktop(() => null);
        invoke.mockImplementation(async (command: string) => (command === 'core_save_renders' ? '/home/me/Music/Test song' : null));
        open();
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Files to export' })).getByRole('tab', { name: 'The song and each track' }));
        await exportNow();
        await say(rendered());
        await vi.waitFor(() => expect(asked()).toContain('render song tail=0.5 rate=48000 bits=24 format=wav only=keys name=01_Keys.wav'));
        await say(rendered());
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('core_save_renders', {
            files: [{ file: PATH, name: 'Test song.wav' }, { file: PATH, name: '01 Keys.wav' }], written: [], folder: 'Test song',
        }));
        expect(await screen.findByText('/home/me/Music/Test song')).toBeInTheDocument();
    });

    it('saves a project for another program as one file, with the sounds the engine keeps and the notes', async () => {
        await onEngine('/?core=1&desktop=1');
        const LOOP = 'ef'.repeat(32);
        const before = engine.reply;
        engine.reply = (line) => (line === 'blobs' ? [`stored ${LOOP} 4 here "loop.wav" -`] : before!(line));
        const invoke = desktop(() => null);
        invoke.mockImplementation(async (command: string) => (command === 'core_save_packed' ? '/home/me/Music/Test song.dawproject' : null));
        const song = {
            ...arrangement,
            tracks: [{ id: 'keys', ref: 'keys', name: 'Keys', clips: [{ id: 'c1', sourceId: 'loop', startTick: 0, lengthTick: 960 }, { id: 'c2', sourceId: 'riff', startTick: 960, lengthTick: 960 }, { id: 'c3', sourceId: 'lost', startTick: 1920, lengthTick: 960 }] }],
            sources: {
                loop: { id: 'loop', kind: 'audio', name: 'Loop', assetId: 'a', frames: 48000, sampleRate: 48000, channels: 1, blob: `blob:${LOOP}:loop.wav` },
                lost: { id: 'lost', kind: 'audio', name: 'Lost', assetId: 'b', frames: 48000, sampleRate: 48000, channels: 1, blob: `blob:${'ab'.repeat(32)}:lost.wav` },
                riff: { id: 'riff', kind: 'midi', name: 'Riff', lengthTick: 960, notes: [{ tick: 0, durTick: 960, pitch: 60, vel: 100 }] },
            },
        } as unknown as Arrangement;
        render(<ExportDialog open arrangement={song} onClose={vi.fn()} />);
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Export format' })).getByRole('tab', { name: 'FLAC' }));
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Files to export' })).getByRole('tab', { name: 'For another program' }));
        expect(within(screen.getByRole('tablist', { name: 'Export format' })).queryByRole('tab', { name: 'FLAC' })).toBeNull();
        await exportNow();
        await say(rendered());
        await vi.waitFor(() => expect(asked()).toContain('render song tail=0.5 rate=48000 bits=24 format=wav only=keys name=01_Keys.wav'));
        await say(rendered());
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('core_save_packed', {
            files: [{ file: PATH.replace(HASH, LOOP), name: 'audio/Loop.wav' }, { file: PATH, name: 'audio/Keys.wav' }],
            written: [{ name: 'metadata.xml', base64: expect.any(String) }, { name: 'project.xml', base64: expect.any(String) }],
            name: 'Test song.dawproject',
        }));
        const { written } = invoke.mock.calls.at(-1)![1] as { written: { base64: string }[] };
        expect(atob(written[1]!.base64)).toContain('<Note time="0" duration="1" channel="0" key="60"');
        expect(await screen.findByText('/home/me/Music/Test song.dawproject')).toBeInTheDocument();
        expect(screen.getByText('The project is without the sound of Lost, which is not here. The tracks have it.')).toBeInTheDocument();
    });

    it('keeps the file beside the patch when the person cancels the save, and offers to save it again', async () => {
        await onEngine('/?core=1&desktop=1');
        let next: string | null = null;
        const invoke = desktop(() => next);
        open();
        await exportNow();
        await say(rendered());
        await vi.waitFor(() => expect(screen.getByText('Not saved yet. The file is kept beside the patch at:')).toBeInTheDocument());
        expect(screen.getByText(PATH)).toBeInTheDocument();
        next = '/home/me/Music/again.wav';
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Save as…' }));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(invoke).toHaveBeenCalledTimes(2);
        expect(screen.getByText('/home/me/Music/again.wav')).toBeInTheDocument();
        expect(screen.queryByText('Not saved yet. The file is kept beside the patch at:')).toBeNull();
    });
});

describe('Export on the core, a save asked for again', () => {
    it('holds the dialog while it runs, so a newer export cannot start under it', async () => {
        await onEngine('/?core=1&desktop=1');
        native = true;
        let answer: (to: string | null) => void = () => {};
        const invoke = vi.fn((command: string) => (command === 'core_save_render' ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(null)));
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: async () => () => {} } };
        open();
        await exportNow();
        await say(rendered());
        await act(async () => { answer(null); await new Promise((resolve) => setTimeout(resolve, 0)); });
        await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Save as…' })).toBeEnabled());
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Save as…' }));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        // The save dialog is open: no second save, and no new export.
        expect(screen.getByRole('button', { name: 'Save as…' })).toBeDisabled();
        expect(screen.getByText('Exporting…').closest('button')).toBeDisabled();
        await act(async () => { answer('/home/me/Music/late.wav'); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(screen.getByText('/home/me/Music/late.wav')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Export song' })).toBeEnabled();
        expect(invoke).toHaveBeenCalledTimes(2);
    });
});

describe('Export host on the core', () => {
    it('opens the dialog in the desktop app and while the song plays, and a render another page started pops nothing', async () => {
        await onEngine('/?core=1&desktop=1');
        useArrangementStore.setState({ arrangement, isPlaying: true });
        render(<ExportHost />);
        await say('render 9 progress 0.500 1.00');
        await say(rendered());
        expect(screen.queryByRole('dialog')).toBeNull();
        act(() => { window.dispatchEvent(new Event('openjammer:export-as')); });
        expect(toast).not.toHaveBeenCalled();
        expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });
});
