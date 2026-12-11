/**
 * Studio's screen: one generator and its pictures, no nodes. Its roles and
 * names, the field focused when it opens, almost no words; the first Make
 * adding a generator (the first allowed kind) as one edit; Allow shown when
 * none is allowed; nothing offered in a page; a row of takes by "how many",
 * with Stop and a failure in the middle; several generators; the contact
 * sheet, going back, and a take saved by D; ComfyUI's More as rows, and an
 * exact size winning over the shape.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const flows = vi.hoisted(() => ({
    addReference: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as { ok: true } | { ok: false; why: string }),
    goBackToTake: vi.fn(async (..._args: unknown[]) => 'changed' as string),
    takeFile: vi.fn(async (..._args: unknown[]) => new Uint8Array([137, 80, 78, 71]) as Uint8Array | null),
}));
vi.mock('../../../core/corePhotos', async (original) => ({ ...(await original<typeof import('../../../core/corePhotos')>()), ...flows }));

import { getHintState, resetHints } from '@openjammer/oj-ui';
import StudioSurface from '../StudioSurface';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { CoreValueHub } from '../../../core/coreValues';
import type { CoreNotice } from '../../../core/coreGraph';
import { _forgetPicturesForTests } from '../../../core/corePictureFeed';
import { setAllowWorker, type AllowSaid } from '../../../core/corePictures';
import { _forgetJobsForTests, parseJobNews } from '../../../core/coreJobs';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { emptyOverlay, projectGraph, type CoreModel } from '../../../core/projection';
import { docFromLines, type Kind } from '../../../core/protocol';
import { useGraphStore } from '../../../store/graphStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import { resolveKeydown } from '../../../keymap/arbiter';
import shipped from '../../../core/__tests__/fixtures/kinds.json';

const BASE = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
/** The shipped kinds, with ChatGPT and Gemini (and ComfyUI and the images API) allowed or not. */
const kindsWith = (allowed: { codex?: boolean; banana?: boolean; comfyui?: boolean; openai?: boolean }) => new Map([...BASE].map(([id, kind]) => [id,
    id === 'picture.codex' ? { ...kind, allowed: allowed.codex ?? false } : id === 'picture.banana' ? { ...kind, allowed: allowed.banana ?? false }
        : id === 'picture.comfyui' ? { ...kind, allowed: allowed.comfyui ?? false } : id === 'picture.openai' ? { ...kind, allowed: allowed.openai ?? false } : kind]));
const H = (digit: string) => digit.repeat(64);

const heard = new Map<string, Set<(...args: unknown[]) => void>>();
let results: string[] = [];
/** Whether an edit came since the last press: the engine then starts a job; else the picture is for these inputs already. */
let edited = false;
const session = {
    values: new Map<string, string>(),
    patch: docFromLines([]),
    layout: docFromLines([]),
    kinds: kindsWith({ codex: true }) as ReadonlyMap<string, Kind>,
    insides: new Map(),
    on: (event: string, listener: (...args: unknown[]) => void) => {
        if (!heard.has(event)) heard.set(event, new Set());
        heard.get(event)!.add(listener);
        return () => heard.get(event)?.delete(listener);
    },
    watch: async () => ({ ok: true, lines: [], reasons: [] }),
    unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
    blobs: vi.fn(async () => []),
    request: vi.fn(async (line: string) => {
        if (line === 'jobs') return { ok: true, lines: [], reasons: [] };
        if (line.startsWith('cancel ')) return { ok: true, lines: [], reasons: [] };
        if (line.startsWith('make ')) {
            const what = edited ? 'started' : 'done';
            edited = false;
            return { ok: true, lines: [{ head: 'making', rest: `${line.slice('make '.length)} ${what}` }], reasons: [] };
        }
        if (line.startsWith('results ')) return { ok: true, lines: results.map((rest) => ({ head: 'result', rest })), reasons: [] };
        const [, ref] = line.split(' ');
        return { ok: true, lines: [{ head: 'pixels', rest: `${ref} 0x0` }], reasons: [] };
    }),
};
const notices = new Set<(notice: CoreNotice) => void>();
const setInput = vi.fn(async (..._args: unknown[]) => {
    edited = true;
    return true;
});
/** The presses asked (`make <node>`). */
const presses = () => session.request.mock.calls.filter(([line]) => String(line).startsWith('make '));
const swapKind = vi.fn(async () => ({ ok: true, undo: [], reasons: [] }));
/** The lines each edit asked for, built against the model as it is. */
const edits: Array<{ label: string; lines: string[] }> = [];
let model: CoreModel;

/** Serve a patch: the session holds it, the canvas's store shows it. */
function serve(lines: string[], kinds: ReadonlyMap<string, Kind> = session.kinds) {
    session.kinds = kinds;
    model = { kinds, patch: docFromLines(lines), layout: docFromLines([]) };
    session.patch = model.patch;
    useGraphStore.setState({ nodes: projectGraph(model, emptyOverlay()).nodes });
}

const applyEdit = vi.fn(async (build: (m: CoreModel, claimed: ReadonlySet<string>) => string[] | null, label: string) => {
    const lines = build(model, new Set()) ?? [];
    edits.push({ label, lines });
    // The engine takes it: the patch now holds the new node.
    const patchLines = lines.filter((line) => !line.startsWith('layout '));
    const before = [...model.patch.nodes].map(([id, node]) => `node ${id} ${node.kind}${[...node.sets].map(([p, v]) => ` ${p}=${v}`).join('')}`);
    serve([...before, ...patchLines], model.kinds);
    return { ok: true, undo: [], reasons: [], lines };
});

/** The engine says a line of job news (`job codex started`). */
function tell(line: string) {
    const read = parseJobNews(line.replace(/^job /, ''))!;
    act(() => heard.get('job')?.forEach((listener) => listener(read.node, read.news)));
}

const settle = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
});

async function studio(lines: string[], kinds = kindsWith({ codex: true })) {
    serve(lines, kinds);
    const shown = render(<StudioSurface active visible />);
    await settle();
    await settle();
    return shown;
}

const field = () => screen.getByRole('textbox', { name: 'Describe a picture' });
const make = () => document.querySelector<HTMLElement>('[data-picture-make]')!;
const stage = () => document.querySelector<HTMLElement>('[data-studio-state]')!;

/** The words a person reads: without what only a screen reader hears, and without the field. */
function visibleWords(element: HTMLElement): string[] {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[hidden], .sr-only, textarea').forEach((hidden) => hidden.remove());
    return (copy.textContent ?? '').split(/\s+/).filter(Boolean);
}

beforeEach(() => {
    _resetCoreModeForTests(true);
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], () => {});
    const binding = {
        session,
        setInput,
        swapKind,
        applyEdit,
        // The binding's press: `make <node>`, sent right behind the edits asked before it;
        // `make <node> if-ok` when it is for the edit just before it.
        press: (node: string, afterEdit = false) => session.request(afterEdit ? `make ${node} if-ok` : `make ${node}`),
        onNotice: (listener: (notice: CoreNotice) => void) => {
            notices.add(listener);
            return () => notices.delete(listener);
        },
    };
    useCoreRuntime.setState({ hub, binding: binding as never, status: 'live' });
    useUiViewStore.setState({ surface: 'studio', studioNodeId: null, studioPick: 0, studioKind: null });
});

afterEach(() => {
    cleanup();
    resetHints();
    setInput.mockClear();
    swapKind.mockClear();
    applyEdit.mockClear();
    Object.values(flows).forEach((flow) => flow.mockClear());
    edits.length = 0;
    results = [];
    edited = false;
    session.request.mockClear();
    session.values.clear();
    _forgetPicturesForTests(session);
    _forgetJobsForTests(session);
    heard.clear();
    notices.clear();
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle', engine: undefined });
    useGraphStore.setState({ nodes: new Map() });
    _resetCoreModeForTests(undefined);
    window.history.replaceState(null, '', '/');
});

describe('Studio with no generator yet', () => {
    it('is a quiet frame and one row: named for a screen reader, almost no words, the field has the keyboard', async () => {
        await studio([]);
        const region = screen.getByRole('region', { name: 'Studio' });
        expect(region.dataset.surfaceRoot).toBe('studio');
        expect(stage().dataset.studioState).toBe('empty');
        expect(document.activeElement).toBe(field());
        expect(within(region).getByRole('button', { name: 'Make' })).toBeTruthy();
        expect(within(region).getByRole('group', { name: 'Shape' })).toBeTruthy();
        expect(within(region).getByRole('group', { name: 'References' })).toBeTruthy();
        expect(within(region).getByRole('button', { name: /^Generator: ChatGPT/ })).toBeTruthy();
        // No labels, no headings, no helper sentences: Make and the count are all it says.
        expect(visibleWords(region)).toEqual(['×1Make']);
        expect(region.querySelector('h1, h2, h3, label, [title]')).toBeNull();
        // No status dots: status is a tinted pill.
        expect(region.querySelector('[class*="dot"]')).toBeNull();
        // Nothing asked of the engine while nothing was pressed.
        expect(applyEdit).not.toHaveBeenCalled();
        expect(setInput).not.toHaveBeenCalled();
    });

    it('typing runs nothing; the first Make adds one generator with the words and shape, as one edit', async () => {
        await studio(['node osc audio.osc']);
        fireEvent.change(field(), { target: { value: 'a red boat' } });
        expect(applyEdit).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
        await act(async () => {
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        await settle();
        expect(edits).toHaveLength(1);
        expect(edits[0]!.label).toBe('Add a generator');
        expect(edits[0]!.lines[0]).toBe('node codex picture.codex shape="wide" prompt="a red boat"');
        expect(edits[0]!.lines[1]).toMatch(/^layout node codex place x=\d+ y=\d+$/);
        // Studio shows the generator it made, on the same screen.
        expect(useUiViewStore.getState().studioNodeId).toBe('codex');
        expect(stage().dataset.studioNode).toBe('codex');
        expect(setInput).not.toHaveBeenCalled();
    });

    it('is of the first allowed kind: Gemini when ChatGPT is not allowed', async () => {
        await studio([], kindsWith({ codex: false, banana: true }));
        expect(screen.getByRole('button', { name: /^Generator: Gemini/ })).toBeTruthy();
        fireEvent.change(field(), { target: { value: 'a hill' } });
        await act(async () => {
            fireEvent.click(make());
        });
        expect(edits[0]!.lines[0]).toMatch(/^node banana picture\.banana /);
    });

    it('with none allowed, outside the desktop app: the command to copy in Make\'s place, before anything is asked', async () => {
        await studio([], kindsWith({}));
        expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
        const copy = screen.getByRole('button', { name: 'Copy the command that allows it' });
        expect(copy.dataset.pictureCopyGrant).toBe('oj grant picture.codex');
        expect(screen.queryByRole('button', { name: /Not allowed yet/ })).toBeNull();
        fireEvent.change(field(), { target: { value: 'a red boat' } });
        await act(async () => {
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        expect(applyEdit).not.toHaveBeenCalled();
    });

    it('with none allowed, in the desktop app: Allow in Make\'s place; after a yes, the Enter that asked adds and makes', async () => {
        let yes: (said: AllowSaid) => void = () => {};
        const allowWorker = vi.fn(() => new Promise<AllowSaid>((resolve) => {
            yes = resolve;
        }));
        setAllowWorker(allowWorker);
        useCoreRuntime.setState({ engine: { state: 'running', patch: '/home/me/Songs/one.oj', door: { url: 'ws://127.0.0.1:1', word: 'w' }, pid: 1, restarts: 0 } as never });
        try {
            await studio([], kindsWith({}));
            expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
            expect(screen.getByRole('button', { name: 'Allow' })).toBeTruthy();
            fireEvent.change(field(), { target: { value: 'a red boat' } });
            await act(async () => {
                fireEvent.keyDown(field(), { key: 'Enter' });
            });
            expect(allowWorker).toHaveBeenCalledWith('picture.codex', '/home/me/Songs/one.oj');
            await act(async () => yes('yes'));
            expect(applyEdit).not.toHaveBeenCalled();
            // The engine says `allowed picture.codex`, and the session reads the kinds again (`kinds`).
            await act(async () => {
                serve([], kindsWith({ codex: true }));
                heard.get('kinds')?.forEach((listener) => listener(session.kinds));
            });
            await settle();
            expect(edits).toHaveLength(1);
            expect(edits[0]!.lines[0]).toMatch(/^node codex picture\.codex .*prompt="a red boat"/);
        } finally {
            setAllowWorker(null);
        }
    });

    it('another generator chosen while the dialog is open: its yes adds and makes nothing, for either', async () => {
        let yes: (said: AllowSaid) => void = () => {};
        setAllowWorker(vi.fn(() => new Promise<AllowSaid>((resolve) => {
            yes = resolve;
        })));
        useCoreRuntime.setState({ engine: { state: 'running', patch: '/home/me/Songs/one.oj', door: { url: 'ws://127.0.0.1:1', word: 'w' }, pid: 1, restarts: 0 } as never });
        try {
            // Gemini is allowed; ChatGPT, picked, is not.
            act(() => useUiViewStore.getState().chooseStudioKind('picture.codex'));
            await studio([], kindsWith({ banana: true }));
            expect(screen.getByRole('button', { name: /^Generator: ChatGPT/ })).toBeTruthy();
            fireEvent.change(field(), { target: { value: 'a red boat' } });
            await act(async () => {
                fireEvent.keyDown(field(), { key: 'Enter' });
            });
            // Gemini, chosen while the dialog is open, then ChatGPT again.
            act(() => useUiViewStore.getState().chooseStudioKind('picture.banana'));
            await settle();
            expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
            act(() => useUiViewStore.getState().chooseStudioKind('picture.codex'));
            await settle();
            await act(async () => yes('yes'));
            await act(async () => {
                serve([], kindsWith({ codex: true, banana: true }));
                heard.get('kinds')?.forEach((listener) => listener(session.kinds));
            });
            await settle();
            expect(edits).toHaveLength(0);
            expect(applyEdit).not.toHaveBeenCalled();
        } finally {
            setAllowWorker(null);
            act(() => useUiViewStore.getState().chooseStudioKind(null));
        }
    });

    it('an Allow that fails says why in its pill, on a new generator with no words held', async () => {
        const why = 'in locked mode this computer does not allow a worker: what is allowed is the list in /home/me/.config/openjammer/grants';
        setAllowWorker(vi.fn(async () => {
            throw new Error(why);
        }));
        useCoreRuntime.setState({ engine: { state: 'running', patch: '/home/me/Songs/one.oj', door: { url: 'ws://127.0.0.1:1', word: 'w' }, pid: 1, restarts: 0 } as never });
        try {
            await studio([], kindsWith({}));
            fireEvent.change(field(), { target: { value: 'a red boat' } });
            await act(async () => {
                fireEvent.keyDown(field(), { key: 'Enter' });
            });
            await settle();
            const pill = document.querySelector<HTMLElement>('.studio [data-picture-failure="failed"]');
            expect(pill).toBeTruthy();
            const described = pill!.closest('[aria-describedby]')!.getAttribute('aria-describedby')!.split(' ');
            expect(described.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('locked mode');
            expect(applyEdit).not.toHaveBeenCalled();
        } finally {
            setAllowWorker(null);
        }
    });

    it('with no words, Make keeps the keyboard in the field and asks for nothing', async () => {
        await studio([]);
        make().focus();
        fireEvent.click(make());
        expect(document.activeElement).toBe(field());
        expect(applyEdit).not.toHaveBeenCalled();
    });
});

describe('what cannot work is not offered', () => {
    it('in a page, says the one line and shows no field and no Make', async () => {
        window.history.replaceState(null, '', '/?core=web');
        await studio([]);
        expect(screen.getByText('Pictures need the desktop app').closest('[data-studio-quiet]')).toBeTruthy();
        expect(screen.queryByRole('textbox')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
    });

    it('an engine with no generator kind says so the same way', async () => {
        await studio([], new Map([...BASE].filter(([id]) => !id.startsWith('picture.'))));
        expect(document.querySelector('[data-studio-quiet="none"]')).toBeTruthy();
        expect(screen.queryByRole('textbox')).toBeNull();
    });
});

describe('Studio on a generator', () => {
    const PATCH = ['node codex picture.codex prompt="a boat"'];

    it('Enter makes through the same edit as the card', async () => {
        await studio(PATCH);
        expect(field()).toHaveProperty('value', 'a boat');
        fireEvent.change(field(), { target: { value: 'a red boat' } });
        await act(async () => {
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        expect(setInput).toHaveBeenCalledWith('codex', 'prompt', '"a red boat"', 'Make picture', {});
        // Shift+Enter is a new line, as on the card.
        setInput.mockClear();
        fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
        expect(setInput).not.toHaveBeenCalled();
    });

    it('Enter right behind an edit presses with if-ok, so a refused edit makes nothing', async () => {
        await studio(PATCH);
        fireEvent.change(field(), { target: { value: 'a red boat' } });
        await act(async () => {
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        await settle();
        expect(setInput).toHaveBeenCalledWith('codex', 'prompt', '"a red boat"', 'Make picture', {});
        expect(presses().map(([line]) => line)).toEqual(['make codex if-ok']);
    });

    it('how many: 1, 2, 4 by click or the arrow keys', async () => {
        await studio(PATCH);
        const count = screen.getByRole('button', { name: 'Takes per Make: 1' });
        fireEvent.keyDown(count, { key: 'ArrowUp' });
        expect(screen.getByRole('button', { name: 'Takes per Make: 2' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 2' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'Takes per Make: 4' }), { key: 'ArrowUp' });
        expect(screen.getByRole('button', { name: 'Takes per Make: 4' })).toBeTruthy();
        fireEvent.keyDown(screen.getByRole('button', { name: 'Takes per Make: 4' }), { key: 'ArrowDown' });
        expect(screen.getByRole('button', { name: 'Takes per Make: 2' })).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 2' }));
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 4' }));
        expect(screen.getByRole('button', { name: 'Takes per Make: 1' })).toBeTruthy();
    });

    it('a row of four: empty frames first, each next take asked when the one before is done', async () => {
        await studio(PATCH);
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 1' }));
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 2' }));
        await act(async () => {
            fireEvent.click(make());
        });
        // The same words: the first take is the take input moved on.
        expect(setInput).toHaveBeenLastCalledWith('codex', 'take', '2', 'Another take');
        tell('job codex started');
        expect(document.querySelectorAll('[data-take-state="coming"]')).toHaveLength(4);
        expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
        // The same words were made already: the press said so, and the take moved on was pressed again.
        expect(presses()).toHaveLength(2);
        // Nothing more until the engine says the first is done.
        expect(setInput).toHaveBeenCalledTimes(1);
        tell('job codex done ran 2');
        await settle();
        // Each next take is an edit and its press: never a job left to run by itself.
        expect(setInput).toHaveBeenCalledTimes(2);
        expect(presses()).toHaveLength(3);
        tell('job codex started');
        tell('job codex done ran 2');
        await settle();
        expect(setInput).toHaveBeenCalledTimes(3);
        expect(presses()).toHaveLength(4);
        // The count cannot change while the row runs.
        expect(screen.getByRole('button', { name: 'Takes per Make: 4' }).getAttribute('aria-disabled')).toBe('true');
    });

    it('a row between two takes still shows Stop, never a Make that cannot be pressed', async () => {
        await studio(PATCH);
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 1' }));
        await act(async () => {
            fireEvent.click(make());
        });
        tell('job codex started');
        tell('job codex done ran 2');
        // The first is done and no job runs for a moment: the row goes on, so Stop stays.
        expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
        expect(document.querySelector('[data-picture-make]')).toBeNull();
        await settle();
    });

    it('Enter with new words while a job runs presses again, which replaces it; the same words ask nothing', async () => {
        await studio(PATCH);
        await act(async () => {
            fireEvent.change(field(), { target: { value: 'a red boat' } });
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        // The engine holds the words now, and runs their job.
        serve(['node codex picture.codex prompt="a red boat"']);
        tell('job codex started');
        await settle();
        expect(presses()).toHaveLength(1);
        // The same words again: nothing more is asked.
        await act(async () => {
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        expect(presses()).toHaveLength(1);
        // New words: the edit, then a press; the engine lets the newest press replace the job. Nothing is cancelled.
        await act(async () => {
            fireEvent.change(field(), { target: { value: 'a blue boat' } });
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        await settle();
        expect(setInput).toHaveBeenLastCalledWith('codex', 'prompt', '"a blue boat"', 'Make picture', {});
        expect(presses()).toHaveLength(2);
        expect(session.request).not.toHaveBeenCalledWith('cancel codex');
    });

    it('a generator waiting for a press looks behind: its picture greyed, no words, Make ready', async () => {
        const pixels = Buffer.from(new Uint8Array(2 * 2 * 4).fill(120)).toString('base64');
        const plain = session.request.getMockImplementation()!;
        session.request.mockImplementation(async (line: string) => (line.startsWith('pixels ') ? { ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 2x2 ${pixels}` }], reasons: [] } : plain(line)));
        try {
            await studio(PATCH);
            await settle();
            const frame = () => document.querySelector<HTMLElement>('[data-studio-frame]')!;
            expect(frame().dataset.behind).toBeUndefined();
            tell('job codex waiting press');
            expect(frame().dataset.behind).toBe('true');
            expect(document.querySelector('.studio [data-picture-busy], .studio [data-picture-failure]')).toBeNull();
            expect(make().getAttribute('aria-disabled')).toBe('false');
            tell('job codex done kept 0.000');
            expect(frame().dataset.behind).toBeUndefined();
        } finally {
            session.request.mockImplementation(plain);
        }
    });

    it('the Live bolt at the end of Make latches this generator, as on the card', async () => {
        await studio(PATCH);
        const bolt = screen.getByRole('button', { name: 'Live' });
        expect(bolt.getAttribute('aria-pressed')).toBe('false');
        await act(async () => {
            fireEvent.click(bolt);
        });
        expect(session.request).toHaveBeenCalledWith('live codex on');
    });

    it('Stop in the middle of a row stops the job and asks for nothing more', async () => {
        await studio(PATCH);
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 1' }));
        await act(async () => {
            fireEvent.click(make());
        });
        tell('job codex started');
        tell('job codex done ran 2');
        await settle();
        expect(setInput).toHaveBeenCalledTimes(2);
        tell('job codex started');
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
        });
        expect(session.request).toHaveBeenCalledWith('cancel codex');
        tell('job codex stopped');
        await settle();
        expect(setInput).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
    });

    it('Stop before Make is answered stops the job as soon as the engine answers', async () => {
        const plain = session.request.getMockImplementation()!;
        let answer!: () => void;
        session.request.mockImplementation((line: string) => (line.startsWith('make ')
            ? new Promise((resolve) => (answer = () => resolve({ ok: true, lines: [{ head: 'making', rest: 'codex started' }], reasons: [] })))
            : plain(line)));
        try {
            await studio(PATCH);
            await act(async () => {
                fireEvent.click(make());
            });
            expect(presses()).toHaveLength(1);
            await act(async () => {
                fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
            });
            await act(async () => {
                answer();
            });
            await settle();
            expect(session.request).toHaveBeenCalledWith('cancel codex');
            expect(presses()).toHaveLength(1);
        } finally {
            session.request.mockImplementation(plain);
        }
    });

    it('Enter with new words while a row of two runs: the replaced job\'s stop does not end the new row', async () => {
        const plain = session.request.getMockImplementation()!;
        await studio(PATCH);
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 1' }));
        await act(async () => {
            fireEvent.change(field(), { target: { value: 'a red boat' } });
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        serve(['node codex picture.codex prompt="a red boat"']);
        tell('job codex started');
        await settle();
        // The engine's replacement: the running job is ended, the new one begins, then the press is answered.
        session.request.mockImplementation(async (line: string) => {
            if (line.startsWith('make ')) {
                tell('job codex stopped');
                tell('job codex started');
            }
            return plain(line);
        });
        try {
            await act(async () => {
                fireEvent.change(field(), { target: { value: 'a blue boat' } });
                fireEvent.keyDown(field(), { key: 'Enter' });
            });
            serve(['node codex picture.codex prompt="a blue boat"']);
            await settle();
            expect(presses()).toHaveLength(2);
            expect(setInput).toHaveBeenCalledTimes(2);
            // Still the row of two: its first take done asks for the second.
            expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
            tell('job codex done ran 2');
            await settle();
            expect(setInput).toHaveBeenCalledTimes(3);
            expect(presses()).toHaveLength(3);
        } finally {
            session.request.mockImplementation(plain);
        }
    });

    /** The next `count` presses are answered from what the engine kept (`making codex kept`), the end said first or not. */
    function keptFor(count: number, { said }: { said: boolean }) {
        const plain = session.request.getMockImplementation()!;
        let left = count;
        session.request.mockImplementation(async (line: string) => {
            if (!line.startsWith('make ') || left <= 0) return plain(line);
            left--;
            edited = false;
            if (said) tell('job codex done kept 0.000');
            return { ok: true, lines: [{ head: 'making', rest: 'codex kept' }], reasons: [] };
        });
        return () => session.request.mockImplementation(plain);
    }

    it('a row whose Make is answered by a kept result, no end said: that take is done, and the next is asked', async () => {
        const restore = keptFor(1, { said: false });
        try {
            await studio(PATCH);
            fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 1' }));
            await act(async () => {
                fireEvent.change(field(), { target: { value: 'a red boat' } });
                fireEvent.keyDown(field(), { key: 'Enter' });
            });
            serve(['node codex picture.codex prompt="a red boat"']);
            await settle();
            // The words were kept: the second take is the take moved on, pressed.
            expect(setInput).toHaveBeenCalledTimes(2);
            expect(setInput).toHaveBeenLastCalledWith('codex', 'take', '2', 'Another take');
            expect(presses()).toHaveLength(2);
            tell('job codex started');
            tell('job codex done ran 2');
            await settle();
            expect(presses()).toHaveLength(2);
            expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
        } finally {
            restore();
        }
    });

    it('a row of four whose first two takes are kept, each `done kept` said before its answer: two takes, not four', async () => {
        const restore = keptFor(2, { said: true });
        try {
            await studio(PATCH);
            fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 1' }));
            fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 2' }));
            await act(async () => {
                fireEvent.change(field(), { target: { value: 'a red boat' } });
                fireEvent.keyDown(field(), { key: 'Enter' });
            });
            serve(['node codex picture.codex prompt="a red boat"']);
            await settle();
            await settle();
            // The words and the second take were kept: the third is asked, once.
            expect(setInput).toHaveBeenCalledTimes(3);
            expect(presses()).toHaveLength(3);
            tell('job codex started');
            tell('job codex done ran 2');
            await settle();
            expect(setInput).toHaveBeenCalledTimes(4);
            expect(presses()).toHaveLength(4);
            tell('job codex started');
            tell('job codex done ran 2');
            await settle();
            expect(presses()).toHaveLength(4);
            expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
        } finally {
            restore();
        }
    });

    it('a failure in the middle of a row ends it, and its pill says so', async () => {
        await studio(PATCH);
        fireEvent.click(screen.getByRole('button', { name: 'Takes per Make: 1' }));
        await act(async () => {
            fireEvent.click(make());
        });
        tell('job codex started');
        act(() => notices.forEach((listener) => listener({ level: 'failed', text: "node 'codex' failed a job: the worker failed: the service said no" })));
        tell('job codex failed "the service said no"');
        // Make waits a moment for a picture after its edit, as the card does.
        await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(document.querySelector('.studio [data-picture-failure="failed"]')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
    });

    it('a pill pointed at and then replaced takes its bubble with it (no old reason beside the new pill)', async () => {
        await studio(PATCH);
        const fail = (reason: string) => act(() => notices.forEach((listener) => listener({ level: 'failed', text: `node 'codex' failed a job: the worker failed: ${reason}` })));
        fail('the service said no');
        const pill = document.querySelector<HTMLElement>('.studio [data-picture-failure="failed"]')!;
        act(() => field().blur());
        resetHints();
        fireEvent.pointerEnter(pill, { pointerType: 'mouse' });
        await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
        expect(getHintState().target?.hint).toBe('the service said no');
        fail('not signed in: run codex login');
        await settle();
        expect(document.querySelector('.studio [data-picture-failure="signin"]')).toBeTruthy();
        expect(getHintState().shown).toBe(false);
    });

    it('the generator mark swaps the kind in place, keeping the words', async () => {
        await studio(PATCH, kindsWith({ codex: true, banana: true }));
        fireEvent.click(screen.getByRole('button', { name: /^Generator: ChatGPT/ }));
        fireEvent.click(document.querySelector<HTMLElement>('[data-generator-choice="picture.banana"]')!);
        await settle();
        expect(swapKind).toHaveBeenCalledWith('codex', 'picture.banana', 'Change generator');
    });
});

describe('Studio on ComfyUI and the images API', () => {
    const ALLOWED = () => kindsWith({ comfyui: true, openai: true });
    const pressed = () => ['Square', 'Wide', 'Tall'].filter((name) => screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true');

    it('More shows ComfyUI\'s own inputs as rows at the full width, each with its hint, and an older patch\'s only once set', async () => {
        const { container } = await studio(['node comfy picture.comfyui prompt="a red kite"'], ALLOWED());
        expect(screen.getByRole('button', { name: /^Generator: ComfyUI/ })).toBeTruthy();
        expect(document.querySelector('[data-picture-more]')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'More settings' }));
        const more = () => document.querySelector<HTMLElement>('[data-picture-more]')!;
        for (const name of ['negative', 'checkpoint', 'workflow', 'server']) expect(screen.getByRole('textbox', { name: `comfy ${name}` })).toBeTruthy();
        // Rows, each on one line (name, slider, value), never dials or the bleeding table.
        expect(more().querySelector('.auto-param-panel--rows')).not.toBeNull();
        expect(more().querySelectorAll('.oj-param-row')).toHaveLength(5);
        expect(more().textContent).toContain('600 s');
        expect(more().textContent).not.toMatch(/20\.00|600\.00/);
        const hints = [...container.querySelectorAll('.oj-hint-desc')].map((hint) => hint.textContent ?? '');
        for (const words of ['This computer\'s unless set', 'Sampler steps', 'The shape gives the long side']) expect(hints.some((hint) => hint.includes(words)), words).toBe(true);
        // The inputs kept for older patches stay out of the way at their defaults.
        for (const name of ['seed', 'width', 'height']) expect(within(more()).queryByText(name, { exact: true }), name).toBeNull();
        cleanup();

        await studio(['node comfy picture.comfyui prompt="a red kite" seed=7 width=768'], ALLOWED());
        fireEvent.click(screen.getByRole('button', { name: 'More settings' }));
        expect(within(more()).queryByText('seed', { exact: true })).toBeTruthy();
        expect(within(more()).queryByText('width', { exact: true })).toBeTruthy();
        expect(within(more()).queryByText('height', { exact: true })).toBeNull();
        expect(more().querySelectorAll('.oj-param-row')).toHaveLength(7);
    });

    it('an exact size wins over the shape: none chosen for an odd size, and a shape chosen sets it back to 0, even the one its sides have', async () => {
        await studio(['node comfy picture.comfyui prompt="a red kite" width=768'], ALLOWED());
        expect(pressed()).toEqual([]);
        cleanup();
        await studio(['node comfy picture.comfyui prompt="a red kite" width=1000 height=512'], ALLOWED());
        expect(pressed()).toEqual([]);
        // A shape chosen is set with the words, and the exact size goes back to 0.
        fireEvent.click(screen.getByRole('button', { name: 'Tall' }));
        expect(pressed()).toEqual(['Tall']);
        fireEvent.change(field(), { target: { value: 'a tower' } });
        await act(async () => {
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        await settle();
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(setInput).toHaveBeenCalledWith('comfy', 'prompt', '"a tower"', 'Make picture', { shape: '"tall"', width: '0', height: '0' });
        expect(presses().map(([line]) => line)).toEqual(['make comfy if-ok']);
        for (const kindId of ['picture.comfyui', 'picture.openai']) {
            cleanup();
            setInput.mockClear();
            session.request.mockClear();
            // The shape its sides already have is still an edit while the size is set.
            await studio([`node gen ${kindId} prompt="a quiet harbour" width=768 height=512`], ALLOWED());
            expect(pressed(), kindId).toEqual(['Wide']);
            fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
            expect(setInput).not.toHaveBeenCalled();
            await act(async () => {
                fireEvent.click(make());
            });
            await settle();
            expect(setInput, kindId).toHaveBeenCalledTimes(1);
            expect(setInput, kindId).toHaveBeenCalledWith('gen', 'shape', '"wide"', 'Make picture', { width: '0', height: '0' });
            expect(presses().map(([line]) => line), kindId).toEqual(['make gen if-ok']);
        }
    });

    it('on a workflow that binds neither width nor height shows no shapes, as the card', async () => {
        const withWorkflows = () => new Map([...ALLOWED()].map(([id, kind]) => [id,
            id === 'picture.comfyui' ? { ...kind, workflows: { upscaler: ['image'], wide: ['prompt', 'width'] } } : kind]));
        await studio(['node comfy picture.comfyui prompt="a red kite" workflow="upscaler"'], withWorkflows());
        expect(screen.queryByRole('group', { name: 'Shape' })).toBeNull();
        expect(screen.getByRole('button', { name: 'More settings' })).toBeTruthy();
        cleanup();
        await studio(['node comfy picture.comfyui prompt="a red kite" workflow="wide"'], withWorkflows());
        expect(screen.getByRole('group', { name: 'Shape' })).toBeTruthy();
    });

    it('with no exact size, the shape already shown asks for no edit: Make is another take', async () => {
        await studio(['node gen picture.openai prompt="a quiet harbour" take=4'], ALLOWED());
        expect(pressed()).toEqual(['Square']);
        fireEvent.click(screen.getByRole('button', { name: 'Square' }));
        await act(async () => {
            fireEvent.click(make());
        });
        await settle();
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(setInput).toHaveBeenCalledWith('gen', 'take', '5', 'Another take');
    });
});

describe('several generators', () => {
    it('one small picture each, the shown one pressed; a click switches, the plus starts a new one that its first Make adds', async () => {
        await studio(['node codex picture.codex prompt="a boat"', 'node codex2 picture.codex prompt="a hill"']);
        const row = screen.getByRole('group', { name: 'Generators' });
        const chips = within(row).getAllByRole('button', { name: /^Generator codex/ });
        expect(chips.map((chip) => chip.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
        expect(field()).toHaveProperty('value', 'a boat');
        fireEvent.click(chips[1]!);
        await settle();
        expect(field()).toHaveProperty('value', 'a hill');
        // Each choice is a fresh screen: the row is drawn anew.
        const again = () => screen.getByRole('group', { name: 'Generators' });
        expect(within(again()).getByRole('button', { name: 'Generator codex2' }).getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(within(again()).getByRole('button', { name: 'Another generator' }));
        await settle();
        expect(field()).toHaveProperty('value', '');
        expect(applyEdit).not.toHaveBeenCalled();
        fireEvent.change(field(), { target: { value: 'a third' } });
        await act(async () => {
            fireEvent.keyDown(field(), { key: 'Enter' });
        });
        expect(edits[0]!.lines[0]).toMatch(/^node codex3 picture\.codex /);
    });

    it('with one generator, shows no small pictures: only the plus', async () => {
        await studio(['node codex picture.codex prompt="a boat"']);
        const row = screen.getByRole('group', { name: 'Generators' });
        expect(within(row).queryAllByRole('button', { name: /^Generator / })).toHaveLength(0);
        expect(within(row).getByRole('button', { name: 'Another generator' })).toBeTruthy();
    });
});

describe('the contact sheet', () => {
    const PATCH = ['node codex picture.codex prompt="a red boat" take=2'];
    const take = (n: number, words: string, hash: string) => `codex k${n} at=${n} kind=picture.codex in.prompt="${words}" in.take=${n} out.picture=picture:${hash}:8x8`;

    it('shows every take from the first, newest first, ringed where the picture is; the arrows and Enter go back', async () => {
        results = [take(2, 'a red boat', H('2')), take(1, 'a green boat', H('1'))];
        await studio(PATCH);
        await settle();
        const sheet = screen.getByRole('listbox', { name: 'Takes' });
        expect(sheet.getAttribute('aria-orientation')).toBe('vertical');
        const options = within(sheet).getAllByRole('option');
        expect(options).toHaveLength(2);
        expect(options[0]!.getAttribute('aria-selected')).toBe('true');
        fireEvent.keyDown(options[0]!, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(options[1]);
        await act(async () => {
            fireEvent.keyDown(options[1]!, { key: 'Enter' });
        });
        expect(flows.goBackToTake).toHaveBeenCalledWith(expect.anything(), 'codex', expect.anything(), expect.objectContaining({ key: 'k1' }), expect.anything(), expect.any(Function));
        await settle();
        expect(field()).toHaveProperty('value', 'a green boat');
    });

    it('a take is saved as a PNG by its control or by D', async () => {
        results = [take(2, 'a red boat', H('2')), take(1, 'a green boat', H('1'))];
        const created = vi.fn(() => 'blob:take');
        Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() });
        const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        await studio(PATCH);
        await settle();
        const options = screen.getAllByRole('option');
        await act(async () => {
            fireEvent.click(options[1]!.querySelector('[data-take-download]')!);
        });
        expect(flows.takeFile).toHaveBeenCalledWith(session, H('1'));
        expect(flows.goBackToTake).not.toHaveBeenCalled();
        await act(async () => {
            fireEvent.keyDown(options[0]!, { key: 'd' });
        });
        expect(flows.takeFile).toHaveBeenLastCalledWith(session, H('2'));
        expect(clicked).toHaveBeenCalledTimes(2);
        clicked.mockRestore();
    });
});

describe('the keyboard', () => {
    it('walks the row in order: references, words, how many, Make, shapes, generator', async () => {
        await studio(['node codex picture.codex prompt="a boat"']);
        const bar = document.querySelector<HTMLElement>('[data-studio-bar]')!;
        const order = [...bar.querySelectorAll<HTMLElement>('button, textarea, [tabindex="0"]')].filter((el) => el.tabIndex >= 0).map((el) => el.getAttribute('aria-label') ?? el.textContent);
        expect(order).toEqual(['Add a reference', 'Describe a picture', 'Takes per Make: 1', 'Make', 'Live', 'Square', 'Wide', 'Tall', 'Generator: ChatGPT', 'More settings']);
    });

    it('Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z undo and redo the patch\'s history, and run nothing', async () => {
        const real = { undo: useGraphStore.getState().undo, redo: useGraphStore.getState().redo };
        const undo = vi.fn();
        const redo = vi.fn();
        useGraphStore.setState({ undo, redo });
        window.addEventListener('keydown', resolveKeydown);
        try {
            await studio(['node codex picture.codex prompt="a boat"']);
            make().focus();
            fireEvent.keyDown(make(), { key: 'z', ctrlKey: true });
            expect(undo).toHaveBeenCalledTimes(1);
            fireEvent.keyDown(make(), { key: 'z', metaKey: true, shiftKey: true });
            expect(redo).toHaveBeenCalledTimes(1);
            // From the surface itself too (nothing in the row focused).
            const surface = document.querySelector<HTMLElement>('[data-keymap-surface="studio"]')!;
            surface.focus();
            fireEvent.keyDown(surface, { key: 'z', metaKey: true });
            expect(undo).toHaveBeenCalledTimes(2);
            // Typing keeps the field's own undo.
            field().focus();
            fireEvent.keyDown(field(), { key: 'z', ctrlKey: true });
            expect(undo).toHaveBeenCalledTimes(2);
            await settle();
            expect(presses()).toHaveLength(0);
        } finally {
            window.removeEventListener('keydown', resolveKeydown);
            useGraphStore.setState(real);
        }
    });

    it('Escape in the field puts back the words the generator holds', async () => {
        await studio(['node codex picture.codex prompt="a boat"']);
        fireEvent.change(field(), { target: { value: 'a boa' } });
        fireEvent.keyDown(field(), { key: 'Escape' });
        expect(field()).toHaveProperty('value', 'a boat');
    });
});
