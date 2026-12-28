/**
 * Carries out one call of the toolbox (`toolbox.ts`) on the patch that is
 * open, for the assistant in the page and for an agent outside it alike.
 * Everything it changes is one step of the person's own undo, asked of the
 * engine as their edits are; what cannot be done is answered in words, never
 * thrown.
 */

import type { Position } from '../../engine/types';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { scopeOf, splitStoreId, type Scope } from '../../core/coreGroups';
import { barBeat, seekPlace, rollCoreTransport, setCoreTempo, useCoreTransport } from '../../core/coreTransport';
import { useArrangementStore } from '../../store/arrangementStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { partsOfDeed, useHistoryStore, type HistoryEntry } from '../../store/historyStore';
import { nodeName } from '../../engine/registry';
import { useCoreRuntime } from '../../core/coreRuntime';
import { sendsOf } from '../../core/sends';
import { songEditsSent } from '../../core/coreSongQueue';
import { parseBlobRef } from '../../core/coreLive';
import { findSong, foundSong } from '../../core/coreSongs';
import { linesCutAtHits, SLICER } from '../../core/sampleHits';
import type { CoreDoc, Kind, KindPort } from '../../core/protocol';
import { splitRef } from '../../core/protocol';
import { changeAddons } from './addons';
import { runDevices } from './devices';
import { exportSong } from './exportSong';
import { listenToSong } from './hear';
import { lineHelp } from './lineHelp';
import { levelOf, lookAtNode, lookAtSound, saysNow, unseen } from './listen';
import { lookAtMix } from './mix';
import { piecesSaid } from './pieces';
import { flyToBox } from '../../components/Canvas/showWhole';
import { placesOnCanvas } from '../../utils/canvasInSight';
import { stepBackFor } from '../../utils/stepBack';
import { planAll, printLevels } from './levels';
import { firstNoOp, KINDS_LEGEND, printKinds, type PlannedEdit } from './patchText';
import { runFind } from './find';
import { runSettings } from './settings';
import { chosenInSong, type ChosenInSong } from '../../song/chosen';
import type { Arrangement } from '../../song/types';
import { heldOf } from './chosen';
import { CUE_KIND } from '../../core/cue';
import { isCalled, printChosen, printMusic, splitMusic, type MusicOp } from './music';
import { printPlayed, takePlayed } from './played';
import { EDIT_SONG, editSong, printWaits, readSong, waitUntil, whyNoMusic, writeMusic } from './song';
import { madeBy, takeBack } from './takeBack';
import { isHugePatch, parseSongLook, printPatchFiltered, printPatchSummary, printSongSummary, SONG_PAGE_SIZE } from './lookSummary';
import { reportOfWork, type Mending } from '../assistant/ears';
import { systemText } from './loop';
import { ASK_TOOLS, isAskToolName } from './toolbox';
import { WRITE, writeNode } from './writeNode';

export interface ToolAnswer {
    ok: boolean;
    /** What the agent reads. */
    text: string;
    /** The nodes it touched, for the canvas to show where work happens. */
    touched?: string[];
    /** It changed something the person can take back. */
    changed?: true;
    /** What it heard, as a `data:` address, and what is to be said of it: for the model itself, or one that hears for it. */
    sound?: { url: string; about: string; mend?: Mending };
    /** What it will know of the person from now on. */
    learnt?: string[];
}

/** What one of the tools' own files answers with. */
export interface Found {
    ok: boolean;
    summary: string;
    /** What it read, said after the summary. */
    data?: unknown;
    /** The node it placed. */
    nodeId?: string;
}

export interface ToolPlace {
    /** Where the person pointed when they asked, in canvas units. */
    at?: Position;
    /** The group they were inside of then, where `at` is. */
    inside?: string | null;
    /** The name in the undo history. */
    label?: string;
    /** What they had chosen on the timeline then; with none, what is chosen there now. */
    inSong?: ChosenInSong;
    /** When they asked: what they had just played is what they had played by then. */
    asked?: number;
}

/** The longest answer an agent is given: past it, the end is left out and said so. */
const MOST_TEXT = 24_000;

const no = (text: string): ToolAnswer => ({ ok: false, text });

/** Carry out one call. Never throws. What it changes is taken back by one undo, together with what other calls of the same `place` changed. */
export async function runAskTool(name: string, args: unknown, place: ToolPlace = {}): Promise<ToolAnswer> {
    const { binding } = useCoreRuntime.getState();
    if (!binding) return no('Openjammer is still starting; try again in a moment.');
    if (!isAskToolName(name)) return no(`There is no tool ${name}.`);
    const given = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
    if (!given) return no(`${name}: the arguments are not an object.`);
    const before = new Set(useHistoryStore.getState().entries);
    /** What a command it took made, which has the name of the command. */
    const taken = new Set<HistoryEntry>();
    try {
        const answer = await run(binding, name, given, place, (made) => made.forEach((entry) => taken.add(entry)));
        return answer.text.length > MOST_TEXT ? { ...answer, text: `${answer.text.slice(0, MOST_TEXT)}\n(the rest is left out: ask for less)` } : answer;
    } catch (error) {
        return no(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
        // What the person did meanwhile is their own step.
        const ours = (label: string) => label === (place.label ?? 'Ask') || label === EDIT_SONG || label.startsWith(WRITE);
        const those = useHistoryStore.getState().entries.filter((entry) => !before.has(entry) && (taken.has(entry) || ours(entry.label)));
        partsOfDeed(those, place);
        madeBy(place.label ?? 'Ask', those);
    }
}

/** What one works with that makes the music good for another: all but what is the person's own to decide. */
const MENDS_WITH: ReadonlySet<string> = new Set(['edit', 'look', 'listen', 'read_song', 'edit_song', 'addons', 'write_node']);

/** What one needs who takes the song in hand. What it does is a part of what the one who asked is at: taken back with it. */
export function mendingOf(binding: CoreGraphBinding, asked: string, place: ToolPlace): Mending {
    return {
        asked,
        system: systemText(printKinds(binding.model().kinds)),
        patch: printAll(binding),
        tools: ASK_TOOLS.filter(({ name }) => MENDS_WITH.has(name)),
        run: (name, given) => (MENDS_WITH.has(name) ? runAskTool(name, { ...given, mend: undefined }, place) : Promise.resolve(no(`There is no tool ${name}.`))),
    };
}

async function run(binding: CoreGraphBinding, name: Parameters<typeof isAskToolName>[0], args: Record<string, unknown>, place: ToolPlace, taken: (made: readonly HistoryEntry[]) => void): Promise<ToolAnswer> {
    switch (name) {
        case 'edit':
            return edit(binding, typeof args.lines === 'string' ? args.lines : '', place);
        case 'look':
            return look(binding, String(args.what ?? ''), typeof args.of === 'string' ? args.of.trim() : '');
        case 'transport':
            return transport(binding, args);
        case 'devices':
            return runDevices(binding, args, place.label ?? 'Ask');
        case 'read_song':
            return said(readSong(args as Parameters<typeof readSong>[0]));
        case 'edit_song': {
            const answer = said(editSong(binding, args));
            return answer.ok ? { ...answer, changed: true } : answer;
        }
        case 'listen': {
            const asked = typeof args.mend === 'string' ? args.mend.trim() : '';
            if (asked === '?') return { ok: true, text: await reportOfWork() };
            const heard = await listenToSong(binding, args);
            const { sound } = heard;
            const question = typeof args.question === 'string' ? args.question.trim() : '';
            const about = `${question ? `What is asked: ${question}\n` : ''}${heard.summary}`;
            const answer = said({ ok: heard.ok, summary: heard.summary });
            if (!sound) return answer;
            return asked ? { ...answer, sound: { url: sound, about, mend: mendingOf(binding, asked, place) }, changed: true } : { ...answer, sound: { url: sound, about } };
        }
        case 'export_song':
            return said(await exportSong(binding, args));
        case 'find':
            return said(await runFind(binding, args, taken));
        case 'settings':
            return said(await runSettings(args));
        case 'addons':
            return said(await changeAddons(binding, args));
        case 'write_node': {
            const answer = await writeNode(binding, args, place.inside ? undefined : place.at);
            return { ok: answer.ok, text: answer.summary, ...(answer.nodeId ? { touched: [answer.nodeId], changed: true } : {}) };
        }
        default:
            return no(`There is no tool ${name}.`);
    }
}

/** How long an edit waits for the hits of a sample. */
const LOOKED_AT_MS = 8_000;

/** The pieces of a slicer at the top of the patch, once its sample was looked at. */
function sayPieces(binding: CoreGraphBinding, id: string): string {
    const node = binding.model().patch.nodes.get(id);
    const hash = node?.kind === SLICER ? parseBlobRef(node.sets.get('sample') ?? '')?.hash : undefined;
    const found = hash ? foundSong(binding.session, hash) : null;
    return node && found ? ` The pieces of ${id}, each with its key, what is strong in it and the second it begins: ${piecesSaid(found, node.sets)}.` : '';
}

const levelInSight = () => useCanvasNavigationStore.getState().currentViewNodeId;

/** When the patch was last changed from here, and how long what it plays needs to follow, the meters included. */
let changedAt = -Infinity;
const HEARD_AFTER_MS = 400;

/** An edit, after its own last change is taken back where it begins with that. */
async function edit(binding: CoreGraphBinding, lines: string, place: ToolPlace): Promise<ToolAnswer> {
    if (!UNDO.test(lines)) return /^\s*undo\s*(#.*)?$/m.test(lines) ? no('Nothing was changed: `undo` is the first line of an edit, and what comes after it is written anew') : editOn(binding, lines, place);
    const back = await takeBack(binding, place.label ?? 'Ask');
    if (!back.ok) return no(`Nothing was changed: ${back.summary}`);
    const rest = lines.replace(UNDO, '');
    if (!rest.trim()) return { ok: true, text: back.summary, changed: true };
    const answer = await editOn(binding, rest, place);
    return { ...answer, changed: true, text: answer.ok ? answer.text : `Your last change is taken back, so leave out that line. The rest: ${answer.text}` };
}

const UNDO = /^\s*undo[ \t]*(?:#.*)?(?:\n|$)/;

/** After what they have just played where it says so: the rest may build on that. */
async function editOn(binding: CoreGraphBinding, lines: string, place: ToolPlace): Promise<ToolAnswer> {
    const played = [...lines.matchAll(PLAYED)];
    if (!played.length) return change(binding, lines, place);
    const why = await takePlayed(place.asked ?? performance.now(), played.some(([, looped]) => looped));
    if (why) return no(`Nothing was changed: ${why}`);
    const refused = await songEditsSent();
    if (refused.length) return no(`the engine did not take what they played: ${refused.join('; ')}`);
    const rest = lines.replace(PLAYED, '');
    if (!rest.trim()) return { ok: true, text: 'What they played is in the song.', changed: true };
    const answer = await change(binding, rest, place);
    return answer.ok ? answer : { ...answer, changed: true, text: `What they played is in the song now, so leave out that line. The rest: ${answer.text}` };
}

const PLAYED = /^[ \t]*played(?:[ \t]+(loop))?[ \t]*(?:#.*)?$/gm;

async function change(binding: CoreGraphBinding, lines: string, place: ToolPlace): Promise<ToolAnswer> {
    const music = splitMusic(lines, useArrangementStore.getState().arrangement, titleOf, binding.model().kinds);
    if ('refused' in music) return no(`Nothing was changed: ${music.refused}`);
    const { now, late, wired: taken, made } = afterTracks(music.rest, music.ops, binding);
    const wrong = firstNoOp(late);
    if (wrong !== undefined) return no(`Nothing was changed: this is not an op: ${wrong}`);
    const twice = music.ops.find((op) => op.op === 'automate' && op.points.length && taken.has(`${op.node}.${op.port}`));
    if (twice?.op === 'automate') return no(`Nothing was changed: ${twice.node}.${twice.port} has a wire in this edit, which wins over the timeline: leave out one of the two`);
    const patch = now.trim() || !music.ops.length ? await editPatch(binding, now, music.ops, place) : { ok: true, text: '' };
    if (!patch.ok || !music.ops.length) return patch;
    const ops = renameNodes(music.ops, patch.renamed);
    const chosen = place.inSong ?? chosenInSong();
    const song = useArrangementStore.getState().arrangement;
    // What played the clips before they were changed: one that is taken out has no track to ask afterwards.
    const held = song && chosen && ops.some((op) => op.op === 'chosen' && !op.bars) ? heldOf(song, chosen).map(({ track }) => track.ref) : [];
    const written = await writeMusic(binding, ops, place.label ?? 'Ask', chosen);
    if (!written.ok) return { ...patch, ok: false, text: `${patch.changed ? 'The patch is changed, but the music: ' : ''}${written.summary}` };
    const wired = late ? await editPatch(binding, renamed(late, new Map([...(patch.renamed ?? []), ...[...(written.tracks ?? [])].filter(([asked]) => made.has(asked))])), [], place) : null;
    if (wired && !wired.ok) return { ...patch, ok: false, changed: true, text: `All but the wires from the new track is in. ${wired.text}` };
    const played = ops.flatMap((op) => (op.op === 'track' ? [op.to] : op.op === 'automate' && op.points.length ? [op.node] : op.op === 'chosen' ? playersIn(song, op.bars) : []));
    return { ok: true, text: `${patch.text || 'Done.'}${written.summary && ` ${written.summary}`}`, touched: [...new Set([...(patch.touched ?? []), ...(wired?.touched ?? []), ...held, ...played])], changed: true };
}

/** What plays the tracks that a change of some bars is about. */
const playersIn = (song: Arrangement | null, bars: Extract<MusicOp, { op: 'chosen' }>['bars']) =>
    (bars && song ? song.tracks.filter((track) => !bars.tracks.length || bars.tracks.some((word) => isCalled(track, word.replace(/\.[^.]+$/, '')) || isCalled(track, word))).map(({ ref }) => ref) : []);

/**
 * A track is in the patch once the music is written: the wires from one the
 * edit makes come after it, and so does what the edit says of the same inputs
 * later on. `wired`: the inputs that have a wire then; `made`: the new tracks
 * that wires can come from, none of which has the name of a node.
 */
function afterTracks(lines: string, ops: readonly MusicOp[], binding: CoreGraphBinding): { now: string; late: string; wired: ReadonlySet<string>; made: ReadonlySet<string> } {
    const nodes = new Set([...binding.model().patch.nodes.keys(), ...[...lines.matchAll(/^\s*(?:node|group) (\S+) /gm)].map(([, id]) => id!)]);
    const made = new Set(ops.flatMap((op) => (op.op === 'track' && !nodes.has(op.id) ? [op.id] : [])));
    const now: string[] = [];
    const late: string[] = [];
    const inputs = new Set<string>();
    const wired = new Set<string>();
    for (const line of lines.split('\n')) {
        const [, op, first, to = first] = /^\s*(wire|unwire|set|unset) (\S+)(?: -> (\S+))?/.exec(line) ?? [];
        const waits = (op === 'wire' && made.has(first!.split('.', 1)[0]!)) || inputs.has(to ?? '');
        (waits ? late : now).push(line);
        if (!waits) continue;
        inputs.add(to!);
        if (op === 'wire') wired.add(to!);
        else if (op === 'unwire') wired.delete(to!);
    }
    return { now: now.join('\n'), late: late.join('\n'), wired, made };
}

/** Lines about wires and inputs, with the nodes by the names they got. */
const renamed = (lines: string, names: ReadonlyMap<string, string>) => lines.replace(/^(\s*\S+ )([^\s.]+)|(-> )([^\s.]+)/gm, (whole, op?: string, one?: string, arrow?: string, other?: string) => (op ?? arrow ?? '') + (names.get(one ?? other ?? '') ?? one ?? other ?? whole));

const titleOf = (id: string) => {
    const node = useGraphStore.getState().nodes.get(id);
    return node && nodeName(node);
};

/** The music on the nodes by the names they got. */
const renameNodes = (music: readonly MusicOp[], renamed?: ReadonlyMap<string, string>) => music.map((op) => (op.op === 'track' ? { ...op, to: renamed?.get(op.to) ?? op.to } : op.op === 'automate' ? { ...op, node: renamed?.get(op.node) ?? op.node } : op));

/** The lines of an edit that are about the patch. Nothing is changed when `music` could not be written after them. */
async function editPatch(binding: CoreGraphBinding, lines: string, music: readonly MusicOp[], place: ToolPlace): Promise<ToolAnswer & { renamed?: Map<string, string> }> {
    let planned: PlannedEdit | { refused: string } | undefined;
    let cut: ReturnType<typeof linesCutAtHits> | undefined;
    // Asked twice when a slicer gets a sample that nobody has looked at yet: its hits are part of the same step.
    let looked = false;
    const ask = () => binding.applyEdit((model, claimed) => {
        planned = planAll(model, binding.session.insides, claimed, lines, (holder) => placesOnCanvas(holder === (place.inside ?? null) ? place.at : undefined, holder));
        if ('refused' in planned) return null;
        const { renamed, after, lines: ops } = planned;
        // A track may play a group that the same edit makes.
        const kinds = new Map([...model.kinds, ...[...(planned.groups ?? [])].map(([id, { kind }]) => [id, kind] as const)]);
        const why = music.length ? whyNoMusic(renameNodes(music, renamed), after, kinds, place.inSong ?? chosenInSong()) : null;
        if (why) planned = { refused: why };
        if (why || !ops.length) return null;
        const { groups } = planned as PlannedEdit;
        cut = linesCutAtHits(ops, (group, id) => (group ? groups?.get(group)?.patch : after)?.nodes.get(id), (hash) => foundSong(binding.session, hash));
        return cut.unread.length && !looked ? null : cut.lines;
    }, place.label ?? 'Ask', { quiet: true });
    let answer = await ask();
    if (cut?.unread.length) {
        await Promise.all(cut.unread.map((hash) => findSong(binding.session, hash, LOOKED_AT_MS)));
        looked = true;
        answer = await ask();
    }
    if (!planned) return no(answer.reasons.join('; ') || 'the engine is not connected');
    if ('refused' in planned) return no(`Nothing was changed: ${planned.refused}`);
    if (!planned.lines.length) return { ok: true, text: 'It is so already.', touched: planned.touched };
    if (!answer.ok) {
        const why = (answer.reasons.join('; ') || 'the engine refused it').replace(/is an event and cannot be set/g, '$&: to press it once, use `transport` with do "press"');
        return no(answer.unknown ? `The connection to the engine went away, so some of it may be in: look at the patch. ${why}` : `Nothing was changed: ${why}`);
    }
    changedAt = performance.now();
    if (planned.room && (planned.roomIn ?? null) === levelInSight()) {
        // Tidied up, all of it is what they want to see.
        if (/^\s*tidy\b/m.test(lines)) flyToBox(planned.room);
        else stepBackFor(planned.room);
    }
    const { renamed } = planned;
    const names = renamed.size ? ` Names that were taken: ${[...renamed].map(([asked, given]) => `${asked} -> ${given}`).join(', ')}.` : '';
    const chopped = cut?.cut.map((id) => sayPieces(binding, id)).join('') ?? '';
    // The dry voice beside its echo: an agent that means both has to say so.
    const through = planned.gaveWay.map(({ from, to }) => ` ${from} no longer goes straight to ${to}, only through what you put there. To hear it as it is too: wire ${from} -> ${to}.`).join('');
    return { ok: true, text: `Done.${names}${through}${chopped}${unheard(binding, planned)}${await unseen(binding, planned.touched, planned.groups)}`, touched: planned.touched, changed: true, renamed };
}

/** What an agent is told of how things are: the patch, and the music on the timeline in the lines that write it. */
export function printAll(binding: CoreGraphBinding): string {
    const model = binding.model();
    const { arrangement, loopEnabled } = useArrangementStore.getState();
    const waits = printWaits();
    if (isHugePatch(model, arrangement)) {
        return printPatchSummary(model, binding.session.insides, arrangement, loopEnabled, waits);
    }
    const music = arrangement?.tracks.length ? printMusic(arrangement, loopEnabled, (id) => model.patch.nodes.get(id)?.kind, sendsOf(model.patch)) : '';
    const full = [printLevels(model, binding.session.insides), music, waits].filter(Boolean).join('\n');
    return full.length > MOST_TEXT ? printPatchSummary(model, binding.session.insides, arrangement, loopEnabled, waits) : full;
}

/** What they have chosen on the timeline, in words: what `chosen` lines work on. */
export function printInSong(binding: CoreGraphBinding, chosen: ChosenInSong | undefined): string {
    const { arrangement } = useArrangementStore.getState();
    const model = binding.model();
    return arrangement && chosen ? printChosen(arrangement, chosen, (id) => model.patch.nodes.get(id)?.kind) : '';
}

/** What is chosen now, for an agent that was not told with the ask. */
function chosenNow(binding: CoreGraphBinding): string {
    const nodes = [...useGraphStore.getState().selectedNodeIds].join(', ');
    const notes = printInSong(binding, chosenInSong());
    const inside = levelInSight();
    const played = printPlayed(binding, performance.now());
    return [inside && `# they are inside ${inside}`, nodes && `# they have chosen: ${nodes}`, notes && `# they have chosen on the timeline, and \`chosen\` lines work on it:\n${notes.replace(/^/gm, '# ')}`, played && `# they have just played this, and it is not in the song yet: the line \`played\` puts it there, \`played loop\` loops it too\n${played.replace(/^(?!#)/gm, '# ')}`].filter(Boolean).join('\n');
}

/** Says when nothing of what an edit added is heard, the mistake no engine refuses. */
function unheard(binding: CoreGraphBinding, { added, groups }: PlannedEdit): string {
    const root = binding.model();
    const holders = new Set(added.map((id) => splitStoreId(id).holder));
    return [...holders].map((holder) => {
        const level = scopeOf(root, binding.session.insides, holder);
        const here = added.filter((id) => splitStoreId(id).holder === holder).map((id) => splitStoreId(id).local);
        // The page may not have read yet what the edit left inside.
        const now = groups?.get(level?.kind ?? '');
        return level ? unheardAt(level, here, now?.patch ?? level.model.patch, now?.kind ?? root.kinds.get(level.kind ?? '')) : '';
    }).join('');
}

const isSound = (port: KindPort) => port.flow === 'stream' && port.type === 'audio';

function unheardAt({ model, prefix }: Scope, added: readonly string[], patch: CoreDoc, group: Kind | undefined): string {
    const sounds = added.filter((id) => model.kinds.get(patch.nodes.get(id)?.kind ?? '')?.out.some(isSound));
    if (!sounds.length) return '';
    const outs = (group?.out ?? []).flatMap((port) => port.inside ?? []).map((lead) => lead.slice(0, lead.indexOf('.')));
    // What takes a sound in and gives none is where that sound was meant to go: a speaker, a tuner, a recorder.
    const ends = [...patch.nodes].flatMap(([id, node]) => {
        const kind = model.kinds.get(node.kind);
        return kind?.in.some(isSound) && !kind.out.some(isSound) ? [id] : [];
    });
    const revAdj = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        const toNode = to.slice(0, to.indexOf('.'));
        const fromNode = from.slice(0, from.indexOf('.'));
        let list = revAdj.get(toNode);
        if (!list) {
            list = [];
            revAdj.set(toNode, list);
        }
        list.push(fromNode);
    }
    const reaching = (these: readonly string[]) => {
        const all = new Set<string>(these);
        const queue = [...all];
        for (let head = 0; head < queue.length; head++) {
            const next = revAdj.get(queue[head]!);
            if (!next) continue;
            for (const fromNode of next) {
                if (!all.has(fromNode)) {
                    all.add(fromNode);
                    queue.push(fromNode);
                }
            }
        }
        return all;
    };
    // The headphones are for one pair of ears, and not for the room.
    const isPhones = (id: string) => patch.nodes.get(id)?.kind === CUE_KIND;
    const heard = reaching([...outs, ...ends.filter((id) => !isPhones(id))]);
    const cued = reaching(ends.filter(isPhones));
    const quiet = sounds.filter((id) => !heard.has(id));
    const named = (ids: readonly string[]) => ids.map((id) => prefix + id).join(', ');
    const [phones, silent] = [quiet.filter((id) => cued.has(id)), quiet.filter((id) => !cued.has(id))];
    return (phones.length ? ` Heard in the headphones only, not in the room: ${named(phones)}.` : '')
        + (silent.length ? ` Not heard, since it reaches no ${group ? 'output of its group' : 'audio.out'}: ${named(silent)}.` : '');
}

/** How many letters of kinds one look prints: some plugins fill thousands. */
const KINDS_ROOM = 16_000;

async function look(binding: CoreGraphBinding, what: string, of: string): Promise<ToolAnswer> {
    const model = binding.model();
    switch (what) {
        case 'patch': {
            if (of) {
                const { arrangement, loopEnabled } = useArrangementStore.getState();
                return { ok: true, text: [printPatchFiltered(model, binding.session.insides, arrangement, loopEnabled, of, printWaits()), chosenNow(binding)].filter(Boolean).join('\n') };
            }
            return { ok: true, text: [printAll(binding) || 'The canvas is empty.', chosenNow(binding)].filter(Boolean).join('\n') };
        }
        case 'song': {
            const { arrangement, loopEnabled } = useArrangementStore.getState();
            if (!arrangement?.tracks.length) return { ok: true, text: 'There is no music on the timeline yet.' };
            const kindOf = (id: string) => model.patch.nodes.get(id)?.kind;
            const sends = sendsOf(model.patch);
            const query = parseSongLook(of, arrangement);
            if ('error' in query) return no(`look: ${query.error}`);
            if (query.mode === 'summary') return { ok: true, text: printSongSummary(arrangement, loopEnabled, kindOf, sends, query.page) };
            if (query.mode === 'page') {
                const totalPages = Math.max(1, Math.ceil(arrangement.tracks.length / SONG_PAGE_SIZE));
                const clamped = Math.max(1, Math.min(query.page, totalPages));
                const start = (clamped - 1) * SONG_PAGE_SIZE;
                const slice = arrangement.tracks.slice(start, start + SONG_PAGE_SIZE);
                const body = printMusic(arrangement, loopEnabled, kindOf, sends, query.bars, slice);
                const head = `# Tracks ${start + 1}-${start + slice.length} of ${arrangement.tracks.length} (page ${clamped}/${totalPages})${totalPages > 1 ? ` — next: look song of="page ${clamped < totalPages ? clamped + 1 : 1}"` : ''}`;
                return { ok: true, text: `${head}\n${body}` };
            }
            if (query.mode === 'filter') {
                const text = printMusic(arrangement, loopEnabled, kindOf, sends, query.bars, query.tracks);
                return { ok: true, text };
            }
            if (isHugePatch(model, arrangement)) return { ok: true, text: printSongSummary(arrangement, loopEnabled, kindOf, sends) };
            const full = printMusic(arrangement, loopEnabled, kindOf, sends);
            return { ok: true, text: full.length > MOST_TEXT ? printSongSummary(arrangement, loopEnabled, kindOf, sends) : full };
        }
        case 'lines': {
            const help = lineHelp(of);
            return 'refused' in help ? no(`look: ${help.refused}`) : { ok: true, text: help.text };
        }
        case 'kinds': {
            const words = of.toLowerCase().split(/\s+/).filter(Boolean);
            if (!words.length) return { ok: true, text: `${KINDS_LEGEND}\n\n${printKinds(model.kinds)}` };
            const all = printKinds(model.kinds, true).split('\n');
            const exact = all.filter((line) => words.includes(line.slice(0, line.indexOf(' ')).toLowerCase()));
            const found = exact.length ? exact : all.filter((line) => words.some((word) => line.toLowerCase().includes(word)));
            if (!found.length) return { ok: true, text: `No kind has ${of} in it.` };
            // What does not fit is named, so that the next look is at one of them.
            let room = KINDS_ROOM;
            const fits = found.filter((line, i) => (room -= line.length) >= 0 || i === 0);
            const rest = found.filter((line) => !fits.includes(line)).map((line) => line.slice(0, line.indexOf(' ')));
            return { ok: true, text: [KINDS_LEGEND, '', ...fits, ...(rest.length ? [`And, too many to print here, \`look\` at one by its whole name: ${rest.join(', ')}`] : [])].join('\n') };
        }
        case 'node': {
            // Right after an edit the meters still tell of the sound before it.
            const wait = changedAt + HEARD_AFTER_MS - performance.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            const answer = said(await lookAtNode(binding, of));
            return answer.ok ? { ...answer, text: `${answer.text}${sayPieces(binding, of)}`, touched: [of] } : answer;
        }
        case 'mix':
            return said(await lookAtMix(binding, of));
        case 'sound':
            return said(await lookAtSound(binding));
        default:
            return no('look: what is patch, song, lines, kinds, node, mix or sound.');
    }
}

/** How long one call waits for a place in the song: other programs give up on a tool after a minute. */
const WAITS_MS = 45_000;

async function transport(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<ToolAnswer> {
    const view = useCoreTransport.getState();
    const session = binding.session;
    switch (args.do) {
        case 'play':
        case 'pause': {
            const play = args.do === 'play';
            const answer = await rollCoreTransport(session, play);
            return answer.ok ? { ok: true, text: play ? 'Playing.' : 'Paused.' } : no(answer.reasons.join('; ') || 'The engine did not take it.');
        }
        case 'seek': {
            if (!view.node) return no('There is no song to move in: the patch has no ctl.transport.');
            const [bar, beat = '1'] = String(args.at ?? '').split('.');
            const at = seekPlace(barBeat(Number(bar), Number(beat)));
            if (!at) return no('seek: at is bar.beat, like 5.1.');
            const answer = await session.transport(`seek ${at}`, view.node);
            return answer.ok ? { ok: true, text: `At ${bar}.${beat}.` } : no(answer.reasons.join('; '));
        }
        case 'wait':
            return said(await waitUntil(String(args.at ?? 'next').trim(), WAITS_MS));
        case 'tempo': {
            const bpm = Number(args.bpm);
            if (!(bpm > 0)) return no('tempo: bpm is a number over 0.');
            return (await setCoreTempo(binding, bpm)) ? { ok: true, text: `${bpm} bpm.`, changed: true } : no('The tempo was not taken: the patch may have no ctl.transport, or a drum machine leads it.');
        }
        case 'press': {
            const input = String(args.input ?? '');
            const [node, port] = splitRef(input);
            const { model, local } = levelOf(binding, node);
            const kind = model.kinds.get(model.patch.nodes.get(local)?.kind ?? '');
            const buttons = kind?.in.filter(({ flow, type }) => flow === 'event' && type === 'trigger').map(({ name }) => name) ?? [];
            if (!kind) return no(`press: there is no node ${node || '(input is <node>.<input>, like looper.record)'}.`);
            if (!buttons.includes(port)) return no(`press: ${port || 'that'} is no button of ${node}, which has ${buttons.join(', ') || 'none'}.`);
            // What a run costs is for the person to spend.
            if (kind.costs) return no(`press: a run of ${node} costs something, so the person presses that one.`);
            const answer = await session.fire(input, args.value === undefined ? undefined : Number(args.value));
            if (!answer.ok) return no(answer.reasons.join('; ') || 'The engine did not take it.');
            await new Promise((resolve) => setTimeout(resolve, HEARD_AFTER_MS));
            return { ok: true, text: `Pressed ${input}. ${await saysNow(binding, node)}`.trim(), touched: [node] };
        }
        default:
            return no('transport: do is play, pause, seek, wait, tempo or press.');
    }
}

/** An answer as the agent reads it: what happened, then what was read. */
function said(found: Found): ToolAnswer {
    return { ok: found.ok, text: found.data === undefined ? found.summary : `${found.summary}\n${JSON.stringify(found.data)}` };
}
