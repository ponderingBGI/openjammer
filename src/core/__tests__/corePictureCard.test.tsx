/**
 * The Picture card: typing runs nothing, Enter or Make sets the words (one
 * step), the same words ask again through `take`, the shape goes with the
 * words, a failure is a pill of a few words with the reason on hover, a
 * generator not allowed shows the command with Copy, and the mark swaps the
 * generator in place. Few words on the card, no native tooltips.
 */

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import type { CoreNotice } from '../coreGraph';
import { generatorOf } from '../corePictures';
import { _forgetPicturesForTests } from '../corePictureFeed';
import { useCorePicture } from '../useCorePicture';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

async function card(lines: string[], id = 'gen', sockets?: ReactNode) {
    const model: CoreModel = { kinds: KINDS, patch: docFromLines(lines), layout: docFromLines([]) };
    const node = projectGraph(model, emptyOverlay()).nodes.get(id)!;
    const kind = KINDS.get(model.patch.nodes.get(id)!.kind)!;
    const manifest = manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind));
    session.patch = model.patch;
    const shown = render(<CorePictureCard node={node} kind={kind} generator={generatorOf(kind)!} manifest={manifest} sockets={sockets} />);
    // The first picture is asked for at once; its answer lands before the test looks.
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return shown;
}

const setInput = vi.fn(async (..._args: unknown[]) => true);
const swapKind = vi.fn(async (_node: string, kind: string) => (kind === 'picture.comfyui'
    ? { ok: false, undo: [], reasons: ["kind 'picture.comfyui' is run by a program on this computer ('python3 -B -E -s worker.py') and needs: net. If you trust this version of it, allow it with: oj grant picture.comfyui"] }
    : { ok: true, undo: [], reasons: [] }));
const notices = new Set<(notice: CoreNotice) => void>();
const session = {
    values: new Map<string, string>(),
    patch: docFromLines([]),
    kinds: KINDS,
    on: () => () => {},
    watch: async () => ({ ok: true, lines: [], reasons: [] }),
    unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
    request: vi.fn(async (line: string) => ({ ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 0x0` }], reasons: [] })),
};
const emptyPixels = session.request.getMockImplementation()!;

beforeEach(() => {
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], () => {});
    const binding = {
        session,
        setInput,
        swapKind,
        onNotice: (listener: (notice: CoreNotice) => void) => {
            notices.add(listener);
            return () => notices.delete(listener);
        },
    };
    useCoreRuntime.setState({ hub, binding: binding as never, status: 'live' });
});

afterEach(() => {
    cleanup();
    setInput.mockClear();
    swapKind.mockClear();
    notices.clear();
    session.values.clear();
    session.request.mockImplementation(emptyPixels);
    _forgetPicturesForTests(session);
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle', engine: undefined });
});

const OPENAI = ['node gen picture.openai prompt="a quiet harbour"'];
const prompt = () => screen.getByRole('textbox', { name: 'gen prompt' });

/** The words a person reads on the card: its text, without what only a screen reader hears. */
function visibleWords(element: HTMLElement): string[] {
    const copy = element.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[hidden], .sr-only, textarea').forEach((hidden) => hidden.remove());
    const placeholder = element.querySelector('textarea')?.getAttribute('placeholder') ?? '';
    return `${copy.textContent ?? ''} ${element.querySelector('textarea')?.value ? '' : placeholder}`.split(/\s+/).filter(Boolean);
}

describe('the Picture card', () => {
    it('says little: a frame, the field and Make', async () => {
        const { container } = await card(['node gen picture.openai']);
        const root = container.querySelector<HTMLElement>('[data-picture-card="gen"]')!;
        expect(root.dataset.pictureState).toBe('empty');
        // The header says Picture: with it, under six words.
        expect(visibleWords(root).length + 1).toBeLessThan(6);
        expect(container.querySelector('[title]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
        expect(screen.getByRole('group', { name: 'Shape' })).toBeTruthy();
    });

    it('runs nothing while typing; Enter sets the words as one step, Shift+Enter is a new line', async () => {
        await card(OPENAI);
        fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
        expect(setInput).not.toHaveBeenCalled();
        fireEvent.keyDown(prompt(), { key: 'Enter', shiftKey: true });
        expect(setInput).not.toHaveBeenCalled();
        fireEvent.keyDown(prompt(), { key: 'Enter' });
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(setInput).toHaveBeenCalledWith('gen', 'prompt', '"a lighthouse"', 'Make picture', {});
    });

    it('asks again with the same words by turning take', async () => {
        await card([...OPENAI.map((line) => `${line} take=4`)]);
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        expect(setInput).toHaveBeenCalledWith('gen', 'take', '5', 'Another take');
    });

    it('sets the shape with the words, in sizes the kind takes', async () => {
        await card(OPENAI);
        fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
        expect(setInput).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Wide' }).getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        // Square to wide changes the width alone: one op, one change of the job's inputs.
        expect(setInput).toHaveBeenCalledWith('gen', 'width', '1536', 'Make picture', {});
    });

    it('sends the words and a changed shape in one step', async () => {
        await card(['node gen picture.openai prompt="a quiet harbour" width=1536 height=1024']);
        fireEvent.click(screen.getByRole('button', { name: 'Tall' }));
        fireEvent.change(prompt(), { target: { value: 'a tower' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(setInput).toHaveBeenCalledWith('gen', 'prompt', '"a tower"', 'Make picture', { width: '1024', height: '1536' });
    });

    it('shows a failure as a pill of a few words, the reason on hover', async () => {
        const { container } = await card(OPENAI);
        act(() => notices.forEach((listener) => listener({ level: 'failed', node: 'gen', text: "node 'gen' failed a job: the worker failed: the service says to slow down or that the account has no credit (HTTP 429): You exceeded your current quota." })));
        const pill = await screen.findByText('Limit reached');
        expect(pill.closest('[data-picture-failure]')?.getAttribute('data-picture-failure')).toBe('limit');
        const described = pill.closest('[aria-describedby]')!.getAttribute('aria-describedby')!.split(' ');
        expect(described.map((id) => container.ownerDocument.getElementById(id)?.textContent).join(' ')).toContain('HTTP 429');
        // Another node's failure is not this card's.
        act(() => notices.forEach((listener) => listener({ level: 'failed', node: 'other', text: "node 'other' failed a job: the worker failed: set OPENAI_API_KEY to your key" })));
        expect(screen.queryByText('Not signed in')).toBeNull();
    });

    it('lists the generators, and a refused swap says Not allowed yet with the command to copy', async () => {
        await card(OPENAI);
        fireEvent.click(screen.getByRole('button', { name: 'Generator: Images API' }));
        const menu = screen.getByRole('menu', { name: 'Generators' });
        expect(within(menu).getByText('ComfyUI')).toBeTruthy();
        // ComfyUI, ChatGPT and Gemini are not allowed on this computer yet.
        expect(within(menu).getAllByText('Not allowed')).toHaveLength(3);
        fireEvent.click(within(menu).getByText('ComfyUI'));
        expect(swapKind).toHaveBeenCalledWith('gen', 'picture.comfyui', 'Change generator');
        const pill = await screen.findByRole('button', { name: 'gen: Not allowed yet' });
        fireEvent.click(pill);
        expect(screen.getByText('oj grant picture.comfyui')).toBeTruthy();
        expect(screen.getByRole('button', { name: /Copy/ })).toBeTruthy();
    });

    it('names the patch in the command when the desktop app serves it', async () => {
        useCoreRuntime.setState({ engine: { state: 'running', patch: '/home/me/Songs/one.oj', door: { url: 'ws://127.0.0.1:1', word: 'w' }, pid: 1, restarts: 0 } as never });
        await card(OPENAI);
        fireEvent.click(screen.getByRole('button', { name: 'Generator: Images API' }));
        fireEvent.click(within(screen.getByRole('menu', { name: 'Generators' })).getByText('ComfyUI'));
        fireEvent.click(await screen.findByRole('button', { name: 'gen: Not allowed yet' }));
        expect(screen.getByText('oj grant picture.comfyui /home/me/Songs/one.oj')).toBeTruthy();
    });

    it('keeps everything else under More', async () => {
        await card(OPENAI);
        expect(screen.queryByRole('textbox', { name: 'gen model' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'More settings' }));
        expect(screen.getByRole('textbox', { name: 'gen model' })).toBeTruthy();
        expect(screen.getByRole('textbox', { name: 'gen url' })).toBeTruthy();
    });

    it('does not offer Make as ready with no words: it stays focusable and says why', async () => {
        await card(['node gen picture.openai']);
        const make = screen.getByRole('button', { name: 'Make' });
        expect(make.getAttribute('aria-disabled')).toBe('true');
        expect(make.hasAttribute('disabled')).toBe(false);
        const described = make.getAttribute('aria-describedby')!.split(' ');
        expect(described.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('Type what to make');
        fireEvent.click(make);
        expect(setInput).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(prompt());
        // Words make it ready.
        fireEvent.change(prompt(), { target: { value: 'a kite' } });
        expect(screen.getByRole('button', { name: 'Make' }).getAttribute('aria-disabled')).toBe('false');
    });

    it('makes another take when a wire gives the words', async () => {
        await card(['node words text.join', 'node gen picture.openai take=2', 'wire words.text -> gen.prompt']);
        const make = screen.getByRole('button', { name: 'Make' });
        expect(make.getAttribute('aria-disabled')).toBe('false');
        fireEvent.click(make);
        expect(setInput).toHaveBeenCalledWith('gen', 'take', '3', 'Another take');
    });

    it('draws a small picture in the empty frame, with no words in it', async () => {
        const { container } = await card(['node gen picture.openai']);
        const frame = container.querySelector<HTMLElement>('.core-picture-card__frame')!;
        expect(frame.querySelector('svg[data-picture-empty-glyph]')).not.toBeNull();
        expect(visibleWords(frame)).toEqual([]);
    });

    it('puts the picture\'s sockets on the picture\'s own row', async () => {
        const { container } = await card(OPENAI, 'gen', <span data-port-id="picture">socket</span>);
        const row = container.querySelector('.core-picture-card__row')!;
        expect(row.querySelector('.core-picture-card__frame')).not.toBeNull();
        expect(row.querySelector('[data-picture-sockets] [data-port-id="picture"]')).not.toBeNull();
        // The card starts with the picture.
        expect(container.querySelector('[data-picture-card]')!.firstElementChild).toBe(row);
    });

    it('works for the contract kind: shape as text, take, and what it said as the picture\'s hint', async () => {
        const pixels = Buffer.from(new Uint8Array(2 * 2 * 4).fill(90)).toString('base64');
        session.request.mockImplementation(async (line: string) => ({ ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 2x2 ${pixels}` }], reasons: [] }));
        session.values.set('gen.said', 'gpt-image-2 · 1024x1024');
        await card(['node gen picture.codex prompt="a red kite" take=7']);
        const shown = await screen.findByRole('img', { name: 'gpt-image-2 · 1024x1024' });
        const hinted = shown.closest('[aria-describedby]')!;
        expect(hinted.getAttribute('tabindex')).toBe('0');
        expect(hinted.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('gpt-image-2 · 1024x1024');
        expect(screen.getByRole('button', { name: 'Generator: ChatGPT' })).toBeTruthy();
        // Shape is the text input: Wide with the same words sets it alone.
        fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        expect(setInput).toHaveBeenCalledWith('gen', 'shape', '"wide"', 'Make picture', {});
        setInput.mockClear();
        // The first Make settles (the same picture: asked once more, a moment later) before Make is ready again.
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 250));
        });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        expect(setInput).toHaveBeenCalledWith('gen', 'take', '8', 'Another take');
    });

    it('works for picture.banana: Gemini in the mark, shape as text, model and wait under More', async () => {
        await card(['node gen picture.banana prompt="a sailboat" take=2']);
        const mark = screen.getByRole('button', { name: 'Generator: Gemini' });
        expect(mark.getAttribute('data-generator')).toBe('picture.banana');
        // The three shapes, set as the text the kind takes.
        expect(within(screen.getByRole('group', { name: 'Shape' })).getAllByRole('button').map((button) => button.getAttribute('data-shape'))).toEqual(['square', 'wide', 'tall']);
        fireEvent.click(screen.getByRole('button', { name: 'Tall' }));
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        expect(setInput).toHaveBeenCalledWith('gen', 'shape', '"tall"', 'Make picture', {});
        // Make settles (asked once more, a moment later) before the test goes on, so nothing is left to land in the next test.
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 400));
        });
        // Model and wait are under More, nothing else.
        expect(screen.queryByRole('textbox', { name: 'gen model' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'More settings' }));
        const more = document.querySelector<HTMLElement>('[data-picture-more]')!;
        expect(within(more).getByRole('textbox', { name: 'gen model' })).toBeTruthy();
        expect(more.textContent).toMatch(/wait/i);
        expect(within(more).queryByRole('textbox', { name: 'gen prompt' })).toBeNull();
        expect(more.textContent).not.toMatch(/image|shape|take/i);
        // The mark lists every generator, this one chosen; the others swap in place.
        fireEvent.click(mark);
        const menu = screen.getByRole('menu', { name: 'Generators' });
        expect(within(menu).getAllByRole('menuitem').map((item) => item.getAttribute('data-generator-choice'))).toEqual(['picture.codex', 'picture.comfyui', 'picture.banana', 'picture.openai']);
        expect(within(menu).getByRole('menuitem', { current: true }).getAttribute('data-generator-choice')).toBe('picture.banana');
        fireEvent.click(within(menu).getByText('ChatGPT'));
        expect(swapKind).toHaveBeenCalledWith('gen', 'picture.codex', 'Change generator');
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 400));
        });
    });

    it('narrows the frame to a tall picture, so the picture fills it', async () => {
        const pixels = Buffer.from(new Uint8Array(2 * 3 * 4).fill(90)).toString('base64');
        session.request.mockImplementation(async (line: string) => ({ ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 2x3 ${pixels}` }], reasons: [] }));
        const { container } = await card(['node gen picture.banana prompt="a sailboat" shape="tall"']);
        await screen.findByRole('img');
        const frame = container.querySelector<HTMLElement>('.core-picture-card__frame')!;
        expect(Number(frame.style.getPropertyValue('--picture-ratio'))).toBeCloseTo(2 / 3);
        expect(frame.style.aspectRatio).toMatch(/^0\.66/);
    });
});

describe('a picture that nothing says changed', () => {
    it('is polled only while on screen, and asked for again when it comes back', async () => {
        vi.useFakeTimers();
        try {
            session.request.mockClear();
            const { rerender, unmount } = renderHook(({ visible }) => useCorePicture('plasma.picture', { side: 256, poll: 500, visible }), { initialProps: { visible: false } });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(2000);
            });
            // Once on mount, and nothing more while off screen.
            expect(session.request).toHaveBeenCalledTimes(1);
            rerender({ visible: true });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(1100);
            });
            // At once on coming back, then each 500 ms.
            expect(session.request.mock.calls.length).toBeGreaterThanOrEqual(3);
            const seen = session.request.mock.calls.length;
            rerender({ visible: false });
            await act(async () => {
                await vi.advanceTimersByTimeAsync(2000);
            });
            expect(session.request).toHaveBeenCalledTimes(seen);
            unmount();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('a picture inside a group', () => {
    it('is asked for again on an edit that reaches it, inside or through the group’s input, and not on one that does not', async () => {
        // `box` is a group with `gen` inside; its input `words` leads to gen's prompt, `other` to a node beside it.
        const box = {
            id: 'group.box', dir: '/song/kinds/group.box', patch: true, out: [],
            in: [{ name: 'words', flow: 'value', type: 'text', inside: ['gen.prompt'] }, { name: 'other', flow: 'value', type: 'text', inside: ['aside.a'] }],
        } as unknown as Kind;
        const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const emit = (event: string, ...args: unknown[]) => listeners.get(event)?.forEach((listener) => listener(...args));
        const was = { on: session.on, kinds: session.kinds, patch: session.patch };
        Object.assign(session, {
            on: (event: string, listener: (...args: unknown[]) => void) => {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event)!.add(listener);
                return () => listeners.get(event)?.delete(listener);
            },
            kinds: new Map([...KINDS, [box.id, box]]),
            insides: new Map([['group.box', { patch: docFromLines(['node gen picture.openai', 'node aside text.join']), layout: docFromLines([]) }]]),
            patch: docFromLines(['node box group.box', 'node z text.join', 'wire z.text -> box.other']),
        });
        vi.useFakeTimers();
        try {
            session.request.mockClear();
            const { unmount } = renderHook(() => useCorePicture('box/gen.picture', { side: 640, node: 'box/gen', job: true, poll: 0 }));
            const after = async (event: string, ...args: unknown[]) => {
                const before = session.request.mock.calls.length;
                await act(async () => {
                    emit(event, ...args);
                    await vi.advanceTimersByTimeAsync(1000);
                });
                return session.request.mock.calls.slice(before).map(([line]) => line);
            };
            await act(async () => {
                await vi.advanceTimersByTimeAsync(10);
            });
            expect(session.request.mock.calls.map(([line]) => line)).toEqual(['pixels box/gen.picture 640']);
            // Another client's undo of its words, or of its take, told as edits inside the group.
            expect(await after('inside', 'group.box', 'set gen.prompt "a fox"')).toContain('pixels box/gen.picture 640');
            expect(await after('inside', 'group.box', 'unset gen.take')).toContain('pixels box/gen.picture 640');
            // The group's input that leads to its words, in the patch around it.
            expect(await after('op', { op: 'set', ref: 'box.words', value: '"a cat"' }, 'set box.words "a cat"')).toContain('pixels box/gen.picture 640');
            // What does not reach it asks for nothing: a node beside it, the group's other input and what feeds it, its place.
            expect(await after('inside', 'group.box', 'set aside.a "x"')).toEqual([]);
            expect(await after('inside', 'group.box', 'layout node gen place x=1 y=2')).toEqual([]);
            expect(await after('op', { op: 'set', ref: 'box.other', value: '"x"' }, 'set box.other "x"')).toEqual([]);
            expect(await after('op', { op: 'set', ref: 'z.a', value: '"x"' }, 'set z.a "x"')).toEqual([]);
            // Nor an edit of another kind's inside with the same names.
            expect(await after('inside', 'group.other', 'set gen.prompt "x"')).toEqual([]);
            unmount();
        } finally {
            vi.useRealTimers();
            Object.assign(session, was);
            delete (session as { insides?: unknown }).insides;
        }
    });
});
