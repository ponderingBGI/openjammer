/**
 * The Export dialog in a page that runs its own engine (`?core=web`): the
 * song is rendered in a worker of its own (`webRender.ts`, stood in for
 * here), the dialog shows how far it got, can stop it, says why one was not
 * made, and hands the file over as a download.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('../../../keymap/useKeymap', () => ({ useModalKeymap: vi.fn(), useBindingSet: vi.fn() }));

/** The renders asked for, each with a way to say how it went. */
const renders = vi.hoisted(() => [] as Array<{ ask: unknown; name: string; follow: { onProgress?: (f: number, s: number) => void }; end: (outcome: unknown) => void; cancelled: boolean }>);
vi.mock('../../../core/web/webRender', async (real) => ({
    ...(await real<typeof import('../../../core/web/webRender')>()),
    renderInPage: (ask: unknown, name: string, follow: { onProgress?: (f: number, s: number) => void }) => {
        let end: (outcome: unknown) => void = () => {};
        const done = new Promise((resolve) => (end = resolve));
        const job = { ask, name, follow, end, cancelled: false };
        renders.push(job);
        return {
            done,
            cancel: () => {
                job.cancelled = true;
                end({ status: 'cancelled', notes: [] });
            },
        };
    },
}));

/** How loud the file handed over is: the browser reads it, which this one cannot. */
const listen = vi.hoisted(() => vi.fn(async (): Promise<number | null> => null));
vi.mock('../fileLoudness', () => ({ fileLoudness: listen }));

import { renderedOf } from '../../../core/web/webRender';
import type { Arrangement } from '../../../song/types';
import { ExportDialog } from '../ExportDialog';

const arrangement = { name: 'Test song', ppq: 960, tempoBpm: 120, timeSignature: [4, 4], tracks: [], sources: {}, locations: [] } as unknown as Arrangement;
const clicked: string[] = [];

beforeEach(() => {
    renders.length = 0;
    clicked.length = 0;
    window.history.replaceState(null, '', '/?core=web');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicked.push(this.download);
    });
    Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() });
});

afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
});

async function exportNow() {
    render(<ExportDialog open arrangement={arrangement} onClose={vi.fn()} />);
    await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Export song' }));
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await vi.waitFor(() => expect(renders).toHaveLength(1));
    return renders[0]!;
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

describe('Export in a page that runs its own engine', () => {
    it('renders in a worker with the settings chosen, shows progress, and downloads the file', async () => {
        render(<ExportDialog open arrangement={arrangement} onClose={vi.fn()} />);
        // FLAC is written in the page too.
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Export format' })).getByRole('tab', { name: 'FLAC' }));
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Bit depth' })).getByRole('tab', { name: '16-bit' }));
        cleanup();
        const job = await exportNow();
        expect(job.ask).toEqual({ length: 'song', tail: 'auto', rate: 48000, bits: '24', format: 'wav', name: 'Test song.wav' });
        expect(job.name).toBe('Test song.wav');
        await act(async () => job.follow.onProgress?.(0.4, 1));
        expect(screen.getByRole('progressbar', { name: 'Song export progress' })).toHaveAttribute('aria-valuenow', '40');
        expect(screen.getByText('0:01 made')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Stop export' })).toBeEnabled();

        const line = 'rendered seconds=2.500000 main=2.000000 frames=120000 rate=48000 channels=2 bits=24 format=wav head=44 bytes=720044 peak=0.500000 peak_db=-6.02 clipped=0';
        job.end({ status: 'rendered', rendered: renderedOf(line, 'Test song.wav'), file: new Blob(['RIFF']), notes: ['this page does not hold its bytes'] });
        await settle();
        expect(clicked).toEqual(['Test song.wav']);
        const report = screen.getByLabelText('Export statistics');
        expect(within(report).getByText('0:02.50')).toBeInTheDocument();
        expect(within(report).getByText('Test song.wav')).toBeInTheDocument();
        expect(within(screen.getByLabelText('Notes from the engine')).getByText('this page does not hold its bytes')).toBeInTheDocument();
    });

    it('says how loud the file is once it was listened through, and nothing when that is not known', async () => {
        const done = { status: 'rendered', rendered: renderedOf('rendered seconds=2.5 main=2.000000 frames=120000 rate=48000 channels=2 bits=24 format=wav bytes=4 peak=0.5 peak_db=-6.02 clipped=0', 'x'), file: new Blob(['RIFF']), notes: [] };
        let say: (lufs: number | null) => void = () => {};
        listen.mockImplementation(() => new Promise((resolve) => (say = resolve)));
        const job = await exportNow();
        job.end(done);
        await settle();
        const report = () => within(screen.getByLabelText('Export statistics'));
        expect(report().getByText('Loudness').nextSibling).toHaveTextContent('…');
        await act(async () => say(-14.23));
        expect(report().getByText('-14.2 LUFS')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Export song' }));
        await vi.waitFor(() => expect(renders).toHaveLength(2));
        renders[1]!.end(done);
        await settle();
        await act(async () => say(null));
        expect(report().queryByText('Loudness')).toBeNull();
        listen.mockImplementation(async () => null);
    });

    it('gives the song and each of its tracks as one zip, and a stop between two files stops', async () => {
        const track = (id: string) => ({ id, ref: id, name: id, clips: [{ id: `${id}-c`, sourceId: 's', startTick: 0, durTick: 960 }] });
        const two = { ...arrangement, tracks: [track('Bass'), track('Lead')] } as unknown as Arrangement;
        render(<ExportDialog open arrangement={two} onClose={vi.fn()} />);
        fireEvent.click(within(screen.getByRole('tablist', { name: 'Files to export' })).getByRole('tab', { name: 'The song and each track' }));
        expect(screen.getByLabelText('Estimated export size')).toHaveTextContent('3 files');
        const done = { status: 'rendered', rendered: renderedOf('rendered seconds=2.5 main=2.000000 frames=120000 rate=48000 channels=2 bits=24 format=wav bytes=4 peak=0.5 peak_db=-6.02 clipped=0', 'x'), file: new Blob(['RIFF']), notes: [] };
        fireEvent.click(screen.getByRole('button', { name: 'Export song' }));
        for (const [n, only] of [undefined, 'Bass', 'Lead'].entries()) {
            await vi.waitFor(() => expect(renders).toHaveLength(n + 1));
            expect((renders[n]!.ask as { only?: string }).only).toBe(only);
            await act(async () => renders[n]!.end(done));
        }
        await vi.waitFor(() => expect(clicked).toEqual(['Test song.zip']));
        expect(within(screen.getByLabelText('Export statistics')).getByText('Test song.zip')).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Export song' }));
        await vi.waitFor(() => expect(renders).toHaveLength(4));
        // The song is done as Stop is pressed: no track is begun after it.
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Stop export' }));
            renders[3]!.end(done);
        });
        expect(await screen.findByText(/Nothing was saved/)).toBeInTheDocument();
        expect(renders).toHaveLength(4);
        expect(clicked).toHaveLength(1);
    });

    it('stops the render when asked, and saves nothing', async () => {
        const job = await exportNow();
        fireEvent.click(screen.getByRole('button', { name: 'Stop export' }));
        await settle();
        expect(job.cancelled).toBe(true);
        expect(screen.getByText(/Nothing was saved/)).toBeInTheDocument();
        expect(clicked).toEqual([]);
    });

    it('says why a song was not rendered, as the engine said it', async () => {
        const job = await exportNow();
        job.end({ status: 'failed', why: 'the song has no clip, so it has no end', notes: [] });
        await settle();
        expect(screen.getByText('the song has no clip, so it has no end')).toBeInTheDocument();
        expect(clicked).toEqual([]);
    });
});
