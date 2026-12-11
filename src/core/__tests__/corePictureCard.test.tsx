/**
 * The Picture card: typing runs nothing, Enter or Make sets the words (one
 * step), the same words ask again through `take`, the shape goes with the
 * words, a failure is a pill of a few words with the reason on hover, a
 * generator not allowed shows the command with Copy, and the mark swaps the
 * generator in place. On an engine that runs only what is pressed, Make and
 * Enter send the words and then one press (`make <node>`), and a picture
 * already made for the words turns take and presses again. Few words on the card, no native tooltips.
 */

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getHintState, resetHints } from '@openjammer/oj-ui';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import type { CoreNotice } from '../coreGraph';
import { allowHint, askPromptFocus, generatorOf, setAllowWorker, type AllowSaid } from '../corePictures';
import { _forgetPicturesForTests, SETTLE_AGAIN_MS } from '../corePictureFeed';
import { _forgetJobsForTests, parseJobNews } from '../coreJobs';
import { useCoreJob, useCorePicture } from '../useCorePicture';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';
import older from './fixtures/olderGenerators.json';

/** The shipped kinds as an engine lists them where the images API is allowed and ComfyUI, ChatGPT and Gemini are not yet. */
const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind.id === 'picture.openai' ? { ...kind, allowed: true } : kind]));
/** Generators of the shape the images API and ComfyUI had before the contract (`my.sized`: width and height; `my.paint`: one picture, a seed, no sends). They are not in the session's list of generators. */
const WITH_OLDER = new Map([...KINDS, ...(older as Kind[]).map((kind) => [kind.id, kind] as const)]);

/** A card for the node `id`; its kind allowed on this computer unless `allowed` says not. */
async function card(lines: string[], id = 'gen', sockets?: ReactNode, allowed = true) {
    const model: CoreModel = { kinds: WITH_OLDER, patch: docFromLines(lines), layout: docFromLines([]) };
    const node = projectGraph(model, emptyOverlay()).nodes.get(id)!;
    const listed = WITH_OLDER.get(model.patch.nodes.get(id)!.kind)!;
    const kind = listed.worker === undefined ? listed : { ...listed, allowed };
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
const heard = new Map<string, Set<(...args: unknown[]) => void>>();
/**
 * What `jobs` answers: an older engine refuses it (it says no job news, and
 * the card reads a job from slow answers); a newer one lists what runs.
 */
let jobsAnswer: { ok: boolean; lines: Array<{ head: string; rest: string }>; reasons: string[] } = { ok: false, lines: [], reasons: ["unknown request 'jobs'"] };
const session = {
    values: new Map<string, string>(),
    patch: docFromLines([]),
    kinds: KINDS,
    on: (event: string, listener: (...args: unknown[]) => void) => {
        if (!heard.has(event)) heard.set(event, new Set());
        heard.get(event)!.add(listener);
        return () => heard.get(event)?.delete(listener);
    },
    watch: async () => ({ ok: true, lines: [], reasons: [] }),
    unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
    request: vi.fn(async (line: string) => (line === 'jobs' ? jobsAnswer : line.startsWith('cancel ') ? { ok: true, lines: [], reasons: [] } : { ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 0x0` }], reasons: [] })),
};
const emptyPixels = session.request.getMockImplementation()!;

/** The engine says a line of job news to every client (`job gen started`). */
function tell(line: string) {
    const read = parseJobNews(line.replace(/^job /, ''))!;
    act(() => heard.get('job')?.forEach((listener) => listener(read.node, read.news)));
}

/** A newer engine: it answers `jobs`, and says its jobs as they go. */
function liveEngine(lines: Array<{ head: string; rest: string }> = []) {
    jobsAnswer = { ok: true, lines, reasons: [] };
}

beforeEach(() => {
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], () => {});
    const binding = {
        session,
        setInput,
        swapKind,
        // The binding's press: `make <node>`, sent right behind the edits asked before it.
        press: (node: string) => session.request(`make ${node}`),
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
    session.request.mockClear();
    _forgetPicturesForTests(session);
    _forgetJobsForTests(session);
    heard.clear();
    jobsAnswer = { ok: false, lines: [], reasons: ["unknown request 'jobs'"] };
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

    it('sets the shape with the words, as a shape for a kind on the contract', async () => {
        await card(OPENAI);
        fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
        expect(setInput).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        // An exact size at 0 already is not sent again: one op.
        expect(setInput).toHaveBeenCalledWith('gen', 'shape', '"wide"', 'Make picture', {});
    });

    it('reads an older patch\'s exact size as its shape, and a shape chosen sets the size back to 0', async () => {
        await card(['node gen picture.comfyui prompt="a quiet harbour" width=768 height=512']);
        expect(screen.getByRole('button', { name: 'Wide' }).getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: 'Tall' }));
        fireEvent.change(prompt(), { target: { value: 'a tower' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(setInput).toHaveBeenCalledWith('gen', 'prompt', '"a tower"', 'Make picture', { shape: '"tall"', width: '0', height: '0' });
    });

    it('sets the size back to 0 when the shape chosen is the one an older patch\'s exact size already has', async () => {
        for (const [kindId, size] of [['picture.comfyui', ' size=1024'], ['picture.openai', '']] as const) {
            const { rerender } = await card([`node gen ${kindId} prompt="a quiet harbour" width=768 height=512`]);
            expect(screen.getByRole('button', { name: 'Wide' }).getAttribute('aria-pressed')).toBe('true');
            fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
            expect(setInput).not.toHaveBeenCalled();
            // The long side changes (ComfyUI's `size`); the exact size still wins over it until Make sets it back.
            const model: CoreModel = { kinds: WITH_OLDER, patch: docFromLines([`node gen ${kindId} prompt="a quiet harbour" width=768 height=512${size}`]), layout: docFromLines([]) };
            const kind = { ...WITH_OLDER.get(kindId)!, allowed: true };
            rerender(<CorePictureCard node={projectGraph(model, emptyOverlay()).nodes.get('gen')!} kind={kind} generator={generatorOf(kind)!} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} />);
            expect(screen.getByRole('button', { name: 'Wide' }).getAttribute('aria-pressed')).toBe('true');
            fireEvent.click(screen.getByRole('button', { name: 'Make' }));
            expect(setInput, kindId).toHaveBeenCalledTimes(1);
            expect(setInput, kindId).toHaveBeenCalledWith('gen', 'shape', '"wide"', 'Make picture', { width: '0', height: '0' });
            cleanup();
            setInput.mockClear();
        }
    });

    it('sends nothing more for the shape already shown when no exact size is set', async () => {
        for (const kindId of ['picture.comfyui', 'picture.openai']) {
            await card([`node gen ${kindId} prompt="a quiet harbour" take=4`]);
            expect(screen.getByRole('button', { name: 'Square' }).getAttribute('aria-pressed')).toBe('true');
            fireEvent.click(screen.getByRole('button', { name: 'Square' }));
            fireEvent.click(screen.getByRole('button', { name: 'Make' }));
            // The same words and shape: another take, and no edit of the shape.
            expect(setInput, kindId).toHaveBeenCalledTimes(1);
            expect(setInput, kindId).toHaveBeenCalledWith('gen', 'take', '5', 'Another take');
            cleanup();
            setInput.mockClear();
        }
    });

    it('shows no shape as chosen when an older patch\'s exact size is none of them', async () => {
        const pressed = () => ['Square', 'Wide', 'Tall'].filter((name) => screen.getByRole('button', { name }).getAttribute('aria-pressed') === 'true');
        // A width alone, as some older patches set it: not Square.
        await card(['node gen picture.comfyui prompt="a red kite" width=768']);
        expect(pressed()).toEqual([]);
        // Square chosen then sets it, and the width goes back to 0 (the height is 0 already: not sent).
        fireEvent.click(screen.getByRole('button', { name: 'Square' }));
        expect(pressed()).toEqual(['Square']);
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        expect(setInput).toHaveBeenCalledWith('gen', 'shape', '"square"', 'Make picture', { width: '0' });
    });

    it('shows no shape as chosen for an exact size of other sides than the shapes have', async () => {
        await card(['node gen picture.comfyui prompt="a red kite" width=1000 height=512']);
        for (const name of ['Square', 'Wide', 'Tall']) expect(screen.getByRole('button', { name }).getAttribute('aria-pressed'), name).toBe('false');
    });

    it('sets the shape with the words, in sizes the kind takes', async () => {
        await card(['node gen my.sized prompt="a quiet harbour"']);
        fireEvent.click(screen.getByRole('button', { name: 'Wide' }));
        expect(setInput).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Wide' }).getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        // Square to wide changes the width alone: one op, one change of the job's inputs.
        expect(setInput).toHaveBeenCalledWith('gen', 'width', '1536', 'Make picture', {});
    });

    it('sends the words and a changed shape in one step', async () => {
        await card(['node gen my.sized prompt="a quiet harbour" width=1536 height=1024']);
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
        const url = screen.getByRole('textbox', { name: 'gen url' });
        // Each with a few words on hover.
        const said = url.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent).join(' ');
        expect(said).toContain('Your OpenAI key goes only to api.openai.com');
    });

    it('keeps ComfyUI\'s own inputs under More, the server too, each with its hint', async () => {
        const { container } = await card(['node gen picture.comfyui prompt="a red kite"']);
        expect(screen.getByRole('button', { name: 'Generator: ComfyUI' })).toBeTruthy();
        // On the card: the words, the shapes and four reference slots; nothing of ComfyUI's own.
        expect(screen.queryByRole('textbox', { name: 'gen server' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'More settings' }));
        for (const name of ['negative', 'checkpoint', 'workflow', 'server']) expect(screen.getByRole('textbox', { name: `gen ${name}` })).toBeTruthy();
        const server = screen.getByRole('textbox', { name: 'gen server' }) as HTMLInputElement;
        expect(server.value).toBe('127.0.0.1:8188');
        const hints = [...container.querySelectorAll('.oj-hint-desc')].map((hint) => hint.textContent ?? '');
        for (const words of ['This computer\'s unless set', 'Make lists the ones the server has', 'Sampler steps', 'The shape gives the long side']) {
            expect(hints.some((hint) => hint.includes(words)), words).toBe(true);
        }
        const more = container.querySelector<HTMLElement>('[data-picture-more]')!;
        expect(more.textContent).not.toMatch(/\.\.\.|…/);
        // Whole numbers as whole numbers, with their unit; decimals where they count.
        expect(more.textContent).toContain('20');
        expect(more.textContent).toContain('600 s');
        expect(more.textContent).toContain('7.00');
        expect(more.textContent).not.toMatch(/20\.00|600\.00|512\.00/);
        // The inputs kept for older patches stay out of the way at their defaults.
        for (const name of ['seed', 'width', 'height']) expect(within(more).queryByText(name, { exact: true }), name).toBeNull();
    });

    it('shows an older patch\'s seed and size under More, since it sets them', async () => {
        const { container } = await card(['node gen picture.comfyui prompt="a red kite" seed=7 width=768']);
        fireEvent.click(screen.getByRole('button', { name: 'More settings' }));
        const more = container.querySelector<HTMLElement>('[data-picture-more]')!;
        expect(within(more).queryByText('seed', { exact: true })).toBeTruthy();
        expect(within(more).queryByText('width', { exact: true })).toBeTruthy();
        expect(within(more).queryByText('height', { exact: true })).toBeNull();
        // Rows, each on one line, as with five inputs: More looks the same at any number.
        expect(more.querySelector('.auto-param-panel--rows')).not.toBeNull();
        expect(more.querySelectorAll('.oj-param-row')).toHaveLength(7);
        const hints = [...container.querySelectorAll('.oj-hint-desc')].map((hint) => hint.textContent ?? '');
        for (const words of ['0: from the shape', 'Each take adds one']) expect(hints.some((hint) => hint.includes(words)), words).toBe(true);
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

    it('says a wired prompt once: the field reads the words the wire brings, quietly, with one link mark naming where from; Enter still makes', async () => {
        session.values.set('words.text', '"a lighthouse in fog"');
        const socket = <span className="oj-port" data-node-id="gen" data-port-id="prompt" />;
        const model: CoreModel = { kinds: KINDS, patch: docFromLines(['node words text.join', 'node gen picture.openai take=2', 'wire words.text -> gen.prompt']), layout: docFromLines([]) };
        session.patch = model.patch;
        const node = projectGraph(model, emptyOverlay()).nodes.get('gen')!;
        const kind = KINDS.get('picture.openai')!;
        const { container } = render(<CorePictureCard node={node} kind={kind} generator={generatorOf(kind)!} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} promptSocket={socket} />);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        const field = prompt() as HTMLTextAreaElement;
        // The real words, not an arrow and a name; read only, not disabled, so it can be focused and Enter makes.
        expect(field.value).toBe('a lighthouse in fog');
        expect(field.readOnly).toBe(true);
        expect(field.disabled).toBe(false);
        expect(field.classList.contains('is-wired')).toBe(true);
        expect(field.getAttribute('placeholder')).toBe('');
        expect(container.textContent).not.toContain('←');
        // Typing changes nothing there.
        fireEvent.change(field, { target: { value: 'something else' } });
        expect(field.value).toBe('a lighthouse in fog');
        // One link mark, its hint naming the source.
        const links = container.querySelectorAll<HTMLElement>('[data-picture-link]');
        expect(links).toHaveLength(1);
        expect(links[0]!.dataset.pictureLink).toBe('words.text');
        expect(screen.getByRole('img', { name: 'Words from words.text' })).toBe(links[0]);
        fireEvent.mouseEnter(links[0]!);
        fireEvent.focus(links[0]!);
        expect(getHintState().target?.hint).toBe('Words from words.text');
        // The input's socket is the field's own, at its edge.
        expect(container.querySelector('.core-picture-card__field [data-picture-in-socket] [data-port-id="prompt"]')).not.toBeNull();
        fireEvent.keyDown(field, { key: 'Enter' });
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
        session.request.mockImplementation(async (line: string) => (line === 'jobs' ? jobsAnswer : { ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 2x2 ${pixels}` }], reasons: [] }));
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

describe('the Picture card on an engine that says its jobs', () => {
    const pill = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-picture-busy]');
    /** What the pill shows, word by word (a screen reader's words left out). */
    const shown = (container: HTMLElement) => [...(pill(container)?.children ?? [])].filter((part) => !part.classList.contains('sr-only')).map((part) => part.textContent).join(' ') || pill(container)?.textContent;
    const wait = (ms: number) => act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });

    it('shows the worker\'s word beside the seconds, in one pill', async () => {
        liveEngine();
        const { container } = await card(OPENAI);
        expect(pill(container)).toBeNull();
        tell('job gen started');
        expect(shown(container)).toBe('0 s');
        tell('job gen progress 0.100 asking');
        expect(shown(container)).toBe('asking 0 s');
        tell('job gen progress 0.500 making');
        await wait(1100);
        // One pill: the word, then the seconds; nothing else on the card says it.
        expect(container.querySelectorAll('[data-picture-busy]')).toHaveLength(1);
        expect(shown(container)).toBe('making 1 s');
        // The word is said to a screen reader; the seconds are not, every second.
        expect(pill(container)?.querySelector('[data-picture-word]')?.getAttribute('aria-hidden')).toBeNull();
        expect(container.querySelector('[data-picture-card]')!.getAttribute('data-picture-state')).toBe('busy');
        // A progress with no word shows the seconds alone.
        tell('job gen progress 0.700');
        expect(pill(container)?.querySelector('[data-picture-word]')).toBeNull();
        tell('job gen done ran 2.000');
        expect(pill(container)).toBeNull();
    });

    it('turns Make into Stop while the job runs: a square, the same place, a hint, and it sends cancel', async () => {
        liveEngine();
        const { container } = await card(OPENAI);
        const make = screen.getByRole('button', { name: 'Make' });
        tell('job gen started');
        const stop = screen.getByRole('button', { name: 'Stop' });
        // The same button, so focus stays where it was.
        expect(stop).toBe(make);
        expect(stop.textContent).toBe('');
        expect(stop.querySelector('svg rect')).not.toBeNull();
        expect(stop.className).toContain('core-picture-card__make');
        const described = stop.getAttribute('aria-describedby')!.split(' ');
        expect(described.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('The last one stays');
        expect(container.querySelector('[title]')).toBeNull();
        session.request.mockClear();
        fireEvent.click(stop);
        expect(session.request).toHaveBeenCalledWith('cancel gen');
        // Enter in the field makes nothing while it runs.
        fireEvent.keyDown(prompt(), { key: 'Enter' });
        expect(setInput).not.toHaveBeenCalled();
    });

    it('keeps the last picture after a stop, with no failure', async () => {
        liveEngine();
        const pixels = Buffer.from(new Uint8Array(2 * 2 * 4).fill(120)).toString('base64');
        session.request.mockImplementation(async (line: string) => (line === 'jobs' ? jobsAnswer : line.startsWith('cancel ') ? { ok: true, lines: [], reasons: [] } : { ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 2x2 ${pixels}` }], reasons: [] }));
        const { container } = await card(OPENAI);
        expect(await screen.findByRole('img')).toBeTruthy();
        tell('job gen started');
        tell('job gen progress 0.100 asking');
        fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
        tell('job gen stopped');
        await wait(0);
        const root = container.querySelector<HTMLElement>('[data-picture-card="gen"]')!;
        expect(root.dataset.pictureState).toBe('done');
        expect(screen.getByRole('img')).toBeTruthy();
        expect(container.querySelector('[data-picture-failure]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
    });

    it('says Queued in one word while the job waits for its worker, and Stop takes it out of the line', async () => {
        liveEngine();
        const { container } = await card(OPENAI);
        tell('job gen waiting');
        expect(pill(container)?.textContent).toBe('Queued');
        expect(pill(container)?.getAttribute('data-picture-busy')).toBe('queued');
        expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
        tell('job gen started');
        expect(shown(container)).toBe('0 s');
    });

    it('leaves the line when a wait behind a job above it is taken back, and offers Make', async () => {
        liveEngine();
        const { container } = await card(OPENAI);
        tell('job gen waiting');
        expect(pill(container)?.textContent).toBe('Queued');
        // The job above failed or made what it made before: no job is asked.
        tell('job gen stopped');
        await wait(0);
        expect(pill(container)).toBeNull();
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
        expect(container.querySelector('[data-picture-failure]')).toBeNull();
    });

    it('reads a job that runs as it comes, from what jobs answers', async () => {
        liveEngine([{ head: 'running', rest: 'gen 0.400 fetching' }]);
        const { container } = await card(OPENAI);
        expect(pill(container)?.querySelector('[data-picture-word]')?.textContent).toBe('fetching');
        expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    });

    it('a job that begins ends the failure shown before', async () => {
        liveEngine();
        const { container } = await card(OPENAI);
        act(() => notices.forEach((listener) => listener({ level: 'failed', node: 'gen', text: "node 'gen' failed a job: the worker failed: HTTP 429" })));
        expect(container.querySelector('[data-picture-failure]')).not.toBeNull();
        tell('job gen started');
        expect(container.querySelector('[data-picture-failure]')).toBeNull();
    });

    it('offers no Stop on an older engine, which refuses jobs and says no job news: busy shows, as before', async () => {
        session.values.set('gen.busy', '1');
        const { container } = await card(OPENAI);
        expect(session.request).toHaveBeenCalledWith('jobs');
        expect(shown(container)).toBe('0 s');
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
        expect(container.querySelector('[data-picture-stop]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Make' }).getAttribute('aria-disabled')).toBe('true');
    });
});

describe('the Picture card on an engine that runs only what is pressed', () => {
    const wait = (ms: number) => act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
    });
    /** An engine that knows `make`: it answers each press with `making gen <what>`. */
    function pressing(...answers: string[]) {
        liveEngine();
        const said = [...answers];
        session.request.mockImplementation(async (line: string) => {
            if (line === 'jobs') return jobsAnswer;
            if (line.startsWith('make ')) return { ok: true, lines: [{ head: 'making', rest: `gen ${said.shift() ?? 'started'}` }], reasons: [] };
            return emptyPixels(line);
        });
    }
    // A press is followed by a settle of the picture, which asks once more a moment later: let it end here.
    afterEach(() => wait(SETTLE_AGAIN_MS * 2));
    const presses = () => session.request.mock.calls.filter(([line]) => line === 'make gen');
    /** Whether every edit came before the first press. */
    const editsFirst = () => {
        const first = session.request.mock.calls.findIndex(([line]) => line === 'make gen');
        const pressedAt = session.request.mock.invocationCallOrder[first]!;
        return setInput.mock.invocationCallOrder.every((at) => at < pressedAt);
    };

    it('Make sends the words, then one press', async () => {
        pressing('started');
        await card(OPENAI);
        fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await wait(0);
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(setInput).toHaveBeenCalledWith('gen', 'prompt', '"a lighthouse"', 'Make picture', {});
        expect(presses()).toHaveLength(1);
        expect(editsFirst()).toBe(true);
    });

    it('Enter does the same', async () => {
        pressing('started');
        await card(OPENAI);
        fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
        fireEvent.keyDown(prompt(), { key: 'Enter' });
        await wait(0);
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(presses()).toHaveLength(1);
        expect(editsFirst()).toBe(true);
    });

    it('presses with the words it has when they wait for a press, and turns no take', async () => {
        pressing('started');
        await card(OPENAI);
        tell('job gen waiting press');
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await wait(0);
        expect(setInput).not.toHaveBeenCalled();
        expect(presses()).toHaveLength(1);
    });

    it('turns take and presses again when the picture is for these words already', async () => {
        pressing('done', 'started');
        await card([...OPENAI.map((line) => `${line} take=4`)]);
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await wait(0);
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(setInput).toHaveBeenCalledWith('gen', 'take', '5', 'Another take');
        expect(presses()).toHaveLength(2);
        const [, second] = session.request.mock.calls.map(([line], at) => (line === 'make gen' ? session.request.mock.invocationCallOrder[at]! : -1)).filter((at) => at >= 0);
        expect(setInput.mock.invocationCallOrder[0]!).toBeLessThan(second!);
    });

    it('presses once for a click that comes while the press is answered', async () => {
        pressing('started');
        await card(OPENAI);
        fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        fireEvent.keyDown(prompt(), { key: 'Enter' });
        await wait(0);
        expect(setInput).toHaveBeenCalledTimes(1);
        expect(presses()).toHaveLength(1);
    });

    it('turns take on an engine from before presses, which runs a job when its inputs change', async () => {
        liveEngine();
        session.request.mockImplementation(async (line: string) => (line === 'jobs' ? jobsAnswer
            : line.startsWith('make ') ? { ok: false, lines: [], reasons: ["unknown request 'make' (an op, ...)"] } : emptyPixels(line)));
        await card([...OPENAI.map((line) => `${line} take=4`)]);
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await wait(0);
        expect(setInput).toHaveBeenCalledWith('gen', 'take', '5', 'Another take');
    });

    it('dims the last picture while it waits for a press, quietly, and shows it at full strength once made or kept', async () => {
        liveEngine();
        const pixels = Buffer.from(new Uint8Array(2 * 2 * 4).fill(120)).toString('base64');
        session.request.mockImplementation(async (line: string) => (line === 'jobs' ? jobsAnswer : { ok: true, lines: [{ head: 'pixels', rest: `${line.split(' ')[1]} 2x2 ${pixels}` }], reasons: [] }));
        const { container } = await card(OPENAI);
        expect(await screen.findByRole('img')).toBeTruthy();
        const frame = () => container.querySelector<HTMLElement>('.core-picture-card__frame')!;
        expect(frame().dataset.behind).toBeUndefined();
        tell('job gen waiting press');
        expect(frame().dataset.behind).toBe('true');
        // No words, no mark: the same words as at rest.
        const root = container.querySelector<HTMLElement>('[data-picture-card="gen"]')!;
        expect(root.querySelector('[data-picture-busy], [data-picture-failure]')).toBeNull();
        // Make is the ready, primary control.
        const make = screen.getByRole('button', { name: 'Make' });
        expect(make.getAttribute('aria-disabled')).toBe('false');
        expect(make.className).toContain('oj-btn--primary');
        tell('job gen done kept 0.000');
        expect(frame().dataset.behind).toBeUndefined();
        tell('job gen waiting press');
        tell('job gen started');
        expect(frame().dataset.behind).toBeUndefined();
    });

    it('turns no take when its own picture is made but the press began a job downstream', async () => {
        liveEngine();
        session.request.mockImplementation(async (line: string) => {
            if (line === 'jobs') return jobsAnswer;
            if (line.startsWith('make ')) return { ok: true, lines: [{ head: 'making', rest: 'gen done' }, { head: 'making', rest: 'next started' }], reasons: [] };
            return emptyPixels(line);
        });
        await card([...OPENAI.map((line) => `${line} take=4`)]);
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await wait(0);
        expect(setInput).not.toHaveBeenCalled();
        expect(presses()).toHaveLength(1);
    });

    it('latches live with one small icon, its state in the tint alone, set with `live <node> on|off` and following the news', async () => {
        liveEngine();
        session.request.mockImplementation(async (line: string) => {
            if (line === 'jobs') return jobsAnswer;
            if (line.startsWith('live ')) return { ok: true, lines: [{ head: 'live', rest: line.slice('live '.length) }], reasons: [] };
            return emptyPixels(line);
        });
        const { container } = await card(OPENAI);
        const latch = screen.getByRole('button', { name: 'Live' });
        expect(latch.textContent).toBe('');
        expect(latch.getAttribute('aria-pressed')).toBe('false');
        await act(async () => {
            fireEvent.click(latch);
        });
        expect(session.request).toHaveBeenCalledWith('live gen on');
        expect(screen.getByRole('button', { name: 'Live' }).getAttribute('aria-pressed')).toBe('true');
        expect(screen.getByRole('button', { name: 'Live' }).className).toContain('is-active');
        // No word says it: the card's words are those of a card at rest.
        expect(visibleWords(container.querySelector<HTMLElement>('[data-picture-card="gen"]')!)).not.toContain('Live');
        // Turned off elsewhere on this machine (another window): the news says so.
        act(() => heard.get('live')?.forEach((listener) => listener('gen', false)));
        expect(screen.getByRole('button', { name: 'Live' }).getAttribute('aria-pressed')).toBe('false');
    });

    it('starts latched when `jobs` lists the node live, and has no latch on an engine that does not say its jobs', async () => {
        liveEngine([{ head: 'live', rest: 'gen' }]);
        await card(OPENAI);
        expect(screen.getByRole('button', { name: 'Live' }).getAttribute('aria-pressed')).toBe('true');
        cleanup();
        _forgetJobsForTests(session);
        jobsAnswer = { ok: false, lines: [], reasons: ["unknown request 'jobs'"] };
        await card(OPENAI);
        expect(screen.queryByRole('button', { name: 'Live' })).toBeNull();
    });

    it('a Make answered by a kept result, no end said, rests once the picture is read: not busy, Make ready, no Stop', async () => {
        pressing('kept');
        const { container } = await card(OPENAI);
        fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await wait(0);
        expect(presses()).toHaveLength(1);
        // No job runs: the card is busy only while it reads the kept picture, a moment.
        await wait(SETTLE_AGAIN_MS * 2);
        expect(container.querySelector<HTMLElement>('[data-picture-card="gen"]')!.dataset.pictureState).not.toBe('busy');
        expect(screen.getByRole('button', { name: 'Make' }).getAttribute('aria-disabled')).toBe('false');
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    });

    it('rests while it waits for a press: no pill, no failure, Make ready, the state not busy', async () => {
        pressing();
        const { container } = await card(OPENAI);
        tell('job gen waiting press');
        await wait(0);
        expect(container.querySelector('[data-picture-busy]')).toBeNull();
        expect(container.querySelector('[data-picture-failure]')).toBeNull();
        expect(container.querySelector<HTMLElement>('[data-picture-card="gen"]')!.dataset.pictureState).not.toBe('busy');
        expect(screen.getByRole('button', { name: 'Make' }).getAttribute('aria-disabled')).toBe('false');
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    });

    describe('a generator not allowed yet', () => {
        const CODEX = ['node gen picture.codex'];
        const DESKTOP = { state: 'running', patch: '/home/me/Songs/one.oj', door: { url: 'ws://127.0.0.1:1', word: 'w' }, pid: 1, restarts: 0 } as never;
        /**
         * The engine said `allowed picture.codex` and the session read the kinds again (`kinds`):
         * the card is not drawn again from outside, its node did not change.
         */
        function allowedNow() {
            session.kinds = new Map([...KINDS].map(([id, kind]) => [id, id === 'picture.codex' ? { ...kind, allowed: true } : kind]));
            act(() => heard.get('kinds')?.forEach((listener) => listener(session.kinds)));
        }
        afterEach(() => {
            setAllowWorker(null);
            session.kinds = KINDS;
        });

        it('shows Allow in Make\'s place before any press, with what it runs and where it sends on hover', async () => {
            pressing('started');
            setAllowWorker(vi.fn(async () => 'no' as const));
            useCoreRuntime.setState({ engine: DESKTOP });
            const { container } = await card(CODEX, 'gen', undefined, false);
            expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
            const allow = screen.getByRole('button', { name: 'Allow' });
            expect(allow.closest('.core-picture-card__make-group')).toBeTruthy();
            expect(allow.classList.contains('core-picture-card__make')).toBe(true);
            // No failure pill, no long toast: nothing was pressed.
            expect(container.querySelector('[data-picture-failure]')).toBeNull();
            expect(allowHint(WITH_OLDER.get('picture.codex')!)).toBe('Runs codex on this computer. Sends to OpenAI. Uses your plan.');
        });

        it('sends no press while not allowed: Enter and Allow ask the app, nothing else', async () => {
            pressing('started');
            const allowWorker = vi.fn(async () => 'no' as const);
            setAllowWorker(allowWorker);
            useCoreRuntime.setState({ engine: DESKTOP });
            await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            await wait(0);
            fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
            await wait(0);
            expect(allowWorker).toHaveBeenCalledWith('picture.codex', '/home/me/Songs/one.oj');
            expect(allowWorker).toHaveBeenCalledTimes(2);
            expect(presses()).toHaveLength(0);
            expect(setInput).not.toHaveBeenCalled();
        });

        it('after a yes, once the kinds say allowed, the Enter that asked makes the picture once', async () => {
            pressing('started');
            let yes: (said: AllowSaid) => void = () => {};
            const allowWorker = vi.fn(() => new Promise<AllowSaid>((resolve) => {
                yes = resolve;
            }));
            setAllowWorker(allowWorker);
            useCoreRuntime.setState({ engine: DESKTOP });
            await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            // While the dialog is open, Allow asks nothing more.
            fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
            expect(allowWorker).toHaveBeenCalledTimes(1);
            await act(async () => yes('yes'));
            expect(presses()).toHaveLength(0);
            // The engine says `allowed picture.codex`; the kinds are read again.
            allowedNow();
            await wait(0);
            expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy();
            expect(setInput).toHaveBeenCalledTimes(1);
            expect(setInput).toHaveBeenCalledWith('gen', 'prompt', '"a lighthouse"', 'Make picture', {});
            expect(presses()).toHaveLength(1);
            // Read again, nothing more is made.
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(1);
        });

        it('makes nothing after a no, or after an Allow pressed with no words', async () => {
            pressing('started');
            setAllowWorker(vi.fn(async () => 'no' as const));
            useCoreRuntime.setState({ engine: DESKTOP });
            await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            await wait(0);
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(0);
            cleanup();
            session.kinds = KINDS;
            setAllowWorker(vi.fn(async () => 'yes' as const));
            await card(CODEX, 'gen', undefined, false);
            fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
            await wait(0);
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(0);
            expect(setInput).not.toHaveBeenCalled();
        });

        /** An Allow whose dialog answers when the test says. */
        function dialogOpen() {
            let answer: (said: AllowSaid) => void = () => {};
            let fail: (why: Error) => void = () => {};
            const allowWorker = vi.fn(() => new Promise<AllowSaid>((resolve, reject) => {
                answer = resolve;
                fail = reject;
            }));
            setAllowWorker(allowWorker);
            return { allowWorker, answer: (said: AllowSaid) => act(async () => answer(said)), fail: (why: string) => act(async () => fail(new Error(why))) };
        }

        it('a kind allowed from elsewhere while the dialog is open makes nothing; only this dialog\'s yes makes', async () => {
            pressing('started');
            const dialog = dialogOpen();
            useCoreRuntime.setState({ engine: DESKTOP });
            await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            // A terminal's `oj grant` (or another window) while the dialog is open.
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(0);
            expect(setInput).not.toHaveBeenCalled();
            // Not now: nothing, ever.
            await dialog.answer('no');
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(0);
            expect(setInput).not.toHaveBeenCalled();
        });

        it('a yes after the kind was allowed from elsewhere makes once; an Allow answered with no dialog makes nothing', async () => {
            pressing('started');
            const dialog = dialogOpen();
            useCoreRuntime.setState({ engine: DESKTOP });
            await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(0);
            await dialog.answer('yes');
            await wait(0);
            expect(setInput).toHaveBeenCalledWith('gen', 'prompt', '"a lighthouse"', 'Make picture', {});
            expect(presses()).toHaveLength(1);
            cleanup();
            session.kinds = KINDS;
            setInput.mockClear();
            // Allowed already when asked: no dialog said yes, so nothing is made.
            setAllowWorker(vi.fn(async () => 'already' as const));
            await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            await wait(0);
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(1);
            expect(setInput).not.toHaveBeenCalled();
        });

        it('a yes makes nothing when the words changed while the dialog was open', async () => {
            pressing('started');
            const dialog = dialogOpen();
            useCoreRuntime.setState({ engine: DESKTOP });
            await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            fireEvent.change(prompt(), { target: { value: 'a lighthouse at night' } });
            await dialog.answer('yes');
            allowedNow();
            await wait(0);
            expect(presses()).toHaveLength(0);
            expect(setInput).not.toHaveBeenCalled();
        });

        it('an Allow that fails says why where failures are said, with no words held; Not now says nothing', async () => {
            pressing('started');
            const dialog = dialogOpen();
            useCoreRuntime.setState({ engine: DESKTOP });
            const { container } = await card(CODEX, 'gen', undefined, false);
            fireEvent.change(prompt(), { target: { value: 'a lighthouse' } });
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            const why = 'picture.codex is no longer the version that was shown (aa): it is bb now, so nothing was allowed. Show it again';
            await dialog.fail(why);
            const pill = await screen.findByText('Failed');
            expect(pill.closest('[data-picture-failure]')?.getAttribute('data-picture-failure')).toBe('failed');
            expect(pill.closest('[role="status"]')).toBeTruthy();
            const described = pill.closest('[aria-describedby]')!.getAttribute('aria-describedby')!.split(' ');
            expect(described.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain(why);
            expect(presses()).toHaveLength(0);
            // Not now: no failure.
            const again = dialogOpen();
            fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
            await again.answer('no');
            expect(container.querySelector('[data-picture-failure]')).toBeNull();
        });

        it('where the page cannot copy, the command shows as text to select', async () => {
            pressing('started');
            useCoreRuntime.setState({ engine: DESKTOP });
            const writeText = vi.fn(async () => {
                throw new Error('not allowed');
            });
            Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
            const { container } = await card(CODEX, 'gen', undefined, false);
            expect(container.querySelector('[data-grant-command]')).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Copy the command that allows it' }));
            await wait(0);
            const shown = container.querySelector<HTMLElement>('[data-grant-command]');
            expect(shown?.textContent).toBe('oj grant picture.codex /home/me/Songs/one.oj');
            expect(shown?.tagName).toBe('CODE');
            // A click elsewhere puts it away.
            fireEvent.pointerDown(document.body);
            expect(container.querySelector('[data-grant-command]')).toBeNull();
            // No clipboard at all: the same.
            Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
            fireEvent.click(screen.getByRole('button', { name: 'Copy the command that allows it' }));
            await wait(0);
            expect(container.querySelector('[data-grant-command]')?.textContent).toBe('oj grant picture.codex /home/me/Songs/one.oj');
        });

        it('outside the desktop app, offers the command to copy in the same place, and no Allow', async () => {
            pressing('started');
            useCoreRuntime.setState({ engine: DESKTOP });
            const writeText = vi.fn(async () => undefined);
            Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
            await card(CODEX, 'gen', undefined, false);
            expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
            expect(screen.queryByRole('button', { name: 'Make' })).toBeNull();
            const copy = screen.getByRole('button', { name: 'Copy the command that allows it' });
            expect(copy.closest('.core-picture-card__make-group')).toBeTruthy();
            expect(copy.dataset.pictureCopyGrant).toBe('oj grant picture.codex /home/me/Songs/one.oj');
            // No sentence on the card: the command is the hover's.
            expect(screen.queryByText('oj grant picture.codex /home/me/Songs/one.oj')).toBeNull();
            fireEvent.click(copy);
            await wait(0);
            expect(writeText).toHaveBeenCalledWith('oj grant picture.codex /home/me/Songs/one.oj');
            fireEvent.keyDown(prompt(), { key: 'Enter' });
            await wait(0);
            expect(presses()).toHaveLength(0);
        });
    });
});

describe('the generator mark', () => {
    it('says where a kind sends the words and that it uses a plan, on hover only', async () => {
        const { container } = await card(['node gen picture.codex prompt="a red kite"']);
        const mark = screen.getByRole('button', { name: 'Generator: ChatGPT' });
        expect(mark.getAttribute('data-outside')).toBe('Sends to OpenAI. Uses your plan.');
        const described = mark.getAttribute('aria-describedby')!.split(' ');
        expect(described.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('Sends to OpenAI. Uses your plan.');
        // Never as visible text on the card.
        const root = container.querySelector<HTMLElement>('[data-picture-card="gen"]')!;
        const words = visibleWords(root).join(' ');
        expect(words).not.toContain('OpenAI');
        expect(words).not.toContain('plan');
    });

    it('says that Gemini sends to Google and uses your plan, on hover only', async () => {
        const { container } = await card(['node gen picture.banana prompt="a red kite"']);
        const mark = screen.getByRole('button', { name: 'Generator: Gemini' });
        expect(mark.getAttribute('data-outside')).toBe('Sends to Google. Uses your plan.');
        const described = mark.getAttribute('aria-describedby')!.split(' ');
        expect(described.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('Sends to Google. Uses your plan.');
        // The bubble on hover: the generator's name, then where and what.
        fireEvent.pointerEnter(mark, { pointerType: 'mouse' });
        expect(getHintState().target?.hint).toBe('Gemini. Sends to Google. Uses your plan.');
        fireEvent.pointerLeave(mark, { pointerType: 'mouse' });
        resetHints();
        const words = visibleWords(container.querySelector<HTMLElement>('[data-picture-card="gen"]')!).join(' ');
        expect(words).not.toContain('Google');
        expect(words).not.toContain('plan');
    });

    it('says nothing of it for a kind that sends nowhere', async () => {
        await card(['node gen my.paint prompt="a red kite"']);
        expect(screen.getByRole('button', { name: 'Generator: Paint' }).hasAttribute('data-outside')).toBe(false);
    });

    it('says that ComfyUI sends to a server and counts each picture, and the images API is paid', async () => {
        await card(['node gen picture.comfyui prompt="a red kite"']);
        expect(screen.getByRole('button', { name: 'Generator: ComfyUI' }).getAttribute('data-outside')).toBe('Sends to a ComfyUI server. Each picture counts as a run.');
        cleanup();
        await card(OPENAI);
        expect(screen.getByRole('button', { name: 'Generator: Images API' }).getAttribute('data-outside')).toBe('Sends to OpenAI. Each picture is paid.');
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
            // The job board asks `jobs` once too (`job: true`); the picture is asked for once.
            expect(session.request.mock.calls.map(([line]) => line).filter((line) => line !== 'jobs')).toEqual(['pixels box/gen.picture 640']);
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

    it('reads its job by the name the engine says it with, box/gen, and is asked for again when it ends', async () => {
        liveEngine([{ head: 'waiting', rest: 'box/gen' }]);
        const was = { kinds: session.kinds, patch: session.patch };
        Object.assign(session, { insides: new Map(), patch: docFromLines(['node box group.box']) });
        try {
            const { result } = renderHook(() => ({
                job: useCoreJob('box/gen'),
                picture: useCorePicture('box/gen.picture', { side: 640, node: 'box/gen', job: true, poll: 0 }),
            }));
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
            expect(result.current.job.job).toMatchObject({ phase: 'waiting' });
            tell('job box/gen progress 0.100 asking');
            expect(result.current.job.job).toMatchObject({ phase: 'running', word: 'asking' });
            // Another node of the same name, in the patch itself, is another job.
            expect(result.current.job.jobs?.get('gen')).toBeNull();
            session.request.mockClear();
            tell('job box/gen done ran 1.000');
            expect(result.current.job.job).toBeNull();
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 0));
            });
            expect(session.request).toHaveBeenCalledWith('pixels box/gen.picture 640');
            await act(async () => {
                await result.current.job.jobs!.cancel('box/gen');
            });
            expect(session.request).toHaveBeenCalledWith('cancel box/gen');
        } finally {
            Object.assign(session, was);
            delete (session as { insides?: unknown }).insides;
        }
    });
});

describe('a ComfyUI card on a workflow of your own', () => {
    /** ComfyUI as the engine lists it with a copy beside the patch: its workflows by name, with the `$` names each says. */
    function withWorkflows<T>(workflows: Record<string, string[]>, then: () => Promise<T>): Promise<T> {
        const shippedComfy = WITH_OLDER.get('picture.comfyui')!;
        WITH_OLDER.set('picture.comfyui', { ...shippedComfy, workflows });
        return then().finally(() => WITH_OLDER.set('picture.comfyui', shippedComfy));
    }
    const moreNames = (container: HTMLElement) => {
        fireEvent.click(screen.getByRole('button', { name: 'More settings' }));
        const more = container.querySelector<HTMLElement>('[data-picture-more]')!;
        const rows = [...more.querySelectorAll('.oj-param-row')].map((row) => row.textContent ?? '');
        const texts = ['negative', 'checkpoint', 'workflow', 'server'].filter((name) => within(more).queryByRole('textbox', { name: `gen ${name}` }));
        return { rows, texts };
    };

    it('shows under More only what the workflow binds, and always where it runs', () => withWorkflows({ 'flux-1a2b3c4d': ['height', 'prompt', 'seed', 'steps', 'width'] }, async () => {
        const { container } = await card(['node gen picture.comfyui prompt="a red kite" workflow="flux-1a2b3c4d"']);
        const { rows, texts } = moreNames(container);
        // No $negative, $checkpoint, $cfg or $strength: no rows for them.
        expect(texts).toEqual(['workflow', 'server']);
        expect(rows.some((row) => row.includes('steps'))).toBe(true);
        expect(rows.some((row) => row.includes('size'))).toBe(true);
        expect(rows.some((row) => row.includes('wait'))).toBe(true);
        for (const name of ['cfg', 'strength']) expect(rows.some((row) => row.includes(name)), name).toBe(false);
    }));

    it('with no Steps in the workflow shows no Steps row', () => withWorkflows({ mine: ['prompt'] }, async () => {
        const { container } = await card(['node gen picture.comfyui prompt="a red kite" workflow="mine"']);
        const { rows, texts } = moreNames(container);
        expect(texts).toEqual(['workflow', 'server']);
        for (const name of ['steps', 'cfg', 'strength', 'size']) expect(rows.some((row) => row.includes(name)), name).toBe(false);
    }));

    it('shows everything for the shipped workflows and for a workflow the kind does not list', () => withWorkflows({ mine: ['prompt'] }, async () => {
        for (const line of ['node gen picture.comfyui prompt="a red kite"', 'node gen picture.comfyui prompt="a red kite" workflow="upscale"']) {
            const { container } = await card([line]);
            const { texts } = moreNames(container);
            expect(texts).toEqual(['negative', 'checkpoint', 'workflow', 'server']);
            cleanup();
        }
    }));

    it('shows no shapes for a workflow that binds neither width nor height, and shows them for one that binds either', () => withWorkflows({ upscaler: ['image'], tall: ['height', 'prompt'], mine: ['prompt', 'width'] }, async () => {
        await card(['node gen picture.comfyui prompt="a red kite" workflow="upscaler"']);
        expect(screen.queryByRole('group', { name: 'Shape' })).toBeNull();
        expect(screen.getByRole('button', { name: 'More settings' })).toBeTruthy();
        for (const name of ['tall', 'mine', 'upscale']) {
            cleanup();
            await card([`node gen picture.comfyui prompt="a red kite" workflow="${name}"`]);
            expect(screen.getByRole('group', { name: 'Shape' }), name).toBeTruthy();
        }
    }));

    it('takes the keys in its prompt field when it was just made from a dropped workflow, once', async () => {
        askPromptFocus('gen');
        await card(['node gen picture.comfyui workflow="mine"']);
        expect(document.activeElement).toBe(prompt());
        cleanup();
        await card(['node gen picture.comfyui workflow="mine"']);
        expect(document.activeElement).not.toBe(prompt());
    });
});
