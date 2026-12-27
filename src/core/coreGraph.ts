/**
 * The graph store on the new core: `graphStore` as a projection of patch plus
 * layout, its user-intent actions sent as core ops through a {@link CoreSession}.
 *
 * While attached:
 * - the store's `nodes`, `connections` and `rootNodeIds` change only from what
 *   the engine said (`op`, `layout`, a fresh snapshot), projected by
 *   `projection.ts`. The one exception is what is under the hand: a node being
 *   dragged and a knob being turned show at once, and that overlay is dropped as
 *   soon as the engine has answered;
 * - add node, connect, move, set a value, delete, swap a face's type become op
 *   lines, asked for in order, one edit at a time;
 * - undo and redo stay where they were, in `historyStore`, as a `core` domain
 *   whose verbs are op lines: the inverse of an edit is exactly the `undo` lines
 *   the engine answered. A gesture (drag, turn) is one entry, one `Ctrl+Z`;
 * - the old store's own actions are put back when it detaches.
 *
 * - a group (a kind made of a patch in the kinds folder beside the patch) is
 *   a container card, gone into as the old app went into one: what is inside
 *   is in the store under the node's id (`coreGroups.ts`), and edits there are
 *   asked for as `inside <kind> <op>`.
 */

import { toast } from 'sonner';
import { registerDynamicPlugin } from '../engine/dynamicRegistry';
import { registerAll, type ActionCtx } from '../store/commandRegistry';
import { planEdit, type PlannedEdit } from '../ai/ask/patchText';
import type { GraphNode, NodeType, Position } from '../engine/types';
import { canQuickSetRef, reprojectNodeValues } from './quickValue';
import { useLibraryStore } from '../store/libraryStore';
import { useGraphStore } from '../store/graphStore';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useAudioStore } from '../store/audioStore';
import { useArrangementStore } from '../store/arrangementStore';
import { registerHistoryDriver, sameDeed, useHistoryStore, type EditVerb, type HistoryEntry } from '../store/historyStore';
import { useUIFeedbackStore } from '../store/uiFeedbackStore';
import { dialTurned } from '../song/turns';
import { cardsAt, placeInSight, placesOnCanvas } from '../utils/canvasInSight';
import { BELOW, freePlace } from '../utils/spawnPlacement';
import { roomOnCable } from '../utils/roomOnCable';
import { stepBackFor, stepBackForCards } from '../utils/stepBack';
import { logger } from '../utils/log';
import type { PictureSource } from './corePictureFeed';
import { CoreSession, type CoreAnswer, type CoreEditResult, type CoreStatus, type OpenInput, type SocketFactory } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import { attachCoreInk } from './coreInk';
import { attachPageInput, inputFor, openInput } from './coreInput';
import { guitarLines, hearLines, hearYourself, takesInTheRoom } from './hearYourself';
import { useCoreLive } from './coreLiveStore';
import { attachSoundInk } from './coreSoundInk';
import { attachTakeNames } from './coreLibrary';
import { attachKeep } from './keepHeard';
import { attachCoreLive } from './coreLiveStore';
import { addAddon, attachAddons, isAddonOn, useAddons } from './addons';
import { addonActions } from './addonActions';
import { tauriBridge } from './desktopBridge';
import { fetchPlugin, knownFor, morePluginActions, offeredPlugins, useMorePlugins } from './morePlugins';
import { readOurs, takeOut, takeOutActions, useOursPlugins } from './oursPlugins';
import { bringOwn, ownPluginActions, ownPlugins, pluginFiles, type PluginFile } from './ownPlugins';
import { attachCorePlugins, useCorePlugins } from './corePlugins';
import { attachPluginSounds } from './pluginSounds';
import { attachPluginEdits } from './pluginEdits';
import { attachLooperTakes } from './looperTakes';
import { attachCoreWritten } from './coreWritten';
import { attachCoreTransport } from './coreTransport';
import { attachSetList } from './setList';
import { attachCoreClock } from './coreClock';
import { attachCoreLink } from './coreLink';
import { followedNames } from './coreSongNotes';
import { songEditsSent, songEditsWait } from './coreSongQueue';
import { movesUnderSong, stepUnderSong, withoutSong } from './underSong';
import { nameCard } from '../components/Nodes/naming';
import { frontLines, groupInsideLines } from './groupMake';
import { attachCoreSong, takeOutTracks, TRACK_KIND } from './coreSong';
import { doubleTracks } from './trackLike';
import { installCoreKeys, setKeysDrums, setKeysModes, setKeysRows, useCoreKeys } from './coreKeys';
import { drumsUnder } from './keysOnDrums';
import { KEYS_KIND, keptMode, keysModes, newKeysMode, rowsOf, rowsWith } from './keysModes';
import { CoreValueHub } from './coreValues';
import { attachDeviceLights } from './deviceLights';
import { attachTooLoud } from './microphones';
import { attachDevices, controlsOf, settleKnobs } from './coreDevices';
import { controlWire, mapsBack } from './deviceEdits';
import { useDevices } from '../midi/deviceStore';
import { inDesktopCore, inWebCore, type CoreTarget } from './coreSwitch';
import { attachCorePresence, pageLink } from './corePresence';
import { attachCoreRemote } from './coreRemote';
import { goesOnAWire, kindActions } from './kindActions';
import { attachAutoGain } from './autoGain';
import { attachSongsAlong } from './songsAlong';
import { attachPlays } from '../artists/countPlays';
import { attachSteps } from '../steps/keeper';
import { graphToday, keepToday, lookAt, useLook } from '../steps/look';
import { attachDecks } from './decksRun';
import { attachKeyboardInHand, handedOn, isInstrument } from './keyboardInHand';
import { asHeld, morphAt, MORPH_KIND, morphLines, morphWire } from './morph';
import { listenWith, useListening } from './morphStore';
import { faderLines } from './faderLast';
import { keptInGroups } from './trackGroups';
import { songId } from './coreSongNotes';
import { addTrack } from '../song/beginSong';
import { chosenClipIds, chosenLane } from '../song/chosen';
import { effectOnClips, namesTaken, sameClipsAs, type OnClips } from './clipEffects';
import { closedLines, effectOf, isSource } from './passes';
import { sharedLines, type Part } from './sharedKeys';
import { copyBehind, firstSets, heardToo, playsAtOnce, playsOnCanvas } from './playsAtOnce';
import { inSongKey } from './inSongKey';
import { corePortName } from './nodeKeys';
import {
    addNodeLines,
    againLines,
    becomeLines,
    connectLines,
    CORE_PLUGIN_PREFIX,
    dataLines,
    deleteLines,
    emptyOverlay,
    freeId,
    freeName,
    genericDefinition,
    hasPlace,
    keepUnchanged,
    kindTitle,
    moveLines,
    nodeSize,
    numberOf,
    placeOf,
    positionOf,
    restingSize,
    swapLines,
    takeCopy,
    typeSwapLines,
    type CoreClip,
    type CoreModel,
    type CoreOverlay,
    type GraphSlice,
    type Refusal,
} from './projection';
import { recordedOf, written, type Choice } from './recorded';
import type { Ready } from './kindWords';
import { trackParamsChanged } from '../song/automation';
import { afterStrip, throughTrack } from './backstage';
import { cardsOn, holdOf, leftToDo, patchAfter, swingsOn, tidyLines, withJoints } from './joins';
import { aimOf, isOpLine, linesAhead, parseOp, quoteText, songOpGroups, splitRef } from './protocol';
import { changedSince, describeThing, expects, keepOnly, noteAfter, noteHolds, notePassed, noteTaken, settle, touchedBy, unreadSince, unsettled, type GuardModel, type Held } from './coreUndoGuard';
import {
    dropLeadLines,
    freeGroupKind,
    isGroupKind,
    leadConnectionId,
    leadInLines,
    leadOutLines,
    frontOf,
    PANEL_IN,
    PANEL_OUT,
    parseLeadConnection,
    patchKindsIn,
    projectAll,
    renamePortLines,
    scopedLines,
    scopeOf,
    splitStoreId,
    type GroupView,
    type Scope,
} from './coreGroups';

const log = logger('core');

/** How often a long edit's ops are drawn while it is under way (see `echo` in {@link attachCoreGraph}). */
const ECHOES_DRAWN_EVERY_MS = 250;

/** The store actions this binding replaces while attached. */
const REPLACED = [
    'addNode', 'moveNodes', 'updateNodeData', 'renamePort', 'updateNodeType', 'addConnection',
    'reconnectConnection', 'removeConnection', 'deleteSelected', 'copySelected',
    'pasteClipboard', 'duplicateSelected', 'beginGesture', 'endGesture',
] as const;

/** An overlay entry's key: the level (`''` at the root, else the kind) and the id there. */
const entry = (level: string, id: string) => `${level}\u0000${id}`;
const fromEntry = (key: string): [string, string] => {
    const at = key.indexOf('\u0000');
    return [key.slice(0, at), key.slice(at + 1)];
};

type GraphState = ReturnType<typeof useGraphStore.getState>;
type Replaced = Pick<GraphState, (typeof REPLACED)[number]>;

/** A gesture's edits, collected into one history entry. */
interface Batch {
    doLines: string[];
    undoLines: string[];
    pending: number;
    open: boolean;
    /** What the gesture's step of undo expects, noted as each of its lines was answered. */
    noted: Map<string, string>;
}

interface Item {
    /**
     * The op lines, made when the item's turn comes, against the patch as the
     * engine has answered everything before it. Lines made when the hand moved
     * would be stale by then: a place written twice, an id taken twice.
     */
    build: () => string[];
    /** The lines that were asked for, once the item ran. */
    lines?: string[];
    /** Record in history (a player's edit), or not (an undo/redo being applied). */
    record: boolean;
    batch: Batch | null;
    /** Items with the same key queued back to back are merged: only the newest lines are asked for. */
    key?: string;
    /** Overlay entries this item shows ahead of the engine. */
    positions?: string[];
    sets?: string[];
    /** True when this item only sets top-level constant values without structural or morph side effects. */
    quickSet?: boolean;
    label: string;
    started?: boolean;
    /** Called once the engine has answered the item. */
    after?: (ok: boolean) => void;
    /** Send the lines at once, so they land between the same two blocks (`CoreSession.edit`). */
    together?: boolean;
    /** The node a refusal of it is about, when its lines cannot say: a node inside a group, whose lines name its kind, not its holder. */
    node?: string;
    /**
     * Ask for each line on its own and keep every one the engine takes, still
     * as one step of undo; the lines it refused are put here with its reason.
     */
    each?: Array<{ line: string; why: string }>;
    /** With `each`: the lines the engine took, shared with whoever enqueued the item. */
    taken?: string[];
    /** Called with the engine's whole answer, the lines asked for and what they left (for undo), once it has answered (or the binding went away). */
    answered?: (result: CoreEditResult, lines: string[], noted?: Map<string, string>) => void;
    /** An undo or redo being applied: the next one waits for its answer. */
    history?: boolean;
    /** What the lines taken so far left, noted as each was answered (`coreUndoGuard.ts`). */
    noted?: Map<string, string>;
    /** An edit asked for before without a record: this one's step of undo takes it back too (`applyEdit`). */
    prior?: Prior;
    /** Unrecorded, but what its lines leave is noted as they are answered: it becomes another edit's `prior`. */
    noting?: boolean;
    /** No step of undo, and every step passes over it: it moved what the person had not (`applyEdit`'s `aside`). */
    aside?: boolean;
    /** Called at once when the last of its lines is answered taken (`applyEdit`'s `landed`). */
    landed?: () => void;
    /** How many of its lines were answered taken. */
    takenCount?: number;
    /** A refusal is said to who asked, and not shown to the person (`applyEdit`). */
    quiet?: boolean;
    /** Asked for as it was built: nothing is tidied. */
    exact?: boolean;
    /** Why `build` made nothing because the level it was asked at is gone: the edit is refused with it, not an empty success. */
    nowhere?: () => string | undefined;
}

/**
 * An edit asked for before with `record: false`, folded into the next one's
 * step: its lines, their undo, and what it left as each line was answered
 * (`noted`), so that what another page changed between the two is still seen.
 */
export interface Prior {
    lines: readonly string[];
    undo: readonly string[];
    noted?: ReadonlyMap<string, string>;
}

/** Something the engine or this binding said a person should know. */
export interface CoreNotice {
    /** `conflict`: an undo or redo this page held back, because what it would take back was changed elsewhere since. */
    level: 'refused' | 'conflict' | 'failed' | 'problem' | 'print' | 'stopped' | 'note';
    text: string;
    node?: string;
}

/** A step a person made in a plugin's own window. */
export interface PluginStep {
    lines: string[];
    undo: string[];
    /** The inputs the patch gave nothing before: taking the step back gives them what the plugin had, and no step before it stops at that. */
    bare: string[];
    /** The state it left the plugin in is not in the patch yet. */
    owes: boolean;
    /** What it is called; without, what the one it is part of is. */
    label?: string;
}

export interface CoreGraphBinding {
    readonly session: CoreSession;
    /** The model the projection reads: what the engine said. */
    model(): CoreModel;
    /**
     * Add a node of any core kind, at a position or (without one) under
     * everything, at the level the canvas shows. `constants` are inputs set
     * as written (`sample` to `blob:<hash>:kick.wav`). Its id, which names it, is
     * the last word of `called`, else of the kind. Resolves to its store
     * id (`g/sample` inside a group), or null when refused.
     */
    addKind(kind: string, position?: Position, sets?: ReadonlyMap<string, number>, constants?: ReadonlyMap<string, string>, called?: string): Promise<string | null>;
    /**
     * Put a node of a kind on a sound wire (named by the input it leads to),
     * between its two nodes, as one edit and one undo step: the wire goes, the
     * node comes, and its sound input and output take the wire's two ends.
     * Resolves to its id, or null when refused.
     */
    insertKind(kind: string, wire: string, position?: Position, sets?: ReadonlyMap<string, number>, called?: string): Promise<string | null>;
    /**
     * Add a node of a kind as the field does: on the cable that is chosen,
     * else joined to what is there, and choose it. Resolves to its id, or
     * null when refused.
     */
    addWanted(kind: string, ctx?: ActionCtx): Promise<string | null>;
    /** The keyboard plays these and nothing else, at once or each a part of the keys ({@link sharedLines}), as one step of undo. Resolves to whether it does. */
    shareKeys(parts: readonly Part[], label: string): Promise<boolean>;
    /**
     * What a plugin changed by itself after this page asked something of it,
     * and what takes it back: one step of undo called `label`,
     * or with none part of the steps before it, which do not stop at it.
     */
    changedByPlugin(lines: readonly string[], undo: readonly string[]): void;
    /**
     * What a person did in a plugin's own window, or a sound they had it load,
     * as a step: part of `onto` while that is the newest. `also` does what
     * belongs to it beyond the patch.
     */
    recordPluginStep(step: PluginStep, onto?: HistoryEntry, also?: () => void): HistoryEntry;
    /** Take back what came of a step that was undone before it was told: no step of its own. */
    takeBack(undo: readonly string[]): void;
    /**
     * The engine put what a plugin holds into the patch (`line`): no step
     * stops at that, and `step`, the plugin's last, can be done again once it
     * was taken back. `was`, where it is known, is what the patch named
     * before: a step that expects something else met another client's change,
     * and still stops at that.
     */
    pluginStateNamed(line: string, was: { value: string | undefined } | undefined, step?: HistoryEntry): void;
    /** What a plugin did to its node with no step of undo for it (`line`), told as it comes: it goes with the step before it. */
    onPluginAlone(listener: (line: string) => void): () => void;
    /** Whether a step of undo is what a plugin did: a knob turned in its window, a sound it loaded. */
    byPlugin(entry: HistoryEntry): boolean;
    /** Resolves once every asked edit has been answered and the store shows the result. */
    idle(): Promise<void>;
    /** Whether an edit waits for its answer, or a gesture is under way. */
    busy(): boolean;
    /** A step of undo from when the project was last open, whose lines are `lines`: its undo stops, as any, where somebody changed what it left (`after`; the project's own steps lead to `now`). */
    expectAgain(entry: HistoryEntry, lines: readonly string[], after: Held, now: Held): void;
    /**
     * Set one input to a constant as written (`blob:<hash>:kick.wav`), or with
     * `null` return it to the kind's default (`unset`), as one step of undo.
     * `more` sets or unsets other inputs of the same node in that same step,
     * sent at once so that they land between the same two blocks (a job runs
     * once for all of them). Resolves to whether the engine took it.
     */
    setInput(nodeId: string, port: string, constant: string | null, label?: string, more?: Readonly<Record<string, string | null>>): Promise<boolean>;
    /**
     * Give a node another kind in its place (`kind <id> <kind>`), as one step
     * of undo: it keeps its id, and the constants and wires of the ports the
     * new kind has with the same flow and type (the Picture card's generator
     * mark). Resolves to the engine's answer, with its reasons when refused.
     */
    swapKind(nodeId: string, kind: string, label?: string): Promise<CoreEditResult>;
    /** Make a node another instrument, with what goes with that (`becomeLines`), as one step of undo. */
    become(nodeId: string, choice: Choice): Promise<CoreEditResult>;
    /**
     * Confirm at a node (`make <node>`): the engine runs every worker's job at
     * it and downstream of it, for the inputs they have once every edit asked
     * before is in. Sent the moment the edits asked before it are sent (the
     * edit and the press go out together, no round trip between them), or,
     * behind edits still waiting their turn, right as that turn comes. Not an
     * edit: nothing goes into undo. Resolves to the engine's answer.
     * `afterEdit`: the press is for the edit just asked (`make <node> if-ok`):
     * it is not sent when that edit could not be sent (a group whose inside
     * is not read), and the engine makes nothing when it refused that edit.
     */
    press(nodeId: string, afterEdit?: boolean): Promise<CoreAnswer>;
    /**
     * Ask for ops (patch lines, and layout lines prefixed `layout `) one at a
     * time, keeping each the engine takes, as ONE step of undo: an import.
     * Resolves to the lines it refused, with its reasons.
     */
    applyEach(lines: readonly string[], label: string): Promise<Array<{ line: string; why: string }>>;
    /**
     * The ids at the top of the patch that edits on their way have claimed
     * (a node being added, a group being made), not in {@link model} until
     * the engine answers them. A plan that makes nodes checks these with the
     * model, in the same turn it asks for them (see `importIntoCore`).
     */
    claimed(): ReadonlySet<string>;
    /**
     * Ask for ops at the top of the patch (patch lines, and layout lines
     * prefixed `layout `) as ONE edit: all of them or none, and one step of
     * undo in the person's history. `build` makes the lines when the edit's
     * turn comes, against the patch as the engine has answered everything
     * before it, with the names that edits on their way have claimed; it
     * returns null to ask for nothing. With `record: false` the edit is not
     * put in the history (an undo being applied). Resolves to the engine's
     * answer and the lines that were asked for.
     *
     * Options: `together` sends every line at once, so they land between the
     * same two blocks (a job sees one change: going back to a take).
     * `holder` asks at the level inside a node (a store id; null or absent:
     * the top), with `build` given that level's model and claimed names, and
     * the lines put inside its kind there; a `layout node` line keeps the
     * places of nodes the page laid out. `prior` is an edit this page asked
     * for before with `record: false` (its lines and their undo): the step of
     * undo recorded for this one takes it back too, so two edits a moment
     * apart (a photo added, then wired once it is read) are ONE step. When
     * this edit asks for nothing, or is refused, nothing is recorded: the
     * prior is the caller's to take back. Lost part way (`unknown`), what was
     * `took` is recorded with the prior, if anything was. An unrecorded edit answers with
     * what it left (`noted`), noted line by line as it was answered: passed
     * on in `prior`, the step expects what this page left, not what another
     * page changed between the two edits. `landed` is called the moment the
     * engine has taken the last of its lines, before anything it says after
     * them is heard: what is heard from then on came after the edit. `aside`
     * is an unrecorded edit the app makes by itself (the keyboard's cable
     * following the hand): the steps before it are undone as if it were theirs.
     * A refusal of a `quiet` one is the caller's to say: an agent tries again.
     * An `exact` one is asked for as `build` writes it, with nothing tidied: it makes the patch what it once was.
     * One `inGesture` is part of what the hand does now (`beginGesture`), and one step of undo with it.
     */
    applyEdit(
        build: (model: CoreModel, claimed: ReadonlySet<string>) => string[] | null,
        label: string,
        options?: { record?: boolean; together?: boolean; holder?: string | null; prior?: Prior; landed?: () => void; aside?: boolean; quiet?: boolean; inGesture?: boolean; exact?: boolean },
    ): Promise<CoreEditResult & { lines: string[]; noted?: Map<string, string> }>;
    /**
     * Call the node `nodeId` (a store id) by `name`, or by none what it is
     * called by itself. With `record: false` the step of undo is the caller's.
     * `as`: another instrument in the same step.
     */
    rename(nodeId: string, name: string, record: boolean, as?: Choice): Promise<CoreEditResult & { lines: string[] }>;
    /** Choose a row (1 to 3) of the computer's keyboard for the `keys.in` `nodeId`, or leave it out. One step of undo. */
    turnRow(nodeId: string, row: number): Promise<CoreEditResult & { lines: string[] }>;
    /**
     * Take back one step of this page's history (`entry`), as any undo is
     * (held back when another page changed what it would take back), only
     * while it is the newest step; once the engine took it back it is gone
     * from the history, so that no redo asks for it again. Resolves to
     * whether it was taken back.
     */
    takeBackStep(entry: HistoryEntry): Promise<boolean>;
    /** Listen to notices: refusals, failures, problems, prints, stopped plugins and their notes. */
    onNotice(listener: (notice: CoreNotice) => void): () => void;
    /** Make the chosen nodes at the top of the patch into a group, as one edit. Resolves to the group's id, or null. */
    groupSelected(onMade?: (id: string) => void): Promise<string | null>;
    /** Take a chosen group apart into the nodes inside it, as one edit. */
    ungroupSelected(): Promise<boolean>;
    /** Live output values for faces. */
    readonly hub: CoreValueHub;
    /** How often and how long the store was projected again, for the cost to be measured. */
    readonly stats: { reprojects: number; reprojectMs: number; maxReprojectMs: number };
    /** Put the old store back. */
    detach(): void;
}

/**
 * Attach the graph store to a session. The session may be connected already or
 * later; the store follows its snapshots either way.
 */
export function attachCoreGraph(session: CoreSession): CoreGraphBinding {
    const store = useGraphStore;
    const model = (): CoreModel => ({ kinds: session.kinds, patch: session.patch, layout: session.layout, song: session.song });
    const overlay: CoreOverlay = emptyOverlay();
    /** The overlay of each level: `''` is the root's, a kind's id the one inside it. */
    const overlays = new Map<string, CoreOverlay>([['', overlay]]);
    const overlayOf = (level: string): CoreOverlay => {
        let found = overlays.get(level);
        if (!found) overlays.set(level, (found = emptyOverlay()));
        return found;
    };
    /** Where panels were put on this screen: they are not written anywhere. */
    const panels = new Map<string, Position>();
    const view: GroupView = { insides: session.insides, overlay: overlayOf, panels };
    /** The level inside a holder (a store id; null for the root), when it is read. */
    const scope = (holder: string | null): Scope | null => scopeOf(model(), session.insides, holder);
    /** Whether a node of this id (`g/gen` inside the node `g`) is in the patch, as far as its insides were read. */
    const isNodeHere = (id: string): boolean => {
        const { holder, local } = splitStoreId(id);
        return scope(holder)?.model.patch.nodes.has(local) ?? false;
    };
    const levelOf = (level: Scope) => level.kind ?? '';
    /** The holder the canvas shows now. */
    const viewed = (): string | null => useCanvasNavigationStore.getState().currentViewNodeId;
    const original = Object.fromEntries(REPLACED.map((key) => [key, store.getState()[key]])) as unknown as Replaced;
    const registered: Array<() => void> = [];
    const app = inWebCore() ? null : tauriBridge();
    const noticeListeners = new Set<(notice: CoreNotice) => void>();
    const queue: Item[] = [];
    /** Names claimed by edits on their way, per level. */
    const reservedSets = new Map<string, Set<string>>();
    const reservedOf = (level: string): Set<string> => {
        let found = reservedSets.get(level);
        if (!found) reservedSets.set(level, (found = new Set()));
        return found;
    };
    const reserved = reservedOf('');
    /** Group kinds asked for and not answered yet. */
    const reservedKinds = new Set<string>();
    let running = false;
    let batch: Batch | null = null;
    let depth = 0;
    let scheduled = false;
    let idleWaiters: Array<() => void> = [];
    /** An undo or redo waits for the kinds or an inside to be read before it is checked (see `readBeforeMoving`). */
    let readingFirst = false;
    /** Set by `detach`: work scheduled before it, or answered after it, stops before it touches the store or the history. */
    let detached = false;

    const notice = (n: CoreNotice) => {
        if (n.level === 'print') log.info(`print ${n.node ?? ''}: ${n.text}`);
        else log.warn(`${n.level}: ${n.text}`, n.node ? { node: n.node } : undefined);
        if (n.node && store.getState().nodes.has(n.node)) useUIFeedbackStore.getState().flashNode(n.node);
        for (const listener of noticeListeners) listener(n);
    };

    // ---- the projection -------------------------------------------------------

    const stats = { reprojects: 0, reprojectMs: 0, maxReprojectMs: 0 };
    /** Set while the echoes of an edit under way wait to be drawn (see `echo`). */
    let echoed: ReturnType<typeof setTimeout> | null = null;
    /** The nodes there were before an edit under way whose cards are to be in the hand (see `chooseNew`). */
    let choosing: ReadonlySet<string> | null = null;
    interface QuickStale {
        moves: Set<string>;
        sets: Set<string>;
    }
    interface QuickHint {
        moves?: Iterable<string>;
        sets?: Iterable<string>;
    }
    /** What is to be drawn again: top-level cards that only moved or changed scalar values, or everything (`null`). */
    let stale: QuickStale | null = null;
    const isStale = (hint?: QuickHint) => {
        if (!hint) {
            stale = null;
            return;
        }
        if (!stale) return;
        if (hint.moves) for (const id of hint.moves) stale.moves.add(id);
        if (hint.sets) for (const id of hint.sets) stale.sets.add(id);
    };
    /** Update only cards that moved or changed scalar values; returns `null` if any card requires full reprojection. */
    const patchQuick = (drawn: GraphSlice, dirty: QuickStale): GraphSlice | null => {
        if (dirty.moves.size === 0 && dirty.sets.size === 0) return drawn;
        const m = model();
        const touched = dirty.moves.size === 0 ? dirty.sets : dirty.sets.size === 0 ? dirty.moves : new Set([...dirty.moves, ...dirty.sets]);
        const updates: Array<readonly [string, GraphNode]> = [];
        for (const id of touched) {
            const existing = drawn.nodes.get(id);
            let card = existing;
            if (dirty.sets.has(id)) {
                if (!card) return null;
                const updated = reprojectNodeValues(m, overlay, card, id);
                if (!updated) return null;
                card = updated;
            }
            if (dirty.moves.has(id) && card) {
                const position = positionOf(m, overlay, id);
                if (card.position.x !== position.x || card.position.y !== position.y) card = { ...card, position };
            }
            if (card && card !== existing) updates.push([id, card]);
        }
        const { nodes, connections, rootNodeIds } = drawn;
        return { nodes: updates.length ? new Map([...nodes, ...updates]) : nodes, connections, rootNodeIds };
    };
    /** The number keys follow the keyboards, inside groups too (`keysModes.ts`). */
    const followKeyboards = (slice: GraphSlice) => {
        const keyboards = [...slice.nodes.values()].flatMap(({ id, pluginId }) => {
            const { holder, local } = splitStoreId(id);
            const level = pluginId === `${CORE_PLUGIN_PREFIX}${KEYS_KIND}` ? scope(holder) : null;
            return level ? [{ id, holder, rows: rowsOf(level, local), drums: drumsUnder(level.model, local), beside: id.slice(0, -local.length), kept: keptMode(level.model, local) }] : [];
        });
        setKeysModes(keysModes(model(), keyboards.filter(({ holder }) => holder !== null)));
        setKeysRows(new Map(keyboards.flatMap(({ id, rows }) => (rows ? [[id, rows] as const] : []))));
        setKeysDrums(new Map(keyboards.flatMap(({ id, drums, beside }) => (drums ? [[id, { ...drums, card: `${beside}${drums.card}` }] as const] : []))));
    };
    const reproject = (onlyLooks = false) => {
        /** Whether today's canvas is another one since it was drawn last. */
        const waited = !onlyLooks || scheduled || echoed !== null;
        scheduled = false;
        // What waited for the end of an edit is drawn now too.
        if (echoed !== null) {
            clearTimeout(echoed);
            echoed = null;
        }
        if (detached) return;
        const started = performance.now();
        const state = store.getState();
        const { looked } = useLook.getState();
        // What is played meanwhile goes by today's cables, and those may change too.
        if (looked && waited) keepToday(keepUnchanged({ ...state, ...graphToday() }, projectAll(model(), view)));
        else if (looked && graphToday() === state) keepToday({ nodes: state.nodes, connections: state.connections });
        // Another moment is only looked at: it is drawn, and nothing goes by it.
        const quick = !looked && stale ? patchQuick(state, stale) : null;
        const slice = looked ? keepUnchanged(state, projectAll({ kinds: session.kinds, ...looked.state }, { insides: looked.state.insides, overlay: () => emptyOverlay(), panels }))
            : quick ?? keepUnchanged(state, projectAll(model(), view));
        if (!quick && !looked) followKeyboards(slice);
        stale = looked ? null : { moves: new Set(), sets: new Set() };
        const changed = slice.nodes !== state.nodes || slice.connections !== state.connections || slice.rootNodeIds !== state.rootNodeIds;
        if (changed) {
            const come = choosing ? [...slice.nodes.keys()].filter((id) => splitStoreId(id).holder === null && !choosing!.has(id)) : [];
            const keep = <T,>(set: Set<T>, has: (item: T) => boolean) => ([...set].every(has) ? set : new Set([...set].filter(has)));
            store.setState({
                ...slice,
                connectionsByNode: slice.connections === state.connections ? state.connectionsByNode : state._rebuildConnectionIndex(slice.connections),
                // Chosen as they are drawn, for the next key may come before the engine's answer does.
                selectedNodeIds: looked ? state.selectedNodeIds : come.length ? new Set(come) : keep(state.selectedNodeIds, (id) => slice.nodes.has(id)),
                selectedConnectionIds: looked ? state.selectedConnectionIds : come.length ? new Set() : keep(state.selectedConnectionIds, (id) => slice.connections.has(id)),
                version: state.version + 1,
            });
        }
        // Only now does the canvas show today again.
        if (!looked) keepToday(null);
        const took = performance.now() - started;
        stats.reprojects++;
        stats.reprojectMs += took;
        stats.maxReprojectMs = Math.max(stats.maxReprojectMs, took);
        // A group gone (deleted, ungrouped, undone) is no level to look at.
        const shown = viewed();
        if (shown !== null && !looked && !store.getState().nodes.has(shown) && session.status === 'live' && !running && queue.length === 0) {
            useCanvasNavigationStore.setState({ currentViewNodeId: null });
        }
        if (!running && queue.length === 0 && !readingFirst) {
            const waiters = idleWaiters;
            idleWaiters = [];
            for (const done of waiters) done();
        }
    };
    /** Draw what the engine and the edits on their way say, all of it, or only cards that moved/changed values. */
    const schedule = (hint?: QuickHint) => {
        isStale(hint);
        if (scheduled || detached) return;
        scheduled = true;
        queueMicrotask(() => reproject());
    };
    /**
     * The engine's word that it took an op of an edit still under way: the
     * whole edit is drawn once, when it ends (`settled`), not once per op.
     * Drawing the canvas costs in proportion to the patch, and a song's
     * track is eleven ops: drawn per op, building a song took a time in
     * proportion to the square of its size. A long edit is still drawn at
     * least every {@link ECHOES_DRAWN_EVERY_MS}.
     */
    const echo = (hint?: QuickHint) => {
        isStale(hint);
        if (echoed !== null || detached) return;
        echoed = setTimeout(drawEchoes, ECHOES_DRAWN_EVERY_MS);
    };
    const drawEchoes = () => {
        if (echoed === null) return;
        clearTimeout(echoed);
        echoed = null;
        schedule({});
    };
    /** Incremental hint when an edit only moves top-level cards or sets safe scalar values on top-level cards. */
    const quickHintOf = ({ positions, sets, quickSet }: Item): QuickHint | undefined => {
        if (!sets?.length && positions?.length) {
            const moved = positions.map(fromEntry);
            return moved.every(([level]) => level === '') ? { moves: moved.map(([, id]) => id) } : undefined;
        }
        if (quickSet && !positions?.length && sets?.length) {
            const m = model();
            const drawnNodes = store.getState().nodes;
            const ids: string[] = [];
            for (let i = 0; i < sets.length; i++) {
                const [level, ref] = fromEntry(sets[i]!);
                if (level !== '') return undefined;
                const id = canQuickSetRef(m, drawnNodes, ref);
                if (!id) return undefined;
                ids.push(id);
            }
            return { sets: ids };
        }
        return undefined;
    };

    /** Whether a kind is on by itself or by its add-on. */
    const isOn = (kind: { addon?: string }) => !kind.addon || isAddonOn(kind.addon);
    /** Whether a kind does anything here: a page has no use for one whose add-on needs the desktop app. */
    const works = (kind: { addon?: string }) => !inWebCore() || !useAddons.getState().addons.find(({ id }) => id === kind.addon)?.desktop;
    /** A kind the person picked brings its add-on: nothing to install first. */
    const bring = (kind: string) => {
        const spec = session.kinds.get(kind);
        if (spec?.addon && !isOn(spec)) void addAddon(spec.addon).then((said) => {
            // The node is made all the same: a patch plays with what it uses.
            if (!said.ok) toast.error(said.reasons[0] ?? `${spec.addon} was not added`);
        });
    };
    let files: readonly PluginFile[] = [];
    const registerKinds = () => {
        for (const unregister of registered.splice(0)) unregister();
        for (const kind of session.kinds.values()) registered.push(registerDynamicPlugin(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind)));
        // One action per kind, offered on the canvas and found by name.
        registered.push(registerAll(kindActions([...session.kinds.values()].filter(works), (kind, ctx, ready) => void addAndChoose(kind, ctx, ready), isOn, knownFor(useMorePlugins.getState().offered))));
        registered.push(registerAll([...groupActions(), ...inputActions()]));
        registered.push(registerAll(addonActions(useAddons.getState(), inWebCore(), useCorePlugins.getState().scan.result?.leftOut)));
        if (!app) return;
        registered.push(registerAll(takeOutActions(useOursPlugins.getState().ours, session.kinds, (one, name) => void takeOut(app, one, name))));
        const { offered } = useMorePlugins.getState();
        const own = ownPlugins(files, session.kinds.values(), useAddons.getState().addons);
        registered.push(registerAll(ownPluginActions(own, offered, (plugin, ctx) => void bringOwn(binding, plugin, ctx))));
        registered.push(registerAll(morePluginActions(offered, session.kinds.values(), (plugin, ctx) => void fetchPlugin(binding, plugin, app, ctx), own)));
    };
    /** A guitar in the sound input, and hearing what goes into it while one plays or sings. */
    const inputActions = () => [
        {
            id: 'input.guitar',
            title: 'Add Guitar input',
            group: 'Sound',
            aka: ['guitar in', 'plug in guitar', 'plug in my guitar', 'my guitar', 'live guitar', 'real guitar', 'instrument input', 'audio interface', 'di'],
            targets: ['global', 'canvasPoint', 'selection'] as const,
            surfaces: ['palette'] as const,
            run: async (ctx?: ActionCtx) => {
                await openInput(session);
                const { input } = useCoreLive.getState();
                const id = await addPlanned((model, claimed) => guitarLines(model, claimed, input !== null && !takesInTheRoom(input.device)), viewed(), 'Add guitar', ctx?.point);
                if (id && !detached) store.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
            },
        },
        {
            id: 'input.hear',
            title: 'Hear yourself',
            group: 'Sound',
            aka: ['hear myself', 'hear me', 'monitor', 'input monitoring', 'hear my voice', 'hear my guitar', 'hear the microphone', 'listen to myself'],
            targets: ['global', 'node', 'selection'] as const,
            surfaces: ['palette'] as const,
            enabled: () => viewed() === null && hearLines(model(), new Set()) !== null,
            run: async (ctx: ActionCtx) => {
                await openInput(session);
                await hearYourself(binding, ctx.selectedIds.length === 1 ? ctx.selectedIds[0] : undefined);
            },
        },
    ];
    /** An empty node, and grouping what is chosen and taking it apart. */
    const groupActions = () => [
        {
            id: 'node.add.core.group',
            title: 'Add Empty Node',
            group: 'Groups',
            keywords: ['group', 'container', 'empty', 'node', 'add', 'create'],
            targets: ['global', 'canvasPoint', 'selection'] as const,
            surfaces: ['palette'] as const,
            run: (ctx?: { point?: Position }) => {
                const id = replacement.addNode('container', ctx?.point ?? { x: 200, y: 200 }, viewed());
                if (id) void binding.idle().then(() => {
                    if (!detached && store.getState().nodes.has(id)) store.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
                });
            },
        },
        {
            id: 'node.group.core',
            title: 'Group selection',
            group: 'Groups',
            keywords: ['group', 'container', 'make', 'kind', 'wrap'],
            targets: ['selection'] as const,
            enabled: (ctx: { selectedIds: readonly string[] }) => ctx.selectedIds.length > 0,
            // It is given a name as it is made: that is what it is found by.
            run: () => void binding.groupSelected(nameCard),
        },
        {
            id: 'node.ungroup.core',
            title: 'Ungroup',
            group: 'Groups',
            keywords: ['ungroup', 'group', 'container', 'apart', 'explode'],
            targets: ['node'] as const,
            enabled: (ctx: { node?: { id: string } }) => Boolean(ctx.node && session.kinds.get(session.patch.nodes.get(ctx.node.id)?.kind ?? '')?.patch),
            run: () => void binding.ungroupSelected(),
        },
    ];

    // ---- what is inside groups ---------------------------------------------------

    const reading = new Set<string>();
    /** Read the inside of a kind once; what is inside it is looked at next. */
    const readInside = async (kind: string): Promise<boolean> => {
        if (session.insides.has(kind)) return true;
        if (reading.has(kind) || session.status !== 'live') return false;
        reading.add(kind);
        try {
            const inside = await session.readInside(kind);
            if (inside && !detached) {
                // A group made here waits for its inside to be read to know what it left there.
                settleNoted();
                readGroups();
                schedule();
                // The dials of its card are told by what is inside: they are what a lane can move.
                trackParamsChanged();
            }
            return inside !== null;
        } finally {
            reading.delete(kind);
        }
    };
    /** Read the insides of the group kinds the patch uses, however deep: a card counts what is inside it. */
    const readGroups = () => {
        const docs = [session.patch, ...[...session.insides.values()].map((inside) => inside.patch)];
        for (const doc of docs) {
            for (const kind of patchKindsIn(doc, session.kinds)) {
                if (isGroupKind(session.kinds.get(kind)) && !session.insides.has(kind)) void readInside(kind);
            }
        }
    };
    /** Read every level down to a holder (any kind made of a patch, not only groups). */
    const readDownTo = async (holder: string): Promise<void> => {
        const names = holder.split('/');
        for (let at = 1; at <= names.length; at++) {
            const above = scope(at === 1 ? null : names.slice(0, at - 1).join('/'));
            const kind = above?.model.patch.nodes.get(names[at - 1]!)?.kind;
            if (!kind || !(await readInside(kind))) return;
        }
    };
    /** The one sound wire that is chosen, when a kind can go on it; not a lead of a group's panel, which is no wire of the patch. */
    const chosenWire = (kind: string): string | null => {
        const { selectedConnectionIds, connections } = store.getState();
        const [id, ...others] = selectedConnectionIds;
        const spec = session.kinds.get(kind);
        return id && !others.length && spec && !parseLeadConnection(id) && connections.get(id)?.type === 'audio' && goesOnAWire(spec) ? id : null;
    };
    /**
     * Add a node of a kind and choose it, the visible answer to "which one is
     * new": on the sound cable that is chosen, else joined to what is there
     * where that is plain ({@link playsAtOnce}).
     */
    const addAndChoose = async (kind: string, ctx?: ActionCtx, ready?: Ready): Promise<string | null> => {
        const own = ready?.sets ?? recordedOf(kind)?.sets;
        const holder = viewed();
        const spec = session.kinds.get(kind);
        const tuned = inSongKey(spec);
        const sets = own || tuned ? new Map(Object.entries({ ...tuned, ...own })) : undefined;
        if (ctx?.ownTrack && spec && isInstrument(spec)) {
            bring(kind);
            addTrack({ name: kindTitle(spec), voice: written({ kind, sets: own ?? Object.fromEntries(firstSets(kind) ?? []) }) });
            return null;
        }
        inputFor(kind, session);
        const wire = ctx?.ownTrack ? null : chosenWire(kind);
        if (wire) {
            const into = store.getState().connections.get(wire)?.targetNodeId ?? '';
            const on = await binding.insertKind(kind, wire, undefined, sets, ready?.id);
            if (!on || detached) return null;
            store.setState({ selectedNodeIds: new Set([on]), selectedConnectionIds: new Set() });
            // What moved on to make room stays in sight, unless they went elsewhere meanwhile.
            if (viewed() === holder) stepBackForCards([on, into]);
            return on;
        }
        const joined = await addJoined(kind, holder, ctx, sets, ready?.id);
        const level = joined ? null : scope(holder);
        const size = level && nodeSize(level.model, kind);
        const place = size ? placeInSight(size, holder, ctx?.point) : ctx?.point;
        const id = joined ?? await binding.addKind(kind, place, sets ?? firstSets(kind), undefined, ready?.id);
        if (!joined && id && size && place && viewed() === holder) stepBackFor({ ...place, ...size });
        if (!id || detached) return null;
        store.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
        if (ctx?.ownTrack && kind === 'audio.in') addTrack({ card: id });
        // A new fader stands at its right end (`firstSets`) and takes the next dials that are turned.
        if (kind === MORPH_KIND) listenWith({ node: id, end: 'b' });
        return id;
    };
    /** Add it with its cables in one step; null when it has none to be given. */
    const addJoined = async (kind: string, holder: string | null, ctx?: ActionCtx, sets?: ReadonlyMap<string, number>, called = kind): Promise<string | null> => {
        const pointed = ctx?.node?.id ?? (ctx?.selectedIds.length === 1 ? ctx.selectedIds[0] : undefined);
        // An effect goes on the track that is chosen, a group too, which has no card to point at.
        const lane = ctx?.node || holder || !effectOf(session.kinds.get(kind)) ? undefined : chosenLane();
        const beside = lane !== undefined ? songId(lane) : pointed && splitStoreId(pointed).holder === holder ? splitStoreId(pointed).local : undefined;
        const id = await addPlanned((model, claimed) => {
            // One that goes on clips, or behind an effect of clips alone, is on for those only.
            const song = useArrangementStore.getState().arrangement;
            const mine = !ctx?.node && !holder ? chosenClipIds() : [];
            const clips = holder || isSource(session.kinds.get(kind)) || !session.kinds.get(kind)?.switched ? [] : mine.length ? mine : sameClipsAs(model, song, beside);
            const onClips = song && clips.length ? effectOnClips(model, claimed, kind, sets, song, clips, mine.length ? undefined : beside) : null;
            const taken = namesTaken(song, claimed);
            return onClips ?? (holder ? playsAtOnce : playsOnCanvas)(model, taken, kind, sets, beside, freeId(model, called, taken));
        }, holder, `Add ${kind}`, ctx?.point);
        if (id) bring(kind);
        return id;
    };
    /** Add what these lines add, first of all a node, where there is room for it, as one step; the node, or null when there are none. */
    const addPlanned = async (linesFor: (model: CoreModel, claimed: ReadonlySet<string>) => string[] | OnClips | null, holder: string | null, label: string, at?: Position): Promise<string | null> => {
        let planned: PlannedEdit | undefined;
        const answer = await binding.applyEdit((model, claimed) => {
            const asked = linesFor(model, claimed);
            const { lines, song } = asked && 'song' in asked ? asked : { lines: asked, song: [] };
            const plan = lines && planEdit(model, claimed, lines.join('\n'), placesOnCanvas(at, holder));
            planned = plan && !('refused' in plan) ? plan : undefined;
            return planned ? [...planned.lines, ...song] : null;
        }, label, { holder });
        if (!planned || !answer.ok) return null;
        if (planned.room && viewed() === holder) stepBackFor(planned.room);
        return holder ? `${holder}/${planned.added[0]}` : planned.added[0] ?? '';
    };

    const offs = [
        attachCoreLive(session),
        attachTakeNames(session),
        attachAddons(session),
        // An add-on added or removed: its kinds come into the menus, or leave them.
        useAddons.subscribe(() => registerKinds()),
        // What a look for plugins left out can be tried again.
        // A card is called like the sound it plays, and the shelf is where that is named.
        useLibraryStore.subscribe((now, before) => { if (now.items !== before.items) schedule(); }),
        useCorePlugins.subscribe((now, before) => {
            if (now.scan.result === before.scan.result) return;
            registerKinds();
            // One was installed or taken out.
            if (app) void Promise.all([pluginFiles(app), readOurs(app)]).then(([there]) => {
                if (detached) return;
                files = there;
                registerKinds();
            });
        }),
        useOursPlugins.subscribe(() => registerKinds()),
        attachCorePlugins(session),
        attachPluginSounds(session),
        attachPluginEdits(session, {
            recordPluginStep: (...step) => binding.recordPluginStep(...step),
            takeBack: (...undo) => binding.takeBack(...undo),
            pluginStateNamed: (...named) => binding.pluginStateNamed(...named),
            changedByPlugin: (...changed) => binding.changedByPlugin(...changed),
            rename: (...to) => binding.rename(...to),
        }),
        attachCoreWritten(session),
        attachCoreTransport(session),
        ...(inDesktopCore() || inWebCore() ? [attachSetList(session)] : []),
        attachKeep(session),
        attachCoreLink(session),
        attachCoreClock(session),
        attachCoreSong(session, (line, undo) => passOver(line, undo, true)),
        attachCoreInk(session),
        attachSoundInk(session),
        ...(inWebCore() ? [attachPageInput(session)] : []),
        installCoreKeys(session, () => useAudioStore.getState().defaultVelocity),
        session.on('loaded', (snapshot) => {
            settleNoted();
            for (const kind of [...reservedKinds]) if (session.kinds.has(kind)) reservedKinds.delete(kind);
            registerKinds();
            readGroups();
            const shown = viewed();
            if (shown) void readDownTo(shown);
            if (snapshot.layoutProblem) notice({ level: 'problem', text: `the layout cannot be read: ${snapshot.layoutProblem}` });
            schedule();
        }),
        session.on('op', (op, _line, echoOfEdit) => {
            if (op.op === 'node' || op.op === 'kind') readGroups();
            const quickSetId = (op.op === 'set' || op.op === 'unset') ? canQuickSetRef(model(), store.getState().nodes, op.ref) : null;
            const hint = quickSetId ? { sets: [quickSetId] } : undefined;
            if (echoOfEdit) echo(hint);
            else schedule(hint);
        }),
        session.on('settled', drawEchoes),
        // A track's card is called what the song calls it.
        session.on('songRead', () => schedule()),
        session.on('song', (op, _line, echoOfEdit) => {
            if (op.op === 'set' ? op.ref.endsWith('.name') : op.op === 'node' && op.kind === 'track') {
                if (echoOfEdit) echo();
                else schedule();
            }
        }),
        session.on('inside', (_kind, line) => {
            if (/^(node|kind) /.test(line)) readGroups();
            schedule();
        }),
        session.on('kinds', () => {
            settleNoted();
            for (const kind of [...reservedKinds]) if (session.kinds.has(kind)) reservedKinds.delete(kind);
            registerKinds();
            readGroups();
            schedule();
        }),
        useCanvasNavigationStore.subscribe((state, before) => {
            if (state.currentViewNodeId !== before.currentViewNodeId && state.currentViewNodeId) void readDownTo(state.currentViewNodeId);
        }),
        session.on('layout', (op, _line, echoOfEdit) => {
            const [, moved] = (op.op === 'set' && op.ref.match(/^([^.]+)\.[xy]$/)) || [];
            (echoOfEdit ? echo : schedule)(moved === undefined ? undefined : { moves: [moved] });
        }),
        // A node inside a group is named as it is on the canvas (`g/gen`), as the engine says it.
        session.on('failed', (text) => notice({ level: 'failed', text, node: text.split(/[\s:']/).find((word) => word !== '' && isNodeHere(word)) })),
        session.on('problem', (text) => notice({ level: 'problem', text })),
        session.on('print', (node, text) => notice({ level: 'print', text, node })),
        session.on('stopped', (node, why) => notice({ level: 'stopped', text: why || 'its plugin host ended', node })),
        session.on('note', (text) => notice({ level: 'note', text })),
        session.on('status', (status: CoreStatus, detail?: string) => {
            useCoreRuntime.setState({ status, detail });
            // On screen as the status banner (CoreStatusHost); the log keeps the history.
            if (status === 'refused' || status === 'retrying') log.warn(`engine ${status}: ${detail ?? ''}`);
        }),
    ];

    // ---- edits, one at a time --------------------------------------------------

    const finishBatch = (b: Batch) => {
        if (b.open || b.pending > 0) return;
        if (batch === b) batch = null;
        if (!b.doLines.length) return;
        recordEntry(lastPerInput(b.doLines), lastPerInput(b.undoLines), 'Edit patch', b.noted);
    };

    /*
     * Each page undoes only its own edits, and only while what they touched
     * still holds what this page left there: see `coreUndoGuard.ts`. What a
     * step expects is noted line by line as the engine answers the edit (for
     * its undo), and its undo or redo (for the step back): never read from
     * the patch later, when another page may have changed it meanwhile.
     */
    const expected = new WeakMap<object, Map<string, string>>();
    const guardModel = (): GuardModel => ({
        patch: session.patch,
        layout: session.layout,
        // A song the file changed under, not read again yet, is not one to check an undo against.
        ...(session.songCurrent ? { song: session.song } : {}),
        insides: session.insides,
        kinds: session.kinds,
        told: (what) => session.toldOf(what),
        readUpTo: (what) => session.readUpTo(what),
    });
    const coreVerbs = (verbs: readonly EditVerb[]) => verbs.flatMap((item) => (item.domain === 'core' ? [item.verb] : []));
    /** What waits for the kinds or an inside to be read before it says what it expects. */
    const waitingToSettle = new Set<Map<string, string>>();
    const settleNoted = () => {
        for (const noted of waitingToSettle) if (!settle(guardModel(), noted)) waitingToSettle.delete(noted);
    };
    const expect = (verbs: readonly EditVerb[], noted: Map<string, string>) => {
        for (const verb of coreVerbs(verbs)) expected.set(verb, noted);
        if (unsettled(noted)) waitingToSettle.add(noted);
    };
    /** What a step expects of the patch without the song's own nodes, from the moment the song first came between (`underSong.ts`). */
    const beforeSong = new WeakMap<Map<string, string>, Map<string, string>>();
    /** A line the app asked for by itself, answered: no step of undo stops at it. */
    const passOver = (line: string, undo: readonly string[], ofSong = false, entries: readonly HistoryEntry[] = useHistoryStore.getState().entries, meets: (noted: ReadonlyMap<string, string>) => boolean = () => true) => {
        const steps = new Set(entries.flatMap((entry) => coreVerbs([...entry.verbs, ...entry.inverse])).map((verb) => expected.get(verb)));
        for (const noted of steps) {
            if (!noted || !meets(noted)) continue;
            const before = beforeSong.get(noted);
            if (ofSong && !before) beforeSong.set(noted, new Map(noted));
            else if (!ofSong && before) notePassed(guardModel(), before, line, undo);
            notePassed(guardModel(), noted, line, undo);
        }
    };
    /** A line of this page's answered: noted into what its step will expect, now. */
    const taken = (item: Item, line: string, undo: string[]) => {
        item.takenCount = (item.takenCount ?? 0) + 1;
        if (item.takenCount === item.lines?.length) item.landed?.();
        if (item.aside) passOver(line, undo);
        if (!item.record && !item.history && !item.noting) return;
        // On top of what the gesture's lines before left (or the prior edit's); the gesture takes it once this edit is kept.
        const noted = (item.noted ??= new Map(item.record && item.batch ? item.batch.noted : item.prior?.noted ?? []));
        noteTaken(guardModel(), noted, line, undo);
        if (unsettled(noted)) waitingToSettle.add(noted);
    };

    /** What is known of the steps made in plugins' own windows. */
    const pluginSteps = new WeakMap<HistoryEntry, { bare: Set<string>; owes: boolean }>();
    /** What plugins did, of the steps of undo: a step may have more in it, the name of a track. */
    const pluginVerbs = new WeakSet<EditVerb>();
    const aloneListeners = new Set<(line: string) => void>();
    const alone = (line: string) => { for (const listener of aloneListeners) listener(line); };
    const linesOf = (verbs: readonly EditVerb[] = []): string[] => coreVerbs(verbs).flatMap((verb) => verb.lines);
    /**
     * The steps that meet the input `line` sets as it is now: back to the last
     * one that gives it another value when it is taken back, and on to the
     * first that does when it is done again. Those beyond find what they left.
     */
    const stepsOn = (line: string): HistoryEntry[] => {
        const { entries, cursor } = useHistoryStore.getState();
        const input = aimOf(line);
        const upTo = (steps: HistoryEntry[], side: 'verbs' | 'inverse') => {
            const at = steps.findIndex((entry) => linesOf(entry[side]).some((other) => aimOf(other) === input));
            return at < 0 ? steps : steps.slice(0, at + 1);
        };
        return [...upTo(entries.slice(0, cursor).reverse(), 'inverse'), ...upTo(entries.slice(cursor), 'verbs')];
    };

    const recordEntry = (doLines: string[], undoLines: string[], label: string, noted?: Map<string, string>, byPlugin = false) => {
        const verbs: EditVerb[] = [{ domain: 'core', verb: { lines: doLines } }];
        if (byPlugin) pluginVerbs.add(verbs[0]!);
        const inverse: EditVerb[] = [{ domain: 'core', verb: { lines: undoLines } }];
        expect(inverse, noted ?? noteHolds(guardModel(), touchedBy([...doLines, ...undoLines])));
        useHistoryStore.getState().record(verbs, inverse, label, 'graph');
    };

    /** `lines` with what they leave over of two cables in one socket taken away (`joins.ts`), at every level they edit, each track's mix behind its effects (`faderLast.ts`), and a track of a group in it (`trackGroups.ts`). */
    const tidied = (lines: string[]): string[] => {
        const levels = new Map<string | null, string[]>();
        for (const line of lines) {
            const [, kind, op] = line.match(/^inside (\S+) (.+)$/) ?? [];
            const level = kind ?? null;
            levels.set(level, [...(levels.get(level) ?? []), op ?? line]);
        }
        return [...lines, ...[...levels].flatMap(([kind, ops]) => {
            const patch = kind === null ? session.patch : session.insides.get(kind)?.patch;
            if (!patch) return [];
            const tidy = tidyLines(patch, ops, [], undefined, session.kinds);
            if (kind !== null) return scopedLines(kind, tidy);
            const faders = faderLines(patch, session.kinds, [...ops, ...tidy]);
            return [...tidy, ...faders, ...keptInGroups(session, session.song, [...ops, ...tidy, ...faders], (base, now) => freeName({ ...session, patch: now }, base))];
        })];
    };

    const pump = async () => {
        if (running) return;
        running = true;
        try {
            while (queue.length) {
                const item = queue[0]!;
                item.started = true;
                let asked: string[] = [];
                const result = await session.inTurn(async (): Promise<CoreEditResult> => {
                    if (detached) return { ok: true, undo: [], reasons: [] };
                    asked = item.each || item.history || item.exact ? item.build() : tidied(item.build());
                    item.lines = asked;
                    if (item.each) return editEach(item, asked, item.each);
                    if (asked.length) return session.edit(asked, (line, undo) => taken(item, line, undo), { together: item.together, ahead: linesAhead(asked) });
                    const nowhere = item.nowhere?.();
                    return nowhere ? { ok: false, undo: [], reasons: [nowhere] } : { ok: true, undo: [], reasons: [] };
                });
                if (detached) return;
                // An import keeps the lines the engine took.
                const lines = item.lines ?? asked;
                queue.shift();
                for (const line of asked) {
                    const made = line.match(/^(?:inside (\S+) )?node (\S+)/) ?? line.match(/^group (\S+) (\S+)/);
                    if (made?.[0].startsWith('group ')) {
                        // A kind made stays claimed until the kinds read again hold it.
                        if (!result.ok || session.kinds.has(made[1]!)) reservedKinds.delete(made[1]!);
                        reserved.delete(made[2]!);
                    } else if (made) reservedOf(made[1] ?? '').delete(made[2]!);
                }
                // Lost part way: what the engine said it took is kept, and is one step of undo.
                const kept = result.ok ? lines : result.unknown && result.undo.length ? (result.took ?? []) : null;
                if (kept) {
                    // Taken back in part: what only the lines taken back touched is expected no more.
                    const keep = (noted: Map<string, string> | undefined, lines: string[]) => (noted && !result.ok ? keepOnly(noted, lines) : noted);
                    if (item.record && item.batch) {
                        item.batch.doLines.push(...kept);
                        item.batch.undoLines = [...result.undo, ...item.batch.undoLines];
                        const noted = keep(item.noted, [...item.batch.doLines, ...item.batch.undoLines]);
                        if (noted) item.batch.noted = noted;
                    } else if (item.record && item.prior) {
                        // One step for both edits: it expects what the prior left as it was answered, and what this
                        // one's lines wrote on top (another page's edit between the two stays out of it); a prior
                        // with nothing noted is read now. An edit that asked for nothing records nothing: the flow
                        // that asked for the prior takes it back itself.
                        if (kept.length) {
                            const [done, back] = [[...item.prior.lines, ...kept], [...result.undo, ...item.prior.undo]];
                            recordEntry(done, back, item.label, item.prior.noted ? keep(item.noted, [...done, ...back]) : undefined);
                        }
                    } else if (item.record && result.undo.length) {
                        recordEntry(kept, result.undo, item.label, keep(item.noted, [...kept, ...result.undo]));
                    }
                }
                if (!result.ok && !item.quiet) {
                    const node = item.node ?? nodeOf(lines);
                    notice({ level: 'refused', text: result.reasons.join('; ') || 'the engine refused the edit', ...(node ? { node } : {}) });
                }
                item.after?.(result.ok);
                item.answered?.(result, lines, item.noted);
                if (item.batch) {
                    item.batch.pending--;
                    finishBatch(item.batch);
                }
                // What was shown ahead of the engine is now either its answer or refused.
                for (const key of item.positions ?? []) {
                    const [level, id] = fromEntry(key);
                    if (!queue.some((q) => q.positions?.includes(key))) overlayOf(level).positions.delete(id);
                }
                for (const key of item.sets ?? []) {
                    const [level, ref] = fromEntry(key);
                    if (!queue.some((q) => q.sets?.includes(key))) overlayOf(level).sets.delete(ref);
                }
                moveHistoryWhenRecorded();
                schedule(quickHintOf(item));
            }
        } finally {
            running = false;
            schedule({});
        }
    };

    /**
     * One line at a time: what the engine takes is kept, what it refuses is
     * said. A run of song ops (an imported song: thousands of notes) is asked
     * for in `song ops` requests of many, each all or none; a request the
     * engine refuses is asked for again one op at a time, so that each op it
     * refuses is said and the others are kept.
     */
    const editEach = async (item: Item, lines: string[], refused: NonNullable<Item['each']>) => {
        const applied: string[] = [];
        let undo: string[] = [];
        /** Ask for one line; false once nothing more is to be asked. */
        const one = async (line: string, index: number): Promise<boolean> => {
            const answer = await session.edit([line], (said, back) => taken(item, said, back));
            if (detached) return false;
            if (answer.ok) {
                applied.push(line);
                undo = [...answer.undo, ...undo];
            } else if (answer.gone) {
                for (const rest of lines.slice(index)) refused.push({ line: rest, why: 'the connection to the engine went away' });
                return false;
            } else {
                refused.push({ line, why: answer.reasons.join('; ') || 'the engine refused it' });
            }
            return true;
        };
        const songOp = (line: string) => line.startsWith('song ') && isOpLine(line.slice('song '.length));
        let index = 0;
        while (index < lines.length) {
            let end = index;
            while (end < lines.length && songOp(lines[end]!)) end++;
            if (end - index < 2) {
                if (!(await one(lines[index]!, index))) break;
                index++;
                continue;
            }
            let going = true;
            for (const group of songOpGroups(lines.slice(index, end).map((line) => line.slice('song '.length)))) {
                const answer = await session.songOps(group, (said, back) => taken(item, said, back));
                if (detached) {
                    going = false;
                    break;
                }
                if (answer.ok) {
                    applied.push(...group.map((op) => `song ${op}`));
                    undo = [...answer.undo, ...undo];
                } else if (answer.gone) {
                    // Asked for and gone: what of the group was taken is not known.
                    for (const rest of lines.slice(index)) refused.push({ line: rest, why: 'the connection to the engine went away' });
                    going = false;
                    break;
                } else {
                    for (const [at, op] of group.entries()) {
                        if (!(await one(`song ${op}`, index + at))) {
                            going = false;
                            break;
                        }
                    }
                    if (!going) break;
                }
                index += group.length;
            }
            if (!going) break;
            index = end;
        }
        item.lines = applied;
        item.taken?.push(...applied);
        return { ok: true, undo, reasons: [] as string[] };
    };

    /** Whether the last `setInput` could not be sent (its group's inside not read): a press for it is not sent either. */
    let editLost = false;

    const enqueue = (item: Omit<Item, 'batch'> & { batch?: Batch | null }) => {
        if (detached) {
            item.after?.(false);
            item.answered?.({ ok: false, undo: [], reasons: ['the patch was let go before the edit was asked for'], gone: true }, []);
            return;
        }
        if (item.record || item.aside || item.history) settleKnobs(binding);
        const owner = item.record ? (item.batch !== undefined ? item.batch : batch) : null;
        const last = queue[queue.length - 1];
        if (item.key && last && !last.started && last.key === item.key && last.batch === owner && last.record === item.record) {
            last.build = item.build;
            last.positions = item.positions;
            last.sets = item.sets;
            last.quickSet = Boolean(last.quickSet && item.quickSet);
        } else {
            if (owner) owner.pending++;
            queue.push({ ...item, batch: owner });
        }
        schedule(quickHintOf({ ...item, batch: owner }));
        void pump();
    };

    const refuse = (text: string, node?: string) => {
        notice({ level: 'refused', text, ...(node ? { node } : {}) });
    };

    // ---- history ---------------------------------------------------------------

    /*
     * Undo and redo wait for every edit still to be recorded. An edit is
     * recorded when the engine answers it, at the history's cursor then: an
     * undo that moved the cursor first would have that edit cut the entry it
     * undid out of the history, while its inverse still ran after the edit.
     */
    const historyActions = { undo: useHistoryStore.getState().undo, redo: useHistoryStore.getState().redo };
    /** A move asked for: undo or redo the step at the cursor, or take back one step only while it is the newest (`takeBackStep`). */
    type Move = 'undo' | 'redo' | { only: HistoryEntry; done: (taken: boolean) => void };
    const waitingMoves: Move[] = [];
    /** The first of them goes on with a deed of several steps, of which the one before was moved. */
    let goingOn = false;
    /** Tell every `takeBackStep` among `moves` that its step was not taken back. */
    const notTaken = (moves: readonly Move[]) => {
        for (const move of moves) if (typeof move !== 'string') move.done(false);
    };
    // An undo or redo also waits for the one before it to be answered: it is
    // checked against the patch that one leaves.
    const recordPending = () => batch !== null || queue.some((item) => item.record || item.history);
    /** The step being handed to the history's drivers, so the driver knows which entry it applies. */
    let moving: { entry: HistoryEntry; move: 'undo' | 'redo'; under: ReadonlySet<object>; done?: (taken: boolean) => void } | null = null;
    /*
     * A step that touched the kinds or an inside waits for them to be read
     * again when more was told of them since (its own last step, often): once,
     * so that a read that never comes holds nothing up.
     */
    let readFirst = false;
    /** The same for the song's edits: a song that begins or a track that goes may still be changing the patch, and what is moved meanwhile does not hold, or cannot be moved back. */
    let songFirst = false;
    const readBeforeMoving = (reads: string[]) => {
        readingFirst = true;
        readFirst = true;
        void Promise.all(reads.map((what) => (what.startsWith('inside ') ? session.readInside(what.slice('inside '.length)) : what === 'song' ? session.loadSong() : session.loadKinds())))
            .catch(() => undefined)
            .then(settleNoted)
            .finally(() => {
                readingFirst = false;
                if (detached) return;
                moveHistoryWhenRecorded();
                schedule();
            });
    };
    const moveHistoryWhenRecorded = () => {
        while (waitingMoves.length && !recordPending() && !readingFirst) {
            const next = waitingMoves[0]!;
            const only = typeof next === 'string' ? null : next;
            const move = only ? 'undo' : (next as 'undo' | 'redo');
            const history = useHistoryStore.getState();
            const entry = history.open ? undefined : history.entries[move === 'undo' ? history.cursor - 1 : history.cursor];
            const verbs = entry ? coreVerbs(move === 'undo' ? entry.inverse : entry.verbs) : [];
            // A step to take back that is no longer the newest (another step came after it, and it stays), or
            // that holds nothing of the patch's to ask the engine for: left as it is.
            if (only && (entry !== only.only || !verbs.length)) {
                waitingMoves.shift();
                only.done(false);
                continue;
            }
            if (verbs.length && !songFirst && songEditsWait()) {
                readingFirst = true;
                songFirst = true;
                void songEditsSent().finally(() => {
                    readingFirst = false;
                    if (detached) return;
                    moveHistoryWhenRecorded();
                    schedule();
                });
                return;
            }
            const reads = readFirst ? [] : verbs.flatMap((verb) => {
                const noted = expected.get(verb);
                return noted ? unreadSince(guardModel(), noted) : [];
            });
            if (reads.length) {
                readBeforeMoving(reads);
                return;
            }
            waitingMoves.shift();
            goingOn = false;
            readFirst = false;
            songFirst = false;
            /** The steps of before the song began: they hold on the patch without it, and are moved there (`underSong.ts`). */
            const under = new Set<object>();
            for (const verb of verbs) {
                const noted = expected.get(verb);
                const before = noted && beforeSong.get(noted);
                const changed = noted ? changedSince(guardModel(), noted) : null;
                if (!changed && !before) continue;
                const song = movesUnderSong(verb.lines) && useArrangementStore.getState().arrangement;
                const patch = song ? withoutSong(session, song, followedNames()) : null;
                if (patch && !changedSince({ ...guardModel(), patch }, before ?? noted!)) {
                    under.add(verb);
                    continue;
                }
                if (!changed) continue;
                // Refused, and the presses queued behind it with it: the history stays where it is.
                only?.done(false);
                notTaken(waitingMoves.splice(0));
                const why = changed.unread
                    ? 'could not be read from the engine to check that nobody changed it since'
                    : 'was changed elsewhere since (another page, an agent or the file)';
                notice({
                    level: 'conflict',
                    text: `${move === 'undo' ? 'Not undone' : 'Not redone'}: ${describeThing(changed.thing)} ${why}. ${move === 'undo' ? 'Undo' : 'Redo'} stops here ${changed.unread ? 'until it can be read' : 'so that change stays'}.`,
                });
                return;
            }
            moving = entry ? { entry, move, under, ...(only ? { done: only.done } : {}) } : null;
            try {
                historyActions[move]();
            } finally {
                moving = null;
            }
            const { entries, cursor } = useHistoryStore.getState();
            if (!only && sameDeed(entry, entries[move === 'undo' ? cursor - 1 : cursor]) && entries[move === 'undo' ? cursor : cursor - 1] === entry) {
                waitingMoves.unshift(move);
                goingOn = true;
            }
        }
    };
    /** An undo or redo was answered: what the step back expects is noted, or a refused one leaves the history as it was. */
    const moved = (step: { entry: HistoryEntry; move: 'undo' | 'redo'; done?: (taken: boolean) => void } | null, result: CoreEditResult, noted: Map<string, string> | undefined) => {
        if (!step) return;
        if (detached) return step.done?.(false);
        const { entry, move } = step;
        if (result.ok) {
            expect(move === 'undo' ? entry.verbs : entry.inverse, noted ?? new Map());
            const plugin = move === 'undo' && pluginSteps.get(entry);
            if (plugin) {
                const { entries, cursor } = useHistoryStore.getState();
                const at = entries.indexOf(entry);
                for (const line of linesOf(entry.inverse)) if (plugin.bare.has(aimOf(line))) passOver(line, [], false, entries.slice(0, Math.max(at, 0)));
                // Nobody has what it left: done again it would be half of it.
                if (plugin.owes && at >= 0 && cursor === at) useHistoryStore.setState({ entries: entries.slice(0, at) });
            }
            if (step.done) {
                // Taken back for good: it is no step to redo.
                const history = useHistoryStore.getState();
                const at = history.entries.indexOf(entry);
                if (at >= 0 && at === history.cursor) {
                    useHistoryStore.setState({ entries: history.entries.filter((e) => e !== entry), ...(history.cleanCursor > at ? { cleanCursor: -1 } : {}) });
                }
                step.done(true);
            }
            return;
        }
        step.done?.(false);
        if (goingOn) waitingMoves.shift();
        goingOn = false;
        // The connection went away part way: nobody can say what the patch holds.
        if (result.unknown) return;
        const history = useHistoryStore.getState();
        const at = history.entries.indexOf(entry);
        if (at < 0) return;
        if (move === 'undo' && history.cursor === at) useHistoryStore.setState({ cursor: at + 1 });
        if (move === 'redo' && history.cursor === at + 1) useHistoryStore.setState({ cursor: at });
    };
    const moveHistory = (move: 'undo' | 'redo') => {
        if (detached) return;
        // A take that is being recorded is the newest thing done, though it is no step yet.
        if (move === 'undo' && loopers.stopTake()) return;
        waitingMoves.push(move);
        moveHistoryWhenRecorded();
    };
    useHistoryStore.setState({ undo: () => moveHistory('undo'), redo: () => moveHistory('redo') });

    /** The cards that were not `there` before are in the hand: the next key is about them. */
    const chooseNew = (there: ReadonlySet<string>) => {
        const come = [...session.patch.nodes.keys()].filter((id) => !there.has(id));
        // What has no card leaves the choice as the cards are drawn (`reproject`).
        if (come.length && !detached) store.setState({ selectedNodeIds: new Set(come), selectedConnectionIds: new Set() });
    };

    const unregisterDriver = registerHistoryDriver((verbs) => {
        const step = moving;
        // One step may hold several edits: what each leaves is noted into one map, the step back's.
        const noted = new Map<string, string>();
        const asked = coreVerbs(verbs);
        let there: ReadonlySet<string> | undefined;
        // The keyboard may have gone on to what is taken away now, by itself: no step says where it was.
        const all = asked.flatMap(({ lines }) => lines);
        const handed = handedOn(session, all).slice(all.length);
        let open = asked.length;
        const answered = (result: CoreEditResult) => {
            if (result.ok && there) chooseNew(there);
            choosing = null;
            moved(step, result, noted);
            if (--open === 0 && result.ok && handed.length && !detached) void binding.applyEdit(() => handed, 'Play', { aside: true });
        };
        // The other way is what the engine says takes this back, not what was asked for once: what came to a
        // node since (its track's cables) went with it, and comes back with it. The last of them is the first back.
        const back = step ? coreVerbs(step.move === 'undo' ? step.entry.verbs : step.entry.inverse).reverse() : [];
        asked.forEach((verb, n) => {
            const { lines } = verb;
            const edit = { record: false, history: true, noted, label: step?.move === 'redo' ? 'Redo' : 'Undo' } as const;
            const arr = step?.under.has(verb) ? useArrangementStore.getState().arrangement : null;
            if (!arr) {
                // Cards that only stood elsewhere are there at once, and all together: the engine takes places one by one.
                const places = placesIn(lines, session.layout);
                for (const [id, at] of places) overlayOf('').positions.set(id, at);
                enqueue({
                    ...edit,
                    ...(places.size ? { positions: [...places.keys()].map((id) => entry('', id)) } : {}),
                    build: () => {
                        choosing = there ??= new Set(session.patch.nodes.keys());
                        return leftToDo(session.patch, mapsBack(session.patch, lines, back.length === asked.length ? back[n]!.lines : []));
                    },
                    answered: (result) => {
                        if (result.ok && back.length === asked.length) back[n]!.lines = result.undo;
                        answered(result);
                    },
                });
                return;
            }
            let left = session.patch;
            enqueue({
                ...edit, together: true,
                build: () => {
                    choosing = there ??= new Set(session.patch.nodes.keys());
                    const under = stepUnderSong(session, lines, arr, followedNames());
                    left = under.left;
                    return under.lines;
                },
                answered: (result) => {
                    // The step back is about the patch without the song too.
                    noted.clear();
                    for (const [thing, holds] of noteHolds({ ...guardModel(), patch: left }, touchedBy(lines))) noted.set(thing, holds);
                    answered(result);
                },
            });
        });
    });

    // ---- the store's intents ---------------------------------------------------

    /** Constants a level's lines set on one node, shown ahead of the engine. */
    const showSets = (level: string, lines: string[], id: string) => {
        const keys: string[] = [];
        for (const line of lines) {
            const op = safeOp(line);
            if (op?.op === 'set' && splitRef(op.ref)[0] === id) {
                overlayOf(level).sets.set(op.ref, op.value);
                keys.push(entry(level, op.ref));
            }
        }
        return keys;
    };

    /** The level a store id lives at and its own name there, or a refusal said already. */
    const where = (id: string): { level: Scope; local: string } | null => {
        const { holder, local } = splitStoreId(id);
        const level = scope(holder);
        if (!level) {
            refuse('the inside of this group is not read yet: try again in a moment');
            return null;
        }
        return { level, local };
    };
    const isPanel = (local: string) => local === PANEL_IN || local === PANEL_OUT;
    /** The kind whose inside a level is. */
    const kindOfLevel = (level: Scope) => (level.kind ? session.kinds.get(level.kind) : undefined);

    // ---- copies -----------------------------------------------------------------

    // A copy keeps the kind whose patch it came from (null: the top), not the
    // node it was seen in, which can be gone by the time it is pasted.
    let clip: (CoreClip & { from: string | null }) | null = null;
    let pastes = 0;
    /**
     * Lines that place, wire or delete a node, preceded, when the layout holds
     * no place yet for some nodes, by a place for each of those where it is
     * seen (`moveTo` in canvas.js). The page lays such nodes out along the
     * wires, so without this the rest would stand elsewhere the next time the
     * project is opened.
     */
    const keepPlaces = (level: Scope, lines: string[]): string[] => {
        if (!lines.some((line) => /^(layout node|wire|unwire|del) /.test(line))) return lines;
        // Those that go need none, and some edits place what they move themselves.
        const settled = new Set(lines.flatMap((line) => /^(?:del|layout node) (\S+)/.exec(line)?.[1] ?? []));
        const kept = moveLines(level.model, overlayOf(levelOf(level)), new Map()).filter((line) => !settled.has(line.split(' ', 3)[2]!));
        return [...kept, ...lines];
    };

    /** Write what a node's place keeps, `kept` made from it as it then is, and the instrument `as` that it is from then on. */
    const keep = (nodeId: string, label: string, record: boolean, kept: (level: Scope, local: string) => string, as?: Choice) => new Promise<CoreEditResult & { lines: string[] }>((resolve) => {
        const { holder, local } = splitStoreId(nodeId);
        enqueue({
            build: () => {
                const level = scope(holder);
                if (!level?.model.patch.nodes.has(local)) return [];
                const places = hasPlace(level.model, local) ? [] : moveLines(level.model, overlayOf(levelOf(level)), new Map());
                const other = as ? becomeLines(level.model, local, as) : [];
                if ('refused' in other) return [];
                return scopedLines(level.kind, [...other, ...places, `layout set ${local}.${kept(level, local)}`]);
            },
            record,
            batch: null,
            label,
            answered: (result, lines) => resolve({ ...result, lines }),
        });
    });

    /** Call a node by a name, which is the text of its place; by none, it is called what it is by itself. */
    const rename = (nodeId: string, name: string, record: boolean, as?: Choice) => keep(nodeId, as ? `Play ${as.name}` : 'Rename', record, () => `text ${quoteText(name)}`, as);

    /** Make a node another kind, by the lines `linesOf` has for it when its turn comes. */
    const swap = (nodeId: string, linesOf: (model: CoreModel, local: string) => string[] | Refusal, label: string) => {
        const { holder, local } = splitStoreId(nodeId);
        return new Promise<CoreEditResult>((resolve) => {
            // Refused here (no such node, a kind the engine does not have): said as refused, not as done.
            let refusedHere: string | null = null;
            const build = () => {
                const level = scope(holder);
                if (!level) {
                    refusedHere = `there is no node '${nodeId}'`;
                    return [];
                }
                const lines = linesOf(level.model, local);
                if ('refused' in lines) refusedHere = lines.refused;
                return 'refused' in lines ? [] : scopedLines(level.kind, lines);
            };
            enqueue({ build, record: true, label, node: nodeId, answered: (result) => resolve(refusedHere === null ? result : { ok: false, undo: [], reasons: [refusedHere] }) });
        });
    };

    /** Choose a row of the computer's keyboard for a `keys.in`, or leave it out (`keysModes.rowsOf`). */
    const turnRow = (nodeId: string, row: number) => keep(nodeId, 'Rows', true, (level, local) => `rows ${rowsWith(rowsOf(level, local), row)}`);

    /** Make a copy again, moved, as one edit and one undo step; the copies are chosen. */
    const again = (from: CoreClip & { from?: string | null }, holder: string | null, dx: number, dy: number, label: string, heard = false) => {
        let names = new Map<string, string>();
        let prefix = '';
        enqueue({
            build: () => {
                const level = scope(holder);
                if (!level) return [];
                prefix = level.prefix;
                // The same patch only where the copy came from, or inside another node of the same kind.
                const sameLevel = from.from === undefined || from.from === level.kind;
                const made = againLines(level.model, from, dx, dy, reservedOf(levelOf(level)), sameLevel);
                names = made.names;
                const claimed = new Set([...reservedOf(levelOf(level)), ...names.values()]);
                const beside = heard ? heardToo({ ...level.model, patch: patchAfter(level.model.patch, made.lines) }, claimed, names) : [];
                return scopedLines(level.kind, keepPlaces(level, [...made.lines, ...beside]));
            },
            record: true,
            label,
            after: (ok) => {
                if (ok) store.setState({ selectedNodeIds: new Set([...names.values()].map((name) => `${prefix}${name}`)), selectedConnectionIds: new Set() });
            },
        });
    };
    const STEP = 24;

    const moveNodes = (positions: Map<string, Position>, options?: { record?: boolean }) => {
        const byLevel = new Map<string, { level: Scope; wanted: Map<string, Position> }>();
        let panelMoved = false;
        for (const [id, at] of positions) {
            const { holder, local } = splitStoreId(id);
            if (isPanel(local)) {
                panels.set(id, { ...at });
                panelMoved = true;
                continue;
            }
            const level = scope(holder);
            if (!level) continue;
            const key = levelOf(level);
            let found = byLevel.get(key);
            if (!found) byLevel.set(key, (found = { level, wanted: new Map() }));
            found.wanted.set(local, { ...at });
        }
        if (panelMoved) schedule();
        for (const [key, { level, wanted }] of byLevel) {
            const shown = overlayOf(key);
            for (const [id, at] of wanted) shown.positions.set(id, at);
            const kind = level.kind;
            enqueue({
                build: () => {
                    const now = scope(level.holder);
                    return now ? scopedLines(kind, moveLines(now.model, shown, wanted)) : [];
                },
                record: options?.record !== false,
                key: `move:${key}:${[...wanted.keys()].sort().join(',')}`,
                positions: [...wanted.keys()].map((id) => entry(key, id)),
                label: 'Move',
            });
        }
    };

    /** Lines that delete nodes and cables at one level, the ports leading to them let go of first. */
    const deleteAt = (holder: string | null, nodeIds: string[], cables: string[]): string[] => {
        const level = scope(holder);
        if (!level) return [];
        const nodes = nodeIds.filter((id) => !isPanel(id));
        const leads = cables.map(parseLeadConnection).filter((lead) => lead !== null);
        const wires = cables.filter((id) => !parseLeadConnection(id));
        const kind = kindOfLevel(level);
        const lines: string[] = [];
        if (kind) {
            const gone = new Set(nodes);
            lines.push(...dropLeadLines(model(), session.insides, kind, (side, port, lead) =>
                gone.has(splitRef(lead)[0]) || leads.some((l) => l.side === side && l.port === port && (side === 'out' || l.lead === lead))));
        }
        return [...lines, ...scopedLines(level.kind, keepPlaces(level, handedOn(level.model, [...closedLines(level.model, new Set(nodes), new Set(wires)), ...deleteLines(level.model, nodes, wires)])))];
    };

    /** Store ids grouped by the holder they are inside. */
    const byHolder = (ids: Iterable<string>) => {
        const found = new Map<string | null, string[]>();
        for (const id of ids) {
            const lead = parseLeadConnection(id);
            const { holder, local } = lead ? { holder: lead.holder, local: id.slice(lead.holder.length + 1) } : splitStoreId(id);
            const list = found.get(holder) ?? [];
            list.push(lead ? id : local);
            found.set(holder, list);
        }
        return found;
    };

    const replacement: Replaced = {
        addNode: (_type: 'container', position: Position, parentId: string | null = null) => {
            const level = scope(parentId);
            if (!level) {
                refuse('the inside of this group is not read yet: try again in a moment');
                return '';
            }
            // An empty group, made a kind of its own.
            if (level.kind !== null) {
                refuse('a new group is made at the top of the patch: inside a group, add one that exists from the Groups menu');
                return '';
            }
            const kind = freeGroupKind(session.kinds, reservedKinds);
            const id = freeName(level.model, 'group', reserved);
            reservedKinds.add(kind);
            reserved.add(id);
            enqueue({ build: () => [`group ${kind} ${id}`, `layout node ${id} place x=${Math.round(position.x)} y=${Math.round(position.y)}`], record: true, label: 'Add Empty Node' });
            return id;
        },
        moveNodes,
        updateNodeData: (nodeId, data, options) => {
            const found = where(nodeId);
            if (!found) return;
            const { level, local } = found;
            if (isPanel(local)) return;
            const key = levelOf(level);
            const fields = { ...(data as Record<string, unknown>) };
            const node = level.model.patch.nodes.get(local);
            if (typeof fields.displayName === 'string' && node) {
                void rename(nodeId, fields.displayName.trim(), options?.record !== false);
                delete fields.displayName;
                if (!Object.keys(fields).length) return;
            }
            // One that is on the front of the group around it is turned there, or it would not be heard.
            for (const [input, value] of Object.entries(fields)) {
                const front = frontOf(model(), session.insides, nodeId, input);
                if (!front) continue;
                store.getState().updateNodeData(front.node, { [front.port]: value }, options);
                delete fields[input];
            }
            if (!Object.keys(fields).length) return;
            const shown = overlayOf(key);
            // A dial that a fader holds or listens to sets the fader (`morph.ts`), from where the fader is now.
            const { listening } = useListening.getState();
            const ear = listening && options?.record !== false && splitStoreId(listening.node).holder === level.holder ? { ...listening, node: splitStoreId(listening.node).local } : null;
            const faderAt = (now: Scope) => (fader: string) => Number(hub.get(`${now.prefix}${fader}.now`) ?? numberOf(now.model, undefined, fader, 'at'));
            const held = asHeld(level.model, local, faderAt(level));
            const asked = dataLines(held, shown, local, fields);
            if ('refused' in asked) {
                refuse(asked.refused, nodeId);
                return;
            }
            if (Object.keys(asked.ui).length) {
                shown.ui.set(local, { ...shown.ui.get(local), ...asked.ui });
                schedule();
            }
            if (!asked.lines.length) return;
            // One that joins a fader goes there, and is not the song's to keep.
            if (!ear) dialTurned(nodeId, fields, store.getState().nodes.get(nodeId)?.data ?? {});
            const sets = showSets(key, asked.lines, local);
            // What a fader holds shows what the fader gives: that comes back from the engine.
            const going = () => queue.some((item) => sets.some((set) => item.sets?.includes(set)));
            for (const [port, value] of Object.entries(fields)) {
                const from = level.model.patch.wires.get(holdOf(level.model.patch, `${local}.${port}`));
                if (typeof value === 'number' && morphAt(level.model, from)) hub.turned(`${level.prefix}${from}`, value, going);
            }
            const swap = asked.lines.some((line) => line.startsWith('kind '));
            // Made again when its turn comes, against the patch without what this
            // screen shows ahead of the engine, so nothing is skipped as "unchanged".
            const build = () => {
                const now = scope(level.holder);
                if (!now) return [];
                const wanted = dataLines(asHeld(now.model, local, faderAt(now)), { ...shown, sets: new Map() }, local, fields);
                const lines = 'refused' in wanted ? [] : morphLines(now.model, wanted.lines, ear, faderAt(now));
                if (!('refused' in lines)) return scopedLines(now.kind, lines);
                refuse(lines.refused, nodeId);
                return [];
            };
            enqueue({
                build,
                record: options?.record !== false,
                ...(swap ? {} : { key: `set:${key}:${local}:${sets.sort().join(',')}` }),
                sets,
                quickSet: !swap && !ear && key === '' && asked.lines.every((line) => line.startsWith('set ')),
                together: ear !== null,
                label: swap ? 'Change node' : 'Set value',
            });
        },
        renamePort: (nodeId: string, portId: string, name: string) => {
            const { holder, local } = splitStoreId(nodeId);
            const level = isPanel(local) ? scope(holder) : null;
            const kind = level ? kindOfLevel(level) : undefined;
            if (!kind) return refuse('ports are named by their kind on the core');
            const side = local === PANEL_IN ? 'in' : 'out';
            const cannot = () => refuse(`'${name}' cannot name a port here: a port's name is one word of letters, digits, _ and -, not taken by another port`, nodeId);
            if (!renamePortLines(model(), session.insides, kind, side, portId, name)) return cannot();
            // Built when its turn comes: an edit queued before it (a value set
            // on the port, a lead moved) is then in what the lines keep.
            enqueue({
                build: () => {
                    const now = scope(holder);
                    const still = now ? kindOfLevel(now) : undefined;
                    const lines = still ? renamePortLines(model(), session.insides, still, side, portId, name) : null;
                    if (!lines) cannot();
                    return lines ?? [];
                },
                record: true,
                label: 'Rename port',
            });
        },
        updateNodeType: (nodeId: string, type: NodeType) => {
            const found = where(nodeId);
            if (!found) return;
            const lines = typeSwapLines(found.level.model, found.local, type);
            if ('refused' in lines) return refuse(lines.refused, nodeId);
            enqueue({ build: () => scopedLines(found.level.kind, lines), record: true, label: 'Change node' });
        },
        addConnection: (sourceNodeId, sourcePortId, targetNodeId, targetPortId, replacingConnectionId) => {
            const source = splitStoreId(sourceNodeId);
            const target = splitStoreId(targetNodeId);
            if (source.holder !== target.holder) {
                refuse('a cable joins two nodes at one level');
                return null;
            }
            const holder = source.holder;
            const output = corePortName(sourcePortId);
            const prefix = holder === null ? '' : `${holder}/`;
            const socket = `${target.local}.${targetPortId}`;
            const patch = scope(holder)?.model.patch;
            const to = patch ? throughTrack(patch, socket) : socket;
            const from = patch ? afterStrip(patch, `${source.local}.${output}`) : `${source.local}.${output}`;
            if (target.local === PANEL_IN || source.local === PANEL_OUT) {
                refuse('the Inputs panel hands signals in, the Outputs panel takes them out: drag from Inputs, or to Outputs');
                return null;
            }
            /** The cable's lines, once the one it takes the place of (`moved`) is pulled out. */
            const cable = (level: Scope, moved?: string): { lines: string[]; end?: string } | { refused: string } => {
                const { patch } = level.model;
                const pulled = moved && patch.wires.has(moved) ? [`unwire ${moved}`] : [];
                pulled.push(...tidyLines(patch, pulled));
                const taken = new Set([...reservedOf(levelOf(level)), ...patch.nodes.keys()]);
                // A control of a device brings the range of what it now turns along with its cable.
                const control = controlWire(level.model, controlsOf(level.model, source.local), useDevices.getState().first[sourceNodeId] ?? -1, from, to);
                // And one of a fader between two moods what that holds.
                const wire = control.from === from && !control.lines.length ? morphWire({ ...level.model, patch: patchAfter(patch, pulled) }, from, to) : control;
                if ('refused' in wire) return wire;
                const joined = connectLines({ ...level.model, patch: patchAfter(patch, pulled) }, wire.from, to, taken);
                // A wave moved to another dial swings that as far as it did this one.
                if (moved && patch.wires.get(moved) === wire.from) joined.push(...swingsOn(patch, moved, joined));
                // Where the cable's own wire ends: in the socket, or in what adds it to those that are there.
                const end = joined.map((line) => line.split(' -> ')).find(([start]) => start === `wire ${wire.from}`)?.[1];
                return { lines: [...pulled, ...wire.lines, ...joined], end };
            };
            const build = () => {
                const level = scope(holder);
                if (!level) return [];
                const kind = kindOfLevel(level);
                const before: string[] = [];
                const replaced = replacingConnectionId ? parseLeadConnection(replacingConnectionId) : null;
                // A lead's end moved and the port kept: the port is written again
                // in place, so nothing outside lets go of it.
                const samePort = replaced
                    && ((replaced.side === 'in' && source.local === PANEL_IN && sourcePortId === replaced.port)
                        || (replaced.side === 'out' && target.local === PANEL_OUT && targetPortId === replaced.port));
                if (replacingConnectionId && kind && replaced && !samePort) {
                    before.push(...dropLeadLines(model(), session.insides, kind, (side, port, lead) => side === replaced.side && port === replaced.port && (side === 'out' || lead === replaced.lead)));
                }
                if (source.local === PANEL_IN || target.local === PANEL_OUT) {
                    if (!kind) return [];
                    const lines = source.local === PANEL_IN
                        ? leadInLines(level, kind, sourcePortId, to, samePort ? replaced.lead : undefined)
                        : leadOutLines(level, kind, targetPortId, `${source.local}.${output}`);
                    if ('refused' in lines) {
                        refuse(lines.refused, targetNodeId);
                        return [];
                    }
                    // A wire inside whose end was moved onto a panel: it goes, after the lead is made.
                    const after: string[] = [];
                    if (replacingConnectionId && !replaced) {
                        const local = replacingConnectionId.slice(prefix.length);
                        if (local !== to && level.model.patch.wires.has(local)) after.push(`inside ${kind.id} unwire ${local}`);
                    }
                    return [...before, ...lines, ...after];
                }
                const asked = cable(level, replaced ? undefined : replacingConnectionId?.slice(prefix.length));
                if ('refused' in asked) {
                    refuse(asked.refused, sourceNodeId);
                    return [];
                }
                // An input listens to one thing: a port of the group leading to it lets go of it.
                if (kind) before.push(...dropLeadLines(model(), session.insides, kind, (side, _port, lead) => side === 'in' && lead === to));
                return [...before, ...scopedLines(level.kind, keepPlaces(level, asked.lines))];
            };
            const level = scope(holder);
            const now = level && cable(level, replacingConnectionId?.slice(prefix.length));
            if (now && 'refused' in now) {
                refuse(now.refused, sourceNodeId);
                return null;
            }
            const end = now?.end;
            enqueue({ build, record: true, label: 'Connect' });
            if (source.local === PANEL_IN) return leadConnectionId(prefix, 'in', sourcePortId, to);
            if (target.local === PANEL_OUT) return leadConnectionId(prefix, 'out', targetPortId);
            return `${prefix}${end ?? to}`;
        },
        reconnectConnection: (connectionId, sourceNodeId, sourcePortId, targetNodeId, targetPortId) => {
            return replacement.addConnection(sourceNodeId, sourcePortId, targetNodeId, targetPortId, connectionId);
        },
        removeConnection: (connectionId: string) => {
            for (const [holder, cables] of byHolder([connectionId])) enqueue({ build: () => deleteAt(holder, [], cables), record: true, label: 'Disconnect' });
        },
        deleteSelected: () => {
            const state = store.getState();
            const nodes = [...state.selectedNodeIds];
            const inputs = [...state.selectedConnectionIds];
            const panel = nodes.find((id) => isPanel(splitStoreId(id).local));
            if (panel) refuse(`This ${splitStoreId(panel).local === PANEL_IN ? 'inputs' : 'outputs'} panel cannot be removed.`, panel);
            store.setState({ selectedNodeIds: new Set(), selectedConnectionIds: new Set() });
            // A track goes with its card, of a sound or of the instrument it plays: the song takes both out.
            const tracks = takeOutTracks(session.patch, nodes);
            const nodesBy = byHolder(nodes.filter((id) => !tracks.has(id)));
            const cablesBy = byHolder(inputs);
            const holders = new Set([...nodesBy.keys(), ...cablesBy.keys()]);
            if (holders.size) enqueue({ build: () => [...holders].flatMap((holder) => deleteAt(holder, nodesBy.get(holder) ?? [], cablesBy.get(holder) ?? [])), record: true, label: 'Delete' });
        },
        copySelected: () => {
            const chosen = [...store.getState().selectedNodeIds];
            const holder = chosen.length ? splitStoreId(chosen[0]!).holder : null;
            const level = scope(holder);
            if (!level) return;
            // A track is the song's: a second one is made there (`doubleTracks`).
            const local = chosen.filter((id) => splitStoreId(id).holder === holder).map((id) => splitStoreId(id).local).filter((id) => !isPanel(id) && level.model.patch.nodes.get(id)?.kind !== TRACK_KIND);
            const taken = takeCopy(level.model, overlayOf(levelOf(level)), local);
            if (!taken) return;
            clip = { ...taken, from: level.kind };
            pastes = 0;
        },
        pasteClipboard: (position) => {
            if (!clip) return;
            // At the point asked for, by the copy's top left; else a step further each time.
            pastes++;
            const [dx, dy] = position ? [position.x - clip.corner.x, position.y - clip.corner.y] : [STEP * pastes, STEP * pastes];
            again(clip, viewed(), dx, dy, 'Paste');
        },
        duplicateSelected: () => {
            const chosen = [...store.getState().selectedNodeIds];
            doubleTracks(chosen);
            const holder = chosen.length ? splitStoreId(chosen[0]!).holder : null;
            const level = scope(holder);
            if (!level) return;
            const local = chosen.filter((id) => splitStoreId(id).holder === holder).map((id) => splitStoreId(id).local).filter((id) => !isPanel(id) && level.model.patch.nodes.get(id)?.kind !== TRACK_KIND);
            const taken = takeCopy(level.model, overlayOf(levelOf(level)), local);
            if (!taken) return;
            if (local.length === 1 && copyBehind(level.model, new Set(), local[0]!)) {
                void addPlanned((model, claimed) => copyBehind(model, claimed, local[0]!), holder, 'Duplicate').then((id) => {
                    if (id && !detached) store.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
                });
                return;
            }
            // Under the originals, with all that is chosen as it stands. The one that is open closes for its copy.
            const all = [...cardsAt(holder)].map(([id, box]) => {
                const kind = chosen.includes(id) && level.model.patch.nodes.get(splitStoreId(id).local)?.kind;
                return { id, ...box, ...(kind ? restingSize(level.model, kind) : {}) };
            });
            const cards = all.filter(({ id }) => chosen.includes(id));
            const [x, y] = [Math.min(...cards.map((card) => card.x)), Math.min(...cards.map((card) => card.y))];
            const size = { width: Math.max(...cards.map((card) => card.x + card.width)) - x, height: Math.max(...cards.map((card) => card.y + card.height)) - y };
            const at = freePlace({ x, y: y + size.height + BELOW }, size, all);
            again(taken, holder, at.x - x, at.y - y, 'Duplicate', true);
            stepBackFor({ ...at, ...size });
        },
        beginGesture: () => {
            depth++;
            if (!batch) batch = { doLines: [], undoLines: [], pending: 0, open: true, noted: new Map() };
        },
        endGesture: () => {
            if (depth === 0) return;
            depth--;
            if (depth > 0 || !batch) return;
            const closing = batch;
            closing.open = false;
            batch = null;
            finishBatch(closing);
            moveHistoryWhenRecorded();
        },
    };
    store.setState(replacement as Partial<GraphState>);
    if (session.status === 'live') {
        registerKinds();
        schedule();
    }
    if (app) void Promise.all([offeredPlugins(app), pluginFiles(app), readOurs(app)]).then(([offered, there]) => {
        if (detached) return;
        useMorePlugins.setState({ offered });
        files = there;
        registerKinds();
    });

    const hub = new CoreValueHub(session);
    const loopers = attachLooperTakes(session, hub, (build, label, options) => binding.applyEdit(build, label, options));
    const lookOff = useLook.subscribe(() => { isStale(); reproject(true); });
    const binding: CoreGraphBinding = {
        session,
        model,
        hub,
        stats,
        async addKind(kind, position, sets = new Map(), constants = new Map(), called = kind) {
            if (!session.kinds.has(kind)) {
                refuse(`the engine does not know the kind '${kind}'`);
                return null;
            }
            // At the level the canvas shows.
            const holder = viewed();
            const level = scope(holder);
            if (!level) {
                refuse('the inside of this group is not read yet: try again in a moment');
                return null;
            }
            if (level.kind === kind) {
                refuse(`a group cannot hold a node of itself (${kind})`);
                return null;
            }
            const claimed = reservedOf(levelOf(level));
            const { id, lines } = addNodeLines(level.model, kind, position, sets, claimed, undefined, called);
            for (const [port, constant] of constants) lines[0] += ` ${port}=${constant}`;
            claimed.add(id);
            bring(kind);
            // A keyboard's number is the lowest free one when its edit is asked
            // for, past any added before the engine answered (`keysModes.ts`).
            const numbered = (): string[] => {
                if (kind !== KEYS_KIND) return lines;
                const fresh = scope(holder)?.model ?? level.model;
                return lines.map((line) => (line.startsWith(`layout node ${id} place `) ? line.replace(/ key=\d+$/, ` key=${newKeysMode(fresh, useCoreKeys.getState().modes.values())}`) : line));
            };
            enqueue({ build: () => scopedLines(level.kind, keepPlaces(level, numbered())), record: true, label: `Add ${kind}` });
            await this.idle();
            // A detach lets go of everyone waiting: what they waited for is no longer this binding's to hand out.
            return !detached && scope(holder)?.model.patch.nodes.has(id) ? `${level.prefix}${id}` : null;
        },
        addWanted: addAndChoose,
        async shareKeys(parts, label) {
            const taken = await addPlanned((model, claimed) => sharedLines(model, claimed, parts), viewed(), label);
            for (const { on } of parts) if (typeof on !== 'string') bring(on.kind);
            return taken !== null;
        },
        changedByPlugin(lines, undo) {
            for (const line of lines) {
                passOver(line, undo);
                alone(line);
            }
        },
        recordPluginStep({ lines, undo, bare, owes, label }, onto, also) {
            const into = onto && useHistoryStore.getState().takeOut(onto) ? onto : undefined;
            const had = into && pluginSteps.get(into);
            const history = useHistoryStore.getState();
            const called = label ?? into?.label ?? 'Change the plugin';
            history.begin(called, into?.scope ?? 'graph');
            const beyond = (verbs: readonly EditVerb[] = []) => verbs.filter(({ domain }) => domain !== 'core');
            if (into) history.record(beyond(into.verbs), beyond(into.inverse), called, into.scope);
            recordEntry(lastPerInput([...linesOf(into?.verbs), ...lines]), lastPerInput([...undo, ...linesOf(into?.inverse)]), called, undefined, true);
            also?.();
            history.commit();
            const { entries, cursor } = useHistoryStore.getState();
            const entry = entries[cursor - 1]!;
            // What the step it goes into gave first is not bare for being given again.
            const given = new Set(linesOf(into?.inverse).map(aimOf));
            pluginSteps.set(entry, { bare: new Set([...(had?.bare ?? []), ...bare.filter((ref) => !given.has(ref))]), owes: owes || !!had?.owes });
            return entry;
        },
        takeBack(undo) {
            enqueue({ build: () => [...undo], record: false, label: 'Undo' });
        },
        pluginStateNamed(line, was, step) {
            passOver(line, [], false, stepsOn(line), (noted) => !was || expects(noted, line, was.value));
            const plugin = step && pluginSteps.get(step);
            if (plugin) plugin.owes = false;
            alone(line);
        },
        onPluginAlone(listener) {
            aloneListeners.add(listener);
            return () => aloneListeners.delete(listener);
        },
        byPlugin: (entry) => entry.verbs.some((verb) => pluginVerbs.has(verb)),
        async insertKind(kind, wire, position, sets = new Map(), called = kind) {
            // A wire at the level it is on: `g/lp.audio` is the wire into lp.audio inside g.
            const lead = parseLeadConnection(wire);
            const { holder, local } = splitStoreId(wire);
            const level = lead ? null : scope(holder);
            const spec = session.kinds.get(kind);
            const from = level?.model.patch.wires.get(local);
            const input = spec?.in.find((port) => port.flow === 'stream');
            const output = spec?.out.find((port) => port.flow === 'stream');
            if (!spec || !level || !from || !input || !output) {
                refuse(!spec ? `the engine does not know the kind '${kind}'`
                    : lead ? 'a node is not put on a cable from or to a group\'s panel: put it on a wire between two nodes'
                    : !level ? 'the inside of this group is not read yet: try again in a moment'
                    : !from ? `there is no wire into ${wire}`
                    : `${kind} has no sound input and output to put on a wire`);
                return null;
            }
            if (level.kind === kind) {
                refuse(`a group cannot hold a node of itself (${kind})`);
                return null;
            }
            const claimed = reservedOf(levelOf(level));
            const { id, lines } = addNodeLines(level.model, kind, position, sets, claimed, undefined, called);
            claimed.add(id);
            bring(kind);
            enqueue({
                // The wire's source as it is when this edit is made: an insert
                // queued before it may have put a node on the wire already, and
                // this one then goes after that node, not around it.
                build: () => {
                    const now = scope(holder);
                    const was = now?.model.patch.wires.get(local);
                    if (!now || !was) {
                        claimed.delete(id);
                        refuse(`there is no wire into ${wire} any more`);
                        return [];
                    }
                    // Between the two cards the wire joins, which make room, unless a place was asked for.
                    const ends = position ? null : cardsOn(now.model.patch, local);
                    const room = ends && roomOnCable(new Map([...cardsAt(holder)].map(([card, box]) => [card.slice(now.prefix.length), box])), ...ends, restingSize(now.model, kind));
                    const places = room ? [...moveLines(now.model, overlayOf(levelOf(now)), room.moved), `layout node ${id} place x=${Math.round(room.at.x)} y=${Math.round(room.at.y)}`] : [];
                    const edit = [...lines, ...places, `wire ${was} -> ${id}.${input.name}`, `unwire ${local}`, `wire ${id}.${output.name} -> ${local}`];
                    return scopedLines(now.kind, room ? edit : keepPlaces(now, edit));
                },
                record: true,
                label: `Insert ${kind}`,
            });
            await this.idle();
            return !detached && scope(holder)?.model.patch.nodes.has(id) ? `${level.prefix}${id}` : null;
        },
        expectAgain(entry, lines, after, now) {
            expect(entry.inverse, noteAfter(guardModel(), touchedBy(lines), after, now));
        },
        busy: () => running || queue.length > 0 || batch !== null,
        idle() {
            return new Promise((resolve) => {
                idleWaiters.push(resolve);
                schedule();
            });
        },
        setInput(nodeId, port, constant, label = 'Set input', more = {}) {
            const { holder, local } = splitStoreId(nodeId);
            return new Promise<boolean>((resolve) => {
                // Inside a group only when that inside is there: never the root's node of that name.
                let lost = false;
                const build = () => {
                    const level = scope(holder);
                    editLost = !level;
                    if (!level) {
                        lost = true;
                        refuse('the inside of this group is not read yet: try again in a moment', nodeId);
                        return [];
                    }
                    const line = (input: string, value: string | null) => (value === null ? `unset ${local}.${input}` : `set ${local}.${input} ${value}`);
                    return scopedLines(level.kind, [line(port, constant), ...Object.entries(more).map(([input, value]) => line(input, value))]);
                };
                // Several inputs of one node land together: a job sees one change, not one per input.
                enqueue({ build, record: true, label, together: Object.keys(more).length > 0, after: (ok) => resolve(ok && !lost) });
            });
        },
        press(nodeId, afterEdit = false) {
            return new Promise<CoreAnswer>((resolve) => {
                let sent = false;
                const send = () => {
                    sent = true;
                    // The edit it is for never left: nothing to confirm.
                    if (afterEdit && editLost) {
                        resolve({ ok: false, lines: [], reasons: ['the edit before it was not sent: nothing was made'] });
                        return;
                    }
                    void session.request(afterEdit ? `make ${nodeId} if-ok` : `make ${nodeId}`).then(resolve);
                };
                // Every edit asked before is on its way already (the one running sent all its lines): the press follows it at once.
                const head = queue[0];
                const allSent = !head || (queue.length === 1 && head.started === true && !head.each && ((head.lines?.length ?? 0) <= 1 || head.together === true));
                if (allSent) {
                    send();
                    return;
                }
                enqueue({
                    build: () => {
                        send();
                        return [];
                    },
                    record: false,
                    label: 'Make',
                    after: () => {
                        if (!sent) resolve({ ok: false, lines: [], reasons: ['the patch was let go before the press was asked for'], gone: true });
                    },
                });
            });
        },
        swapKind: (nodeId, kind, label = 'Change kind') => swap(nodeId, (level, local) => swapLines(level, local, kind), label),
        become: (nodeId, choice) => swap(nodeId, (level, local) => becomeLines(level, local, choice), `Play ${choice.name}`),
        async groupSelected(onMade) {
            const picked = [...store.getState().selectedNodeIds].filter((id) => !isPanel(splitStoreId(id).local));
            if (!picked.length) return null;
            // A track is played by the node of its name at the top of the patch: it stays there, wired to the group.
            const chosen = picked.filter((id) => session.patch.nodes.get(id)?.kind !== TRACK_KIND);
            if (!chosen.length) {
                refuse('a track stays outside a group: choose what it plays');
                return null;
            }
            const { holder } = splitStoreId(chosen[0]!);
            if (chosen.some((id) => splitStoreId(id).holder !== holder)) {
                refuse('these are not all in one place: choose nodes of one group');
                return null;
            }
            const kind = freeGroupKind(session.kinds, reservedKinds);
            const id = freeName(scope(holder)?.model ?? model(), 'group', holder === null ? reserved : undefined);
            const groupId = holder === null ? id : `${holder}/${id}`;
            const stand = holder === null ? id : freeName(model(), 'group', reserved);
            reservedKinds.add(kind);
            reserved.add(stand);
            let made = false;
            let there: ReadonlySet<string> = new Set();
            enqueue({
                // Each member keeps where it is seen: the group's places come from theirs.
                build: () => {
                    const level = scope(holder);
                    if (!level) return [];
                    const members = withJoints(level.model.patch, chosen.map((one) => splitStoreId(one).local));
                    if (level.kind !== null) return groupInsideLines(level.model, session.kinds.get(level.kind)!, members, kind, id, stand) ?? [];
                    choosing = there = new Set(session.patch.nodes.keys());
                    return [...moveLines(model(), overlay, new Map()), `group ${kind} ${id} ${members.join(' ')}`, ...frontLines(model(), kind, members)];
                },
                record: true,
                label: 'Group',
                after: (ok) => {
                    made = ok;
                    if (ok && holder === null) chooseNew(there);
                    choosing = null;
                    if (ok) onMade?.(groupId);
                },
            });
            await this.idle();
            if (detached || !made || !scope(holder)?.model.patch.nodes.has(id)) return null;
            if (holder !== null) store.setState({ selectedNodeIds: new Set([groupId]), selectedConnectionIds: new Set() });
            return groupId;
        },
        async ungroupSelected() {
            const chosen = [...store.getState().selectedNodeIds];
            const id = chosen.length === 1 ? chosen[0]! : undefined;
            if (!id || splitStoreId(id).holder !== null || !session.kinds.get(session.patch.nodes.get(id)?.kind ?? '')?.patch) {
                refuse('choose one group at the top of the patch to ungroup');
                return false;
            }
            let done = false;
            let there: ReadonlySet<string> = new Set();
            enqueue({
                build: () => {
                    choosing = there = new Set(session.patch.nodes.keys());
                    return [`ungroup ${id}`];
                },
                record: true,
                label: 'Ungroup',
                after: (ok) => {
                    done = ok;
                    if (ok) chooseNew(there);
                    choosing = null;
                },
            });
            await this.idle();
            return !detached && done;
        },
        claimed: () => reserved,
        applyEach(lines, label) {
            const refused: Array<{ line: string; why: string }> = [];
            for (const line of lines) {
                const made = line.match(/^node (\S+)/) ?? line.match(/^group \S+ (\S+)/);
                if (made) reserved.add(made[1]!);
                const kind = line.match(/^group (\S+)/)?.[1];
                if (kind) reservedKinds.add(kind);
            }
            return new Promise((resolve) => {
                const taken: string[] = [];
                enqueue({
                    build: () => [...lines], record: true, batch: null, label, each: refused, taken,
                    after: (ok) => {
                        // Cancelled (the binding went away before or while it ran):
                        // every line neither taken nor refused was never asked for.
                        if (!ok || detached) {
                            const answered = new Set([...taken, ...refused.map((r) => r.line)]);
                            for (const line of lines) if (!answered.has(line)) refused.push({ line, why: 'not applied: the patch was let go before it was asked for' });
                        }
                        resolve(refused);
                    },
                });
            });
        },
        applyEdit(build, label, options) {
            const holder = options?.holder ?? null;
            return new Promise((resolve) => {
                let nowhere: string | undefined;
                enqueue({
                    build: () => {
                        nowhere = undefined;
                        const level = scope(holder);
                        // The group it was asked in is gone (deleted, ungrouped): refused, not a success that did nothing.
                        if (!level) {
                            nowhere = `${holder} is no longer there`;
                            return [];
                        }
                        const lines = build(level.model, reservedOf(levelOf(level))) ?? [];
                        return lines.length ? scopedLines(level.kind, options?.exact ? lines : keepPlaces(level, lines)) : [];
                    },
                    record: options?.record !== false && !options?.aside,
                    aside: options?.aside,
                    ...(options?.inGesture ? {} : { batch: null }),
                    label,
                    together: options?.together,
                    prior: options?.prior,
                    noting: options?.record === false,
                    landed: options?.landed,
                    quiet: options?.quiet,
                    exact: options?.exact,
                    nowhere: () => nowhere,
                    answered: (result, lines, noted) => resolve({ ...result, lines, ...(options?.record === false && noted ? { noted } : {}) }),
                });
            });
        },
        rename,
        turnRow,
        takeBackStep(entry) {
            return new Promise<boolean>((done) => {
                if (detached) return done(false);
                waitingMoves.push({ only: entry, done });
                moveHistoryWhenRecorded();
            });
        },
        onNotice(listener) {
            noticeListeners.add(listener);
            return () => noticeListeners.delete(listener);
        },
        detach() {
            lookAt(null);
            keepToday(null);
            lookOff();
            detached = true;
            listenWith(null);
            if (echoed !== null) clearTimeout(echoed);
            echoed = null;
            waitingToSettle.clear();
            notTaken(waitingMoves.splice(0));
            useHistoryStore.setState(historyActions);
            for (const off of offs) off();
            unregisterDriver();
            for (const unregister of registered.splice(0)) unregister();
            // Whoever waits on an edit that will now never be answered hears that it did not happen.
            for (const item of queue.splice(0)) {
                item.after?.(false);
                // One on its way may have been taken, in part or whole: nobody can say now.
                item.answered?.(
                    item.started
                        ? { ok: false, undo: [], reasons: ['the patch was let go while the edit was being asked for'], gone: true, unknown: true }
                        : { ok: false, undo: [], reasons: ['the patch was let go before the edit was asked for'], gone: true },
                    item.started ? (item.lines ?? []) : [],
                );
            }
            store.setState({
                ...(original as Partial<GraphState>),
                nodes: new Map(),
                connections: new Map(),
                connectionsByNode: new Map(),
                rootNodeIds: [],
                selectedNodeIds: new Set(),
                selectedConnectionIds: new Set(),
            });
            loopers.detach();
            hub.detach();
            useCanvasNavigationStore.setState({ currentViewNodeId: null });
            const waiters = idleWaiters;
            idleWaiters = [];
            for (const done of waiters) done();
            if (useCoreRuntime.getState().binding === binding) useCoreRuntime.setState({ binding: null, hub: null, status: 'idle', detail: undefined });
        },
    };
    useCoreRuntime.setState({ binding, hub, status: session.status, detail: undefined });
    offs.push(attachDevices(binding), attachKeyboardInHand(session, binding), attachDecks(binding), attachAutoGain(binding), attachSongsAlong(session, hub), attachPlays(session, hub), attachTooLoud(hub), attachSteps(binding), ...(inWebCore() ? [] : [attachDeviceLights(session, hub)]));
    return binding;
}

/**
 * Attach the store to a session on `target` and start connecting. The binding
 * is there at once, so a newer door can retarget it before the first
 * conversation got anywhere; `connected` settles when that one does.
 */
export function openCoreMode(target: CoreTarget, page?: { socket: SocketFactory; pictures: PictureSource; openInput: OpenInput }): { binding: CoreGraphBinding; connected: Promise<void> } {
    // An engine in this page (`page` given) is this page's alone: it never
    // reconnects to another door, and no other page can join it.
    const inPage = page !== undefined;
    const session = new CoreSession({ url: target.url, word: target.word, ...(page ? { socket: page.socket, pictures: page.pictures, openInput: page.openInput, reconnect: false } : {}) });
    const binding = attachCoreGraph(session);
    // Who else is on this engine: shown on the canvas and in the collaboration control.
    const leavePresence = attachCorePresence(session, {
        link: (on) => (inPage ? null : pageLink(on, typeof window === 'undefined' ? null : window.location, inDesktopCore())),
    });
    // A page on another computer linked to this patch (`coreRemote.ts`): only when the person asks.
    const leaveRemote = inPage ? () => {} : attachCoreRemote(session);
    const detachGraph = binding.detach.bind(binding);
    binding.detach = () => {
        leaveRemote();
        leavePresence();
        detachGraph();
    };
    if (typeof navigator !== 'undefined' && navigator.webdriver) {
        (window as unknown as { __ojCore?: CoreGraphBinding }).__ojCore = binding;
    }
    const connected = session.connect().catch((error: unknown) => {
        log.error('the core engine could not be reached', { error: error instanceof Error ? error.message : String(error) });
    });
    return { binding, connected };
}

/** Start the switch's path: connect to the engine named in the address and attach the store. */
export async function startCoreMode(target: CoreTarget): Promise<CoreGraphBinding> {
    const { binding, connected } = openCoreMode(target);
    await connected;
    return binding;
}

/** Where lines put cards of the top level, if places are all they are about; else nothing. One that loses its place gets the page's own, once it did. */
function placesIn(lines: readonly string[], layout: CoreModel['layout']): Map<string, Position> {
    const places = new Map<string, Position>();
    for (const line of lines) {
        const op = line.startsWith('layout ') ? safeOp(line.slice('layout '.length)) : null;
        if (op?.op === 'del') continue;
        if (op?.op === 'node' && op.kind === 'place') {
            const { x = 0, y = 0 } = Object.fromEntries(op.sets.map(([axis, value]) => [axis, Number(value)]));
            places.set(op.id, { x, y });
            continue;
        }
        const [id, axis] = op?.op === 'set' ? splitRef(op.ref) : ['', ''];
        const now = places.get(id) ?? placeOf(layout, id);
        if (op?.op !== 'set' || !now || (axis !== 'x' && axis !== 'y')) return new Map();
        places.set(id, { ...now, [axis]: Number(op.value) });
    }
    return places;
}

function safeOp(line: string) {
    try {
        return parseOp(line);
    } catch {
        return null;
    }
}

/** The node an edit is about, for a flash on refusal: one that is there without it, where it names any. */
function nodeOf(lines: readonly string[]): string | undefined {
    const ops = lines.flatMap((line) => safeOp(line.replace(/^layout /, '')) ?? []);
    const made = new Set(ops.flatMap((op) => (op.op === 'node' ? [op.id] : [])));
    const named = ops.map((op) => {
        if (op.op === 'set' || op.op === 'unset') return splitRef(op.ref)[0];
        if (op.op === 'wire' || op.op === 'unwire') return splitRef(op.to)[0];
        return op.id;
    });
    return named.find((id) => !made.has(id)) ?? named[0];
}

/**
 * A gesture asks for many `set` ops on the same few inputs. When every line of
 * it is a `set`/`unset`, only the last line per input counts: of the do lines
 * the newest value, and of the undo lines (which are newest first) the one that
 * undoes the earliest edit. Anything else is kept in full, in order.
 */
export function lastPerInput(lines: readonly string[]): string[] {
    const target = (line: string) => line.match(/^(layout |inside \S+ )?(?:set|unset) (\S+)/);
    if (!lines.every((line) => target(line))) return [...lines];
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const line of [...lines].reverse()) {
        const m = target(line)!;
        const key = `${m[1] ?? ''}${m[2]}`;
        if (seen.has(key)) continue;
        seen.add(key);
        kept.push(line);
    }
    return kept.reverse();
}
