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
import type { OpenInput, SocketFactory } from '../CoreSession';
import type { PictureSource } from '../corePictureFeed';
import { insidesText, type Stamped } from './webLog';
import { ProjectSaving, ProjectWriter, chooseProject, forgetThrown, isUntouched, lockProject, projectFromExample, projectInUse, readStart, rememberProject, rememberedProject, spillProject, spilledProject, unspillProject, type ProjectChoice, type SaveState } from './webProjects';
import { useWebProject } from './webProjectStore';
import { loadNextPage, showNextPage } from '../nextPage';
import { opfsStorage, type ProjectMeta } from './webStorage';
import { OLD_SONG_LOCK, bringOldSong, bringOldSongOnce, importOldSong, importReportFor, markImported, oldSongIn, oldSongWaiting, pageLock } from './webImportOld';
import { useImportReport } from '../../components/Dialogs/importReportStore';
import { useCoreRuntime } from '../coreRuntime';
import { useSetList } from '../setList';
import { BlobDesk, givenBlobs, namedBlobs, type BlobAnswer, type BlobContext, type SoundDecoder } from './webBlobs';
import { VersionKeeper, readVersions, type Snapshot, type Version } from '../versions';
import { useHistoryStore } from '../../store/historyStore';
import { useInk } from '../../song/ink';
import { useArrangementStore } from '../../store/arrangementStore';
import { SongStart } from './webSongStart';
import { songBeingRead } from '../coreSong';
import { songEditsSent } from '../coreSongQueue';
import { setPageSound } from '../audition';
import { waveOf } from '../coreSongs';
import { setSongLook } from '../songLook';
import { insidesOf, setRenderSource } from './webRender';
import { ShippedSounds } from './shippedSounds';
import { soundIs, useSoundsComing } from './soundsComing';
import { untilHere } from './soundFiles';
import { engineKinds, soundDecoder } from './webDecode';
import { WebMachines } from './webMachines';
import { MadeSounds } from './webMade';
import { WebPictures } from './webPictures';
import { WebInputs } from './webInputs';
import { soundDelay, watchDelay } from './webDelay';
import { INPUT, WAVE } from './webDoor';
import { SongReader } from './webWaves';
import { unquoteDevice } from '../coreLive';
import type { WebKind } from './webEngine';
import type { Kind } from '../protocol';
import { useDevices } from '../../midi/deviceStore';
import { describeHistoryEntry } from '../../a11y/historyPhrase';

/** The patch a page's first project starts with, and that project's name. */
export const FIRST_EXAMPLE = 'start';
const FIRST_NAME = 'Untitled';

/** Where this browser keeps which add-ons are on. */
const ADDONS = 'openjammer.addons';

function chosenAddons(): string {
    try {
        return localStorage.getItem(ADDONS) ?? '';
    } catch {
        return '';
    }
}

/** The engine running in this page. */
export interface WebCore {
    /** For `CoreSession`: each socket is a new channel to the engine. */
    socket: SocketFactory;
    /** The word its door wants, made up here. */
    word: string;
    /** The pictures its patch makes, as they come. */
    pictures: PictureSource;
    /** Opens its sound input, once the person let the browser. */
    openInput: OpenInput;
    /** What could not be loaded but did not stop the engine (a kind's module, say). */
    problems: string[];
    /** The project it plays. */
    project: ProjectChoice;
    /** Resolves once every edit taken so far is written. */
    drained(): Promise<void>;
    /** Whether the page's audio runs (a browser waits for a touch on the page). */
    running(): boolean;
    /** Whether the person may have heard it or changed it: its audio ran, or an edit was taken. */
    acted(): boolean;
    close(): void;
}

/**
 * For a browser test only: wait until every song edit queued so far is
 * answered, then until every edit the engine kept by then is on disk. The
 * engine says what it keeps on its own port before it answers the edit, so
 * one question on that port, answered after, comes after all of it. Says
 * the engine's refusals among the song edits, and whether all of it is
 * written (`null` for a page that keeps no files).
 */
async function savedForTest(ask: (message: Record<string, unknown>) => Promise<{ why?: string | null }>, writer: ProjectWriter | null): Promise<{ refused: string[]; written: boolean | null; why?: string }> {
    const refused = await songEditsSent();
    const said = await ask({ type: 'snapshot', render: true });
    if (said.why) return { refused, written: false, why: said.why };
    return { refused, written: writer ? await writer.flush() : null };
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

/**
 * What runs before the project is chosen, while the page still shows the
 * engine starting: given a way to ask the engine's kinds, it may make a
 * project and remember it, and that one opens (`webCoreMode.ts`).
 */
export type BeforeOpen = (kinds: () => Promise<Map<string, Kind>>) => Promise<unknown>;

export async function startWebCore(example = FIRST_EXAMPLE, before?: BeforeOpen): Promise<WebCore> {
    showNextPage();
    const bundle: WebBundle = await loadBundle(folder(), example, undefined, corePin());
    // Copies for the engines in workers, which render (`webRender.ts`) and make pictures: the first ones go to the audio thread.
    const engineBytes = bundle.engine.slice(0);
    const kindsKept = bundle.kinds.map((kind) => (kind.module ? { ...kind, module: kind.module.slice(0) } : kind));
    // Before any sound or project: nothing plays yet, so nothing is cut. The kinds are asked of the kept copy, which stays whole.
    await before?.(() => engineKinds(engineBytes, kindsKept));
    /** The sounds of the song being decoded. */
    const decoding = new Set<string>();
    // A sound that waits for what reads it is said as a problem, and plays once that came.
    const reader = untilHere(bundle.files, (why) => {
        console.warn(`[core] what reads sound files could not be fetched, and is tried again: ${why}`);
        for (const hash of decoding) node.port.postMessage({ type: 'decoded', hash, why: 'what reads it could not be fetched yet, and is tried again', absent: true });
    });
    const decoder = soundDecoder(reader.files);
    const context = new AudioContext({ latencyHint: 'interactive' });
    await context.audioWorklet.addModule(processorUrl);
    const node = new AudioWorkletNode(context, 'oj-web', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCountMode: 'max', channelInterpretation: 'discrete' });
    node.connect(context.destination);
    const inputs = new WebInputs(
        {
            devices: navigator.mediaDevices,
            play(stream) {
                const source = context.createMediaStreamSource(stream);
                source.connect(node);
                return () => source.disconnect();
            },
        },
        (now, devices) => node.port.postMessage({ type: 'input', now, devices }),
    );

    // What `openInput` opened, which the `audio input` after it only has to take.
    let opened: string | null = null;
    const openInput: OpenInput = async (name) => {
        opened = null;
        const stands = await inputs.choose(name);
        if (stands) opened = name;
        return stands;
    };

    let endEngine: (why: string) => void = () => {};
    const ended = new Promise<string>((resolve) => (endEngine = resolve));
    // The delay the engine was told last.
    let told = 0;
    const latencyMs = () => (told = soundDelay(context));
    const word = makeWord();
    let acted = false;

    const project = await chooseProject({
        storage: opfsStorage,
        example: { name: FIRST_NAME, patch: bundle.patch },
        remembered: rememberedProject,
        remember: rememberProject,
        lock: lockProject,
        spilled: spilledProject,
        unspill: unspillProject,
    });
    // The sounds of the instruments that ship: fetched once the patch has one, and no project's own.
    // Each is on its way from the start, so a card says so from its first moment, before the engine asks for it.
    useSoundsComing.setState({ coming: Object.fromEntries(bundle.sounds.map((hash) => [hash, 'loading'])), ofKind: soundsOfKinds(kindsKept) });
    const shipped = new ShippedSounds(folder(), bundle.sounds, soundIs);
    const { writer, desk, saving } = projectSavers(project, setSave, decoder.decode, shipped);
    await desk.open().catch((error: unknown) => console.warn('[core] the project’s sounds could not be read:', error));
    // A copy goes: the desk may hold these bytes in memory.
    const held = async (hash: string) => (await desk.bytes(hash))?.slice() ?? (await shipped.kept(hash));
    const hand = (hash: string, bytes: Uint8Array) => {
        node.port.postMessage({ type: 'give', hash, bytes }, [bytes.buffer]);
        soundIs(hash, null);
    };
    /** Being read: the engine may say again that it lacks them, and gets them once. */
    const giving = new Set<string>();
    const give = async (hashes: Iterable<string>) => {
        for (const hash of hashes) {
            if (giving.has(hash)) continue;
            giving.add(hash);
            // One the engine let go of is on its way again.
            if (shipped.has(hash) && !useSoundsComing.getState().coming[hash]) soundIs(hash, 'loading');
            const bytes = await held(hash).finally(() => giving.delete(hash));
            if (bytes) hand(hash, bytes);
            // Not waited for: the app opens and plays the rest, and this one is heard once it is here.
            else shipped.bring(hash, (came) => hand(hash, came));
        }
    };
    // What the patch records is put together and kept here, off the audio thread.
    const made = new MadeSounds(async ({ bytes, ...sound }) => {
        node.port.postMessage({ type: 'kept', ...sound, hash: await desk.make(bytes) });
    });
    // What it plays on synthesizers and drum machines goes out through the browser's MIDI.
    const machines = new WebMachines(context);
    const tellMachines = () => {
        const names = useDevices.getState().outputs;
        machines.plugged(names);
        node.port.postMessage({ type: 'machines', names });
    };
    const letGo = () => machines.letGo();
    window.addEventListener('pagehide', letGo);
    // The patch's pictures are made in a worker of their own, once it has any.
    const pictures = new WebPictures(engineBytes, kindsKept, (hash) => desk.bytes(hash));
    pictures.named = (names) => node.port.postMessage({ type: 'videos', names });
    // The sounds the song plays go to the engine decoded, off the audio thread.
    const decodeFor = async (hashes: Iterable<string>) => {
        for (const hash of hashes) {
            if (decoding.has(hash)) continue;
            decoding.add(hash);
            try {
                const bytes = await desk.bytes(hash);
                const decoded = bytes ? await decoder.decode(hash, bytes) : null;
                if (!decoded) node.port.postMessage({ type: 'decoded', hash, lost: true });
                else if ('why' in decoded) node.port.postMessage({ type: 'decoded', hash, why: decoded.why });
                else node.port.postMessage({ type: 'decoded', hash, sound: decoded.sound }, [decoded.sound.samples.buffer]);
            } finally {
                decoding.delete(hash);
            }
        }
    };

    // The songs its players play are read off the audio thread too, and go to the engine a part at a time.
    const songs = new SongReader(
        reader.files,
        (hash) => desk.bytes(hash),
        (hash, news) => node.port.postMessage({ type: 'song', hash, news }, 'part' in news ? [news.part.buffer] : []),
        (line) => node.port.postMessage({ type: 'waved', line }),
    );

    setSongLook((bytes) => songs.look(bytes).then((lines) => (lines ? waveOf(lines) : null)));

    // Snapshots and steps back are asked of the engine and answered on its port.
    let asked = 0;
    const answers = new Map<number, (said: Said) => void>();
    /** Whether the engine booted: a `failed` after that is a stop. */
    let up = false;
    /** Why the engine stopped, once it did: whoever asks then is answered at once. */
    let stopped: string | null = null;
    const ask = (message: Record<string, unknown>) =>
        new Promise<Said>((resolve) => {
            if (stopped !== null) {
                resolve({ type: 'failed', why: stopped });
                return;
            }
            const id = ++asked;
            answers.set(id, resolve);
            node.port.postMessage({ ...message, ask: id });
        });
    /** The engine is gone (it did not start, or it stopped): every client hears its channel close, and no question waits. */
    const stop = (why: string) => {
        if (stopped !== null) return;
        stopped = why;
        letGo();
        for (const [id, resolve] of answers) resolve({ type: 'failed', ask: id, why });
        answers.clear();
        endEngine(why);
    };
    // A processor that threw out of `process()` is not run again: the same as a stop.
    node.onprocessorerror = () => {
        console.error('[core] the engine in this page stopped');
        stop('the engine in this page stopped');
    };
    // Going back gives the engine the sounds the version names first, so it never lacks them.
    const keeper = writer && project.storage && project.meta ? makeKeeper(project.storage, project.meta.id, project.versions, writer, saving, ask, (named) => give(givenBlobs(named))) : null;
    const shownVersions = keeper ? null : readVersions(project.versions);
    // The first is what a new project is, so it is not offered beside it.
    showProject(project, writer, keeper, shownVersions, bundle.examples.filter((name) => name !== FIRST_EXAMPLE));
    // A project an import just made says what of the old song did not come.
    const report = project.meta ? importReportFor(project.meta.id) : null;
    if (report) useImportReport.getState().show(report);
    // A page that goes cannot wait for a write: what is not on disk yet is kept for the next tab.
    const spill = () => {
        if (writer && project.meta) spillProject(project.meta.id, writer.unwritten());
    };
    window.addEventListener('pagehide', spill);
    // A `storage` event comes only from another tab; one with no key is all of it cleared.
    const addonsElsewhere = (event: StorageEvent) => {
        if (event.key === ADDONS || event.key === null) node.port.postMessage({ type: 'addons', chosen: chosenAddons() });
    };
    window.addEventListener('storage', addonsElsewhere);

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
                const quoted = INPUT.exec(said.line)?.[1];
                const input = quoted === undefined ? undefined : unquoteDevice(quoted);
                const answer = input !== undefined ? (input === opened ? Promise.resolve(true) : inputs.choose(input)).then(() => ({ text: 'ok' })) : said.line.startsWith('pixels ') ? pictures.answer(said.line) : WAVE.test(said.line) ? songs.answer(said.line) : desk.answer(said.line, said.context);
                answer.then(
                    (answer) => answered(answer ?? { text: 'why not a request about blobs\nrefused' }),
                    (error: unknown) => answered({ text: `why ${error instanceof Error ? error.message : String(error)}\nrefused` }),
                );
            } else if (said.ask !== undefined) {
                answers.get(said.ask)?.(said);
                answers.delete(said.ask);
            } else if (said.type === 'keep' && said.stamped) {
                acted = true;
                writer?.keep(said.stamped);
                keeper?.edited(said.stamped.song?.length ? songStart.take() : undefined);
            } else if (said.type === 'snapshot' && said.patch !== undefined && said.layout !== undefined) {
                // The project just before a destructive edit.
                void keeper?.before({ patch: said.patch, layout: said.layout, song: said.song ?? '', own: said.own ?? '', at: writer?.accepted ?? 0 }).catch(() => undefined);
            } else if (said.type === 'made' && said.piece) {
                made.take(said.piece);
            } else if (said.type === 'sent' && said.said && said.at !== undefined) {
                machines.play(said.at, said.said);
            } else if (said.type === 'lacking' && said.hashes) {
                void give(said.hashes);
            } else if (said.type === 'pictures') {
                pictures.start(
                    (port) => node.port.postMessage({ type: 'pictures', port }, [port]),
                    (why) => node.port.postMessage({ type: 'pictures', why }),
                );
            } else if (said.type === 'sounds' && said.hashes) {
                void decodeFor(said.hashes);
            } else if (said.type === 'songs' && said.hashes) {
                songs.play(said.hashes);
            } else if (said.type === 'addons' && said.chosen !== undefined) {
                try {
                    localStorage.setItem(ADDONS, said.chosen);
                } catch (error) {
                    console.warn('[core] this browser cannot keep which add-ons are on:', error);
                }
            } else if (said.type === 'problem' && said.text) {
                console.warn(`[core] ${said.text}`);
            } else if (said.type === 'booted') {
                up = true;
                // A new project's first lines: what it started with.
                if (said.stamped) writer?.keep(said.stamped);
                // Its sounds go to the engine before anyone connects, so no one sees them missing.
                void give(said.lacking ?? []).finally(() => resolve(said.problems ?? []));
                void decodeFor(said.sounds ?? []);
                songs.play(said.songs ?? []);
            } else if (said.type === 'failed') {
                const why = (said.reasons ?? []).join('; ') || 'the engine did not start';
                // Before it booted, `main.tsx` says why it did not start; after, it stopped, and is said here.
                if (up && stopped === null) console.error(`[core] ${why}`);
                stop(why);
                reject(new Error(why));
            }
        };
    });
    const modules = bundle.kinds.flatMap((kind) => (kind.module ? [kind.module] : []));
    node.port.postMessage(
        { type: 'boot', engine: bundle.engine, addons: bundle.addons, chosen: chosenAddons(), shipped: bundle.sounds, kinds: bundle.kinds, start: project.start, peer: `page-${makeWord().slice(0, 12)}`, readOnly: project.readOnly, word, latencyMs: latencyMs() },
        [bundle.engine, ...modules],
    );

    const tell = () => {
        const running = context.state === 'running';
        if (running) acted = true;
        // Nothing would let go of its keys while the page is silent.
        else letGo();
        node.port.postMessage({ type: 'sound', running, latencyMs: latencyMs() });
        // The page's own sound: an update must not reload a page that plays (`PwaUpdatePrompt`).
        useWebProject.setState({ sounding: running });
    };
    context.onstatechange = tell;
    // A browser starts a page's audio only after a person touched the page.
    const unlisten = startOnTouch(context, tell);
    tell();
    const unwatch = watchDelay(context, () => told, tell);

    const problems = await booted;
    tellMachines();
    const unplugged = useDevices.subscribe((now, before) => { if (now.outputs !== before.outputs) tellMachines(); });
    // What reads sound files comes now that the page plays, before anyone adds one: a set may lose its network.
    void reader.files();
    // A render is made of what the page plays, in a worker of its own.
    setRenderSource({
        engine: engineBytes,
        files: bundle.files,
        kinds: kindsKept,
        snapshot: async () => {
            // A render's snapshot is kept by no version: Back still waits for one that holds a take.
            const said = await ask({ type: 'snapshot', render: true });
            // As for a version: an engine that stopped gives no snapshot, and nothing is rendered of nothing.
            if (said.patch === undefined) throw new Error(said.why ?? 'the engine gave no snapshot');
            return { patch: said.patch, song: said.song ?? '', own: said.own ?? '' };
        },
        bytes: async (hash) => (await desk.bytes(hash)) ?? shipped.bytes(hash),
    });
    setPageSound({ context, bytes: async (hash) => (await desk.bytes(hash)) ?? shipped.kept(hash) });
    // Once the project as it opened is a version, a sound no version, the patch nor the library names is let go.
    void keeper
        ?.opened(project.firstSummary)
        .then(() => desk.collect(keeper.list().map((v) => v.patch + insidesText(v.own ?? '') + (v.song ?? ''))))
        .catch(() => undefined);
    // For a browser test: the page's audio and the engine's node, to listen to what it plays,
    // `saved`, to know that what the page shows is the engine's and on disk, and `from`, to open an example, one that nobody is offered too.
    if (navigator.webdriver) (window as unknown as { __ojWebCore?: unknown }).__ojWebCore = { context, node, saved: () => savedForTest(ask, writer), from: (name: string) => useWebProject.getState().actions?.createFrom(name) };
    return {
        socket: portSocketFactory((port) => node.port.postMessage({ type: 'connect', port }, [port]), ended),
        word,
        pictures,
        openInput,
        problems,
        project,
        drained: () => writer?.drained() ?? Promise.resolve(),
        running: () => context.state === 'running',
        acted: () => acted,
        close() {
            window.removeEventListener('pagehide', spill);
            window.removeEventListener('pagehide', letGo);
            unplugged();
            letGo();
            window.removeEventListener('storage', addonsElsewhere);
            keeper?.stop();
            unlisten();
            unwatch();
            endEngine('the engine in this page was closed');
            setRenderSource(null);
            setSongLook(null);
            setPageSound(null);
            reader.close();
            decoder.close();
            songs.close();
            shipped.close();
            pictures.close();
            inputs.end();
            node.disconnect();
            void context.close();
        },
    };
}

/** The sounds each kind made of a patch plays, those of the kinds inside it too. */
function soundsOfKinds(kinds: readonly WebKind[]): Record<string, readonly string[]> {
    const played = kinds.map(({ id, inside = '' }) => [id, [...namedBlobs([inside, ...insidesOf(inside, kinds)].join('\n')).keys()]] as const);
    return Object.fromEntries(played.filter(([, hashes]) => hashes.length));
}

/**
 * What writes the project: its log, edit by edit, and its sounds (kept in its
 * folder, given to the engine as its patch names them, a song's sounds
 * decoded by `decode` off the audio thread), with one save state
 * from both and the versions. A sound or a version that failed keeps the
 * project `Not saved` until it is written: each log write that goes tries the
 * sounds again. Nothing writes in a read-only tab. Exported for its tests.
 */
export function projectSavers(project: ProjectChoice, said: (state: SaveState, why?: string) => void, decode: SoundDecoder | null = null, shipped: ShippedSounds | null = null): { writer: ProjectWriter | null; desk: BlobDesk; saving: ProjectSaving } {
    const saving = new ProjectSaving(said);
    const { storage, meta } = project;
    const writes = !!storage && !!meta && !project.readOnly;
    const desk = new BlobDesk(storage, meta?.id ?? null, writes, (why) => saving.set('blobs', 'unsaved', why), () => saving.set('blobs', 'saved'), decode, shipped);
    const writer =
        storage && meta && writes
            ? new ProjectWriter(
                  storage,
                  meta.id,
                  (state, why) => {
                      if (state === 'readonly') return;
                      saving.set('log', state, why);
                      if (state === 'saved') void desk.retry();
                  },
                  project.logBytes,
              )
            : null;
    return { writer, desk, saving };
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
    own?: string;
    why?: string | null;
    line?: string;
    context?: BlobContext;
    hashes?: string[];
    piece?: Uint8Array;
    at?: number;
    said?: Uint8Array;
    lacking?: string[];
    sounds?: string[];
    songs?: string[];
    text?: string;
    chosen?: string;
}

/** A keeper of the project's versions, its snapshots asked of the engine, its edits named as the history names them. */
function makeKeeper(
    storage: NonNullable<ProjectChoice['storage']>,
    id: string,
    kept: string,
    writer: ProjectWriter,
    saving: ProjectSaving,
    ask: (message: Record<string, unknown>) => Promise<Said>,
    giveFor: (patch: string) => Promise<void>,
): VersionKeeper {
    const keeper = new VersionKeeper(readVersions(kept), {
        async snapshot() {
            const said = await ask({ type: 'snapshot' });
            // No snapshot from an engine that stopped: no version is taken of nothing.
            if (said.patch === undefined || said.layout === undefined) throw new Error(said.why ?? 'the engine gave no snapshot');
            return { patch: said.patch, layout: said.layout, song: said.song ?? '', own: said.own ?? '', at: writer.accepted };
        },
        async restore(snapshot: Snapshot) {
            // A version from before songs were kept had none.
            const song = snapshot.song ?? '';
            // One from before groups has none, and leaves those there are.
            const own = snapshot.own ?? '';
            await giveFor(snapshot.patch + insidesText(own) + song);
            const said = await ask({ type: 'restore', patch: snapshot.patch, layout: snapshot.layout, song, own });
            if (said.why) throw new Error(said.why);
        },
        persist: async (text) => {
            try {
                await storage.writeVersions(id, text);
                saving.set('versions', 'saved');
            } catch (error) {
                saving.set('versions', 'unsaved', error instanceof Error ? error.message : String(error));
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
    // A song started from nothing has no words in the history (`webSongStart.ts`);
    // the engine's song read on open is no song started.
    useArrangementStore.subscribe((state, before) => {
        if (!before.arrangement && state.arrangement && !songBeingRead()) songStart.began(state.arrangement.name);
    });
    return keeper;
}

const songStart = new SongStart();

/** The versions as the list shows them, newest first. */
function rows(versions: readonly Version[]) {
    return [...versions].reverse().map(({ id, time, summary, more, name, to }) => ({ id, time, summary, more, ...(name ? { name } : {}), ...(to !== undefined ? { to } : {}) }));
}

/**
 * The events a person's touch is made of, each a chance to start the page's
 * audio. A browser lets a page start its sound only once the page has user
 * activation (HTML, "activation-triggering input event"): `keydown`, and
 * `pointerdown` of a mouse, give it; a finger or a pen gives it only on
 * `pointerup` and `touchend`, so a tap's `pointerdown` comes too early and
 * the sound would never start on a touch screen. `click` follows every one.
 */
export const TOUCH_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const;

/**
 * Resume `context` on each of a person's touches while it is suspended, and
 * say so through `said` once the browser answers. The resume is asked in the
 * event itself, as a browser requires. Returns what stops listening.
 */
export function startOnTouch(context: Pick<BaseAudioContext, 'state'> & { resume(): Promise<void> }, said: () => void, target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window): () => void {
    const start = () => {
        if (context.state === 'suspended') void context.resume().then(said, said);
    };
    for (const name of TOUCH_EVENTS) target.addEventListener(name, start, { capture: true });
    start();
    return () => {
        for (const name of TOUCH_EVENTS) target.removeEventListener(name, start, { capture: true });
    };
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

/** Show the project, and give the songs' sheets and the version list what they can do. Exported for its tests. */
export function showProject(project: ProjectChoice, writer: ProjectWriter | null, keeper: VersionKeeper | null, versions: Version[] | null, examples: string[]): void {
    const { storage } = project;
    let meta = project.meta;
    // Another project is opened by a reload, once this one's edits are written, or kept for the next tab
    // as when the page goes; when neither can be, this page stays, its edits waiting for the next write.
    // `commit` is asked once they are, right before the reload: false keeps this page as it is.
    const go = async (id: string, commit?: () => boolean) => {
        // Its sheet shows the newest version: how it is left.
        const asLeft = keeper ? await keeper.take().then(() => true, () => false) : false;
        if (writer && project.meta && !(await writer.flush()) && !spillProject(project.meta.id, writer.unwritten())) {
            throw new Error('the last edits could not be written, so this project stays open');
        }
        if (commit && !commit()) return;
        // One that was only looked at leaves nothing behind. What was played in it and not kept yet counts, and a place in the set.
        const wanted = useInk.getState().phrases.length > 0 || useSetList.getState().songs.some((song) => song.id === meta?.id);
        if (storage && meta && keeper && asLeft && !wanted && (await isUntouched(storage, meta, keeper.list()).catch(() => false))) await storage.throwAway(meta.id).catch(() => undefined);
        keeper?.stop();
        rememberProject(id);
        loadNextPage();
    };
    const readOnly = () => Promise.reject(new Error('this project is open in another tab'));
    const listed = (projects: readonly ProjectMeta[]) => projects.filter((p) => p.id !== meta?.id).map(({ id, name }) => ({ id, name }));
    const throwAway = async (id: string, away: boolean) => {
        if (away && (await projectInUse(id))) return readOnly();
        await storage!.throwAway(id, away);
        useWebProject.setState({ recent: listed(await storage!.list()), thrown: listed(await storage!.thrown()) });
    };
    useWebProject.setState({
        id: meta?.id ?? null,
        name: meta?.name ?? null,
        recent: listed(project.recent),
        versions: rows(keeper ? keeper.list() : (versions ?? [])),
        actions: storage
            ? {
                  create: async () => go((await projectFromExample(storage, await loadExample(folder(), FIRST_EXAMPLE, undefined, corePin()), newName(await storage.list()))).id),
                  // One that was thrown away and is opened after all, from the set, is one of the songs again.
                  open: async (id, commit) => {
                      if ((await storage.thrown()).some((one) => one.id === id)) await storage.throwAway(id, false);
                      else if (!(await storage.list()).some((one) => one.id === id)) throw new Error('it is no longer kept here');
                      return go(id, commit);
                  },
                  // A tab without the project's lock writes nothing, its name included: its meta may be stale.
                  rename: async (name) => {
                      if (project.readOnly) return readOnly();
                      if (!meta) return;
                      meta = await storage.rename(meta, name);
                      useWebProject.setState({ name: meta.name });
                  },
                  throwAway: (id) => throwAway(id, true),
                  bringBack: (id) => throwAway(id, false),
                  nameVersion: (id, name) => (keeper ? keeper.name(id, name) : readOnly()),
                  back: (id) => (keeper ? keeper.back(id) : readOnly()),
                  createFrom: async (name) => go((await projectFromExample(storage, await loadExample(folder(), name, undefined, corePin()))).id),
                  // Its newest version: one is taken soon after an edit, and when it is opened.
                  look: async (id) => {
                      const newest = readVersions(await storage.readVersions(id)).at(-1);
                      return newest ?? readStart(await storage.readNote(id, 'start.json'));
                  },
                  lookAtExample: (name) => loadExample(folder(), name, undefined, corePin()),
                  importOld: async () => {
                      // One lock for every import in every tab; the projects are asked once it is held, so the
                      // project made already (by another tab, or while the person played) opens, and no second is made.
                      const ask = () =>
                          bringOldSong(storage, async () => {
                              const kinds = useCoreRuntime.getState().binding?.session.kinds;
                              if (!kinds?.size) throw new Error('the engine has not said its kinds yet');
                              return importOldSong(storage, kinds);
                          });
                      // The one that came by itself may be under way: this opens it. When it stood back (another
                      // tab held the lock, local storage full), this asks again in its own right.
                      const made = (await bringOldSongOnce(ask)) ?? (await bringOldSongOnce(ask));
                      // Brought in and opened elsewhere since this page opened: nothing more to bring.
                      if (!made) return void useWebProject.setState({ oldSong: false });
                      // Done only once the page can go: when the edits cannot be written, the chip opens it again.
                      await go(made.id, () => {
                          markImported();
                          return true;
                      });
                  },
              }
            : null,
        oldSong: !!storage && oldSongWaiting(),
        examples,
    });
    if (storage) {
        void forgetThrown(storage)
            .then(async () => useWebProject.setState({ thrown: listed(await storage.thrown()) }))
            .catch((error: unknown) => console.warn('[core] what was thrown away could not be read:', error));
    }
    // Local storage is the quick half: the projects say whether one was made of the old song already, and whether it is this one.
    // Asked under the imports' lock, so a project an import (here or in another tab) is making is read once it is kept as unopened.
    if (storage && oldSongWaiting()) {
        void pageLock(
            OLD_SONG_LOCK,
            async () => {
                const state = await oldSongIn(storage);
                if (!state || state.kept?.id === meta?.id) useWebProject.setState({ oldSong: false });
            },
            true,
        ).catch(() => undefined);
    }
    if (project.unsaved) setSave('unsaved', project.unsaved);
    else if (project.readOnly) setSave('readonly');
    else setSave('saved');
}
