/**
 * The Picture card: typing runs nothing, Enter or Make sets the words (one
 * step), the same words ask again through `take`, the shape goes with the
 * words, a failure is a pill of a few words with the reason on hover, a
 * generator not allowed shows the command with Copy, and the mark swaps the
 * generator in place. Few words on the card, no native tooltips.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import type { CoreNotice } from '../coreGraph';
import { generatorOf } from '../corePictures';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

async function card(lines: string[], id = 'gen') {
    const model: CoreModel = { kinds: KINDS, patch: docFromLines(lines), layout: docFromLines([]) };
    const node = projectGraph(model, emptyOverlay()).nodes.get(id)!;
    const kind = KINDS.get(model.patch.nodes.get(id)!.kind)!;
    const manifest = manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind));
    session.patch = model.patch;
    const shown = render(<CorePictureCard node={node} kind={kind} generator={generatorOf(kind)!} manifest={manifest} />);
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
        expect(within(menu).getByText('Not allowed')).toBeTruthy();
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
});
