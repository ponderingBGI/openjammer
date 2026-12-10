/**
 * Start the engine in this page (`?core=web`, plan step A13): fetch and check
 * its files (`webAssets.ts`), start the page's audio with the engine on its
 * audio thread (`ojWebProcessor.ts`), and hand `CoreSession` a socket factory
 * whose sockets are channels to that engine. The rest of the interface is
 * the same as for an engine on the computer.
 *
 * The engine plays this tab's project (`webProjects.ts`): its log is merged
 * in at the start, and every edit's stamped lines come back here to be
 * written to it, with the ops of its song. Its versions (`../versions.ts`) are taken here too, from
 * snapshots the engine gives, named in the words of the edit history.
 */

import processorUrl from './ojWebProcessor.ts?worker&url';
import { loadBundle, loadExample, type WebBundle } from './webAssets';
import { portSocketFactory } from './portSocket';
import type { SocketFactory } from '../CoreSession';
import type { Stamped } from './webLog';
import { ProjectWriter, chooseProject, lockProject, projectFromExample, rememberProject, rememberedProject, spillProject, spilledProject, unspillProject, type ProjectChoice } from './webProjects';
import { useWebProject } from './webProjectStore';
import { opfsStorage, type ProjectMeta } from './webStorage';
import { importOldSong, oldSongWaiting } from './webImportOld';
import { useCoreRuntime } from '../coreRuntime';
import { BlobDesk, namedBlobs, type BlobAnswer, type BlobContext } from './webBlobs';
import { VersionKeeper, readVersions, type Snapshot, type Version } from '../versions';
import { useHistoryStore } from '../../store/historyStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { SongStart } from './webSongStart';
import { setRenderSource, soundDecoder } from './webRender';
import { describeHistoryEntry } from '../../a11y/historyPhrase';

/** The patch a page's first project starts with, and that project's name. */
export const FIRST_EXAMPLE = 'wobble';
const FIRST_NAME = 'Wobble';

/** The engine running in this page. */
export interface WebCore {
    /** For `CoreSession`: each socket is a new channel to the engine. */
    socket: SocketFactory;
    /** The word its door wants, made up here. */
    word: string;
    /** What could not be loaded but did not stop the engine (a kind's module, say). */
    problems: string[];
    /** The project it plays. */
    project: ProjectChoice;
    /** Resolves once every edit taken so far is written. */
    drained(): Promise<void>;
    /** Whether the page's audio runs (a browser waits for a touch on the page). */
    running(): boolean;
    close(): void;
}

function makeWord(): string {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The hash of the engine's index this page was built with, when it was (`vite.config.ts`). */
function corePin(): string | null {
    return typeof __OJ_CORE_WEB_PIN__ === 'string' ? __OJ_CORE_WEB_PIN__ : null;
}

/** The folder of the engine's files on this page's origin. */
function folder(): string {
    const base = new URL(import.meta.env.BASE_URL ?? '/', window.location.href);
    if (base.origin !== window.location.origin) throw new Error('the engine’s files must come from this page’s own origin');
    return new URL('core-web/', base).href;
}

export async function startWebCore(example = FIRST_EXAMPLE): Promise<WebCore> {
    const bundle: WebBundle = await loadBundle(folder(), example, undefined, corePin());
    // Copies for the second engine (`webRender.ts`): the first ones go to the audio thread.
    const engineBytes = bundle.engine.slice(0);
    const kindsKept = bundle.kinds.map((kind) => (kind.module ? { ...kind, module: kind.module.slice(0) } : kind));
    const decoder = soundDecoder(engineBytes);
    const context = new AudioContext({ latencyHint: 'interactive' });
    await context.audioWorklet.addModule(processorUrl);
    const node = new AudioWorkletNode(context, 'oj-web', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    node.connect(context.destination);

    let endEngine: (why: string) => void = () => {};
    const ended = new Promise<string>((resolve) => (endEngine = resolve));
    const latencyMs = () => ((context.baseLatency ?? 0) + (context.outputLatency ?? 0)) * 1000;
    const word = makeWord();

    const project = await chooseProject({
        storage: opfsStorage,
        example: { name: FIRST_NAME, patch: bundle.patch },
        remembered: rememberedProject,
        remember: rememberProject,
        lock: lockProject,
        spilled: spilledProject,
        unspill: unspillProject,
    });
    const writer = project.storage && project.meta && !project.readOnly ? new ProjectWriter(project.storage, project.meta.id, (save, why) => setSave(save, why), project.logBytes) : null;
    // The project's sounds: kept in its folder, given to the engine as its patch names them.
    const desk = new BlobDesk(project.storage, project.meta?.id ?? null, !!writer, (why) => setSave('unsaved', why), decoder.decode);
    await desk.open().catch((error: unknown) => console.warn('[core] the project’s sounds could not be read:', error));
    const give = async (hashes: Iterable<string>) => {
        for (const hash of hashes) {
            const bytes = await desk.bytes(hash);
            // A copy goes: the desk may hold these bytes in memory.
            const copy = bytes?.slice();
            if (copy) node.port.postMessage({ type: 'give', hash, bytes: copy }, [copy.buffer]);
        }
    };
    // The sounds the song plays go to the engine decoded, off the audio thread.
    const decoding = new Set<string>();
    const decodeFor = async (hashes: Iterable<string>) => {
        for (const hash of hashes) {
            if (decoding.has(hash)) continue;
            decoding.add(hash);
            try {
                const bytes = await desk.bytes(hash);
                const decoded = bytes ? await decoder.decode(hash, bytes) : { why: 'this page does not hold its bytes' };
                if ('why' in decoded) node.port.postMessage({ type: 'decoded', hash, why: decoded.why });
                else node.port.postMessage({ type: 'decoded', hash, sound: decoded.sound }, [decoded.sound.samples.buffer]);
            } finally {
                decoding.delete(hash);
            }
        }
    };

    // Snapshots and steps back are asked of the engine and answered on its port.
    let asked = 0;
    const answers = new Map<number, (said: Said) => void>();
    const ask = (message: Record<string, unknown>) =>
        new Promise<Said>((resolve) => {
            const id = ++asked;
            answers.set(id, resolve);
            node.port.postMessage({ ...message, ask: id });
        });
    // Going back gives the engine the sounds the version names first, so it never lacks them.
    const keeper = writer && project.storage && project.meta ? makeKeeper(project.storage, project.meta.id, project.versions, writer, ask, (named) => give(namedBlobs(named).keys())) : null;
    const shownVersions = keeper ? null : readVersions(project.versions);
    showProject(project, writer, keeper, shownVersions, bundle.examples);
    // A page that goes cannot wait for a write: what is not on disk yet is kept for the next tab.
    const spill = () => {
        if (writer && project.meta) spillProject(project.meta.id, writer.unwritten());
    };
    window.addEventListener('pagehide', spill);

    const booted = new Promise<string[]>((resolve, reject) => {
        node.port.onmessage = (event: MessageEvent<Said>) => {
            const said = event.data;
            if (said.type === 'aside' && said.ask !== undefined && said.line && said.context) {
                const id = said.ask;
                const answered = (answer: BlobAnswer) => {
                    const bytes = answer.give?.bytes.slice();
                    const sent = answer.give && bytes ? { ...answer, give: { hash: answer.give.hash, bytes } } : answer;
                    // A decoded sound is the desk's no longer: it goes, not a copy.
                    const moved = [...(bytes ? [bytes.buffer] : []), ...(answer.sound ? [answer.sound.sound.samples.buffer] : [])];
                    node.port.postMessage({ type: 'answered', ask: id, answer: sent }, moved);
                };
                desk.answer(said.line, said.context).then(
                    (answer) => answered(answer ?? { text: 'why not a request about blobs\nrefused' }),
                    (error: unknown) => answered({ text: `why ${error instanceof Error ? error.message : String(error)}\nrefused` }),
                );
            } else if (said.ask !== undefined) {
                answers.get(said.ask)?.(said);
                answers.delete(said.ask);
            } else if (said.type === 'keep' && said.stamped) {
                writer?.keep(said.stamped);
                keeper?.edited(said.stamped.song?.length ? songStart.take() : undefined);
            } else if (said.type === 'snapshot' && said.patch !== undefined && said.layout !== undefined) {
                // The project just before a destructive edit.
                void keeper?.before({ patch: said.patch, layout: said.layout, song: said.song ?? '', at: writer?.accepted ?? 0 }).catch(() => undefined);
            } else if (said.type === 'lacking' && said.hashes) {
                void give(said.hashes);
            } else if (said.type === 'sounds' && said.hashes) {
                void decodeFor(said.hashes);
            } else if (said.type === 'problem' && said.text) {
                console.warn(`[core] ${said.text}`);
            } else if (said.type === 'booted') {
                // A new project's first lines: what it started with.
                if (said.stamped) writer?.keep(said.stamped);
                // Its sounds go to the engine before anyone connects, so no one sees them missing.
                void give(said.lacking ?? []).finally(() => resolve(said.problems ?? []));
                void decodeFor(said.sounds ?? []);
            } else if (said.type === 'failed') {
                const why = (said.reasons ?? []).join('; ') || 'the engine did not start';
                endEngine(why);
                reject(new Error(why));
            }
        };
    });
    const modules = bundle.kinds.flatMap((kind) => (kind.module ? [kind.module] : []));
    node.port.postMessage(
        { type: 'boot', engine: bundle.engine, kinds: bundle.kinds, start: project.start, peer: `page-${makeWord().slice(0, 12)}`, readOnly: project.readOnly, word, latencyMs: latencyMs() },
        [bundle.engine, ...modules],
    );

    const tell = () => node.port.postMessage({ type: 'sound', running: context.state === 'running', latencyMs: latencyMs() });
    context.onstatechange = tell;
    // A browser starts a page's audio only after a person touched the page.
    const start = () => {
        if (context.state === 'suspended') void context.resume().then(tell, tell);
    };
    const events = ['pointerdown', 'keydown'] as const;
    for (const name of events) window.addEventListener(name, start, { capture: true });
    start();
    tell();

    const problems = await booted;
    // A render is made of what the page plays, in a worker of its own.
    setRenderSource({
        engine: engineBytes,
        kinds: kindsKept,
        snapshot: async () => {
            const said = await ask({ type: 'snapshot' });
            return { patch: said.patch ?? '', song: said.song ?? '' };
        },
        bytes: (hash) => desk.bytes(hash),
    });
    // Once the project as it opened is a version, a sound no version, the patch nor the library names is let go.
    void keeper
        ?.opened(project.firstSummary)
        .then(() => desk.collect(keeper.list().map((v) => v.patch + (v.song ?? ''))))
        .catch(() => undefined);
    // For a browser test: the page's audio and the engine's node, to listen to what it plays.
    if (navigator.webdriver) (window as unknown as { __ojWebCore?: unknown }).__ojWebCore = { context, node };
    return {
        socket: portSocketFactory((port) => node.port.postMessage({ type: 'connect', port }, [port]), ended),
        word,
        problems,
        project,
        drained: () => writer?.drained() ?? Promise.resolve(),
        running: () => context.state === 'running',
        close() {
            window.removeEventListener('pagehide', spill);
            keeper?.stop();
            for (const name of events) window.removeEventListener(name, start, { capture: true });
            endEngine('the engine in this page was closed');
            setRenderSource(null);
            decoder.close();
            node.disconnect();
            void context.close();
        },
    };
}

/** What the engine says on its port. */
interface Said {
    type: string;
    ask?: number;
    problems?: string[];
    reasons?: string[];
    stamped?: Stamped;
    patch?: string;
    layout?: string;
    song?: string;
    why?: string | null;
    line?: string;
    context?: BlobContext;
    hashes?: string[];
    lacking?: string[];
    sounds?: string[];
    text?: string;
}

/** A keeper of the project's versions, its snapshots asked of the engine, its edits named as the history names them. */
function makeKeeper(
    storage: NonNullable<ProjectChoice['storage']>,
    id: string,
    kept: string,
    writer: ProjectWriter,
    ask: (message: Record<string, unknown>) => Promise<Said>,
    giveFor: (patch: string) => Promise<void>,
): VersionKeeper {
    const keeper = new VersionKeeper(readVersions(kept), {
        async snapshot() {
            const said = await ask({ type: 'snapshot' });
            return { patch: said.patch ?? '', layout: said.layout ?? '', song: said.song ?? '', at: writer.accepted };
        },
        async restore(snapshot: Snapshot) {
            // A version from before songs were kept had none.
            const song = snapshot.song ?? '';
            await giveFor(snapshot.patch + song);
            const said = await ask({ type: 'restore', patch: snapshot.patch, layout: snapshot.layout, song });
            if (said.why) throw new Error(said.why);
        },
        persist: async (text) => {
            try {
                await storage.writeVersions(id, text);
            } catch (error) {
                setSave('unsaved', error instanceof Error ? error.message : String(error));
                throw error;
            }
        },
        changed: (versions) => useWebProject.setState({ versions: rows(versions) }),
        now: () => Date.now(),
        later: (ms, run) => {
            const timer = setTimeout(run, ms);
            return () => clearTimeout(timer);
        },
    });
    // The words for each edit: the ones the Undo button says.
    useHistoryStore.subscribe((state, before) => {
        if (state.cursor > before.cursor) {
            const entry = state.entries[state.cursor - 1];
            if (entry && entry !== before.entries[before.cursor - 1]) keeper.note(describeHistoryEntry(entry, () => undefined).done);
        } else if (state.cursor < before.cursor) {
            const entry = before.entries[before.cursor - 1];
            if (entry) keeper.note(`Undo ${describeHistoryEntry(entry, () => undefined).name}`);
        }
    });
    // A song started from nothing has no words in the history (`webSongStart.ts`).
    useArrangementStore.subscribe((state, before) => {
        if (!before.arrangement && state.arrangement) songStart.began(state.arrangement.name);
    });
    return keeper;
}

const songStart = new SongStart();

/** The versions as the list shows them, newest first. */
function rows(versions: readonly Version[]) {
    return [...versions].reverse().map(({ id, time, summary, more, name, to }) => ({ id, time, summary, more, ...(name ? { name } : {}), ...(to !== undefined ? { to } : {}) }));
}

let warned = false;

/** Say the save state; a project that cannot be saved is said once in the console, with why. */
function setSave(save: 'saved' | 'saving' | 'unsaved' | 'readonly', why?: string): void {
    if (save === 'unsaved' && why && !warned) {
        warned = true;
        console.warn(`[core] this page cannot save its project: ${why}`);
    }
    useWebProject.setState(save === 'unsaved' ? { save, why } : { save, why: undefined });
}

/** A made-up name for a new project: the first `Song <n>` no project has. */
function newName(all: readonly ProjectMeta[]): string {
    const taken = new Set(all.map((p) => p.name));
    let n = all.length + 1;
    while (taken.has(`Song ${n}`)) n++;
    return `Song ${n}`;
}

/** Show the project, and give the File menu and the version list what they can do. */
function showProject(project: ProjectChoice, writer: ProjectWriter | null, keeper: VersionKeeper | null, versions: Version[] | null, examples: string[]): void {
    const { storage } = project;
    let meta = project.meta;
    // Another project is opened by a reload, once this one's edits are written.
    const go = async (id: string) => {
        keeper?.stop();
        await writer?.drained();
        rememberProject(id);
        window.location.reload();
    };
    const readOnly = () => Promise.reject(new Error('this project is open in another tab'));
    useWebProject.setState({
        name: meta?.name ?? null,
        recent: project.recent.map((p) => ({ id: p.id, name: p.name })),
        versions: rows(keeper ? keeper.list() : (versions ?? [])),
        actions: storage
            ? {
                  create: async () => go((await storage.create(newName(await storage.list()))).id),
                  open: go,
                  rename: async (name) => {
                      if (!meta) return;
                      meta = await storage.rename(meta, name);
                      useWebProject.setState({ name: meta.name });
                  },
                  nameVersion: (id, name) => (keeper ? keeper.name(id, name) : readOnly()),
                  back: (id) => (keeper ? keeper.back(id) : readOnly()),
                  createFrom: async (name) => go((await projectFromExample(storage, await loadExample(folder(), name, undefined, corePin()))).id),
                  importOld: async () => {
                      const kinds = useCoreRuntime.getState().binding?.session.kinds;
                      if (!kinds?.size) throw new Error('the engine has not said its kinds yet');
                      await go((await importOldSong(storage, kinds)).id);
                  },
              }
            : null,
        oldSong: !!storage && oldSongWaiting(),
        examples,
    });
    if (project.unsaved) setSave('unsaved', project.unsaved);
    else if (project.readOnly) setSave('readonly');
    else setSave('saved');
}
