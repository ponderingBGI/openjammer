/**
 * Carries out one call of the toolbox (`toolbox.ts`) on the patch that is
 * open, for the assistant in the page and for an agent outside it alike.
 * Everything it changes is one step of the person's own undo, asked of the
 * engine as their edits are; what cannot be done is answered in words, never
 * thrown.
 */

import type { Position } from '../../engine/types';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { barBeat, seekPlace, rollCoreTransport, setCoreTempo, useCoreTransport } from '../../core/coreTransport';
import { useArrangementStore } from '../../store/arrangementStore';
import { useGraphStore } from '../../store/graphStore';
import { nodeName } from '../../engine/registry';
import { useCoreRuntime } from '../../core/coreRuntime';
import { changeAddons } from './addons';
import { runDevices } from './devices';
import { exportSong } from './exportSong';
import { lookAtNode, lookAtSound, unseen } from './listen';
import { canvasInSight, cardsOnScreen, pebbleCorner } from '../../utils/canvasInSight';
import { stepBackFor } from '../../utils/stepBack';
import { KINDS_LEGEND, planEdit, printKinds, printPatch, type EditPlace, type PlannedEdit } from './patchText';
import { changeSettings, readSettings, type AskSettingsPatch } from './settings';
import { chosenInSong, type ChosenInSong } from '../../song/chosen';
import { heldOf } from './chosen';
import { printChosen, printMusic, splitMusic, type MusicOp } from './music';
import { editSong, readSong, whyNoMusic, writeMusic } from './song';
import { isAskToolName } from './toolbox';
import { writeNode } from './writeNode';

export interface ToolAnswer {
    ok: boolean;
    /** What the agent reads. */
    text: string;
    /** The nodes it touched, for the canvas to show where work happens. */
    touched?: string[];
    /** It changed something the person can take back. */
    changed?: true;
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
    /** The name in the undo history. */
    label?: string;
    /** What they had chosen on the timeline then; with none, what is chosen there now. */
    inSong?: ChosenInSong;
}

/** The longest answer an agent is given: past it, the end is left out and said so. */
const MOST_TEXT = 24_000;

const no = (text: string): ToolAnswer => ({ ok: false, text });

/** Carry out one call. Never throws. */
export async function runAskTool(name: string, args: unknown, place: ToolPlace = {}): Promise<ToolAnswer> {
    const { binding } = useCoreRuntime.getState();
    if (!binding) return no('Openjammer is still starting; try again in a moment.');
    if (!isAskToolName(name)) return no(`There is no tool ${name}.`);
    const given = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
    if (!given) return no(`${name}: the arguments are not an object.`);
    try {
        const answer = await run(binding, name, given, place);
        return answer.text.length > MOST_TEXT ? { ...answer, text: `${answer.text.slice(0, MOST_TEXT)}\n(the rest is left out: ask for less)` } : answer;
    } catch (error) {
        return no(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
}

async function run(binding: CoreGraphBinding, name: Parameters<typeof isAskToolName>[0], args: Record<string, unknown>, place: ToolPlace): Promise<ToolAnswer> {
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
            return said(readSong());
        case 'edit_song': {
            const answer = said(editSong(binding, args));
            return answer.ok ? { ...answer, changed: true } : answer;
        }
        case 'export_song':
            return said(await exportSong(binding, args));
        case 'settings':
            return said(await (args.patch === undefined ? readSettings(binding) : changeSettings(binding, (args.patch ?? {}) as AskSettingsPatch)));
        case 'addons':
            return said(await changeAddons(binding, args));
        case 'write_node': {
            const answer = await writeNode(binding, args, place.at);
            return { ok: answer.ok, text: answer.summary, ...(answer.nodeId ? { touched: [answer.nodeId], changed: true } : {}) };
        }
        default:
            return no(`There is no tool ${name}.`);
    }
}

/** The canvas as it is now, for what an edit adds to find its place on. */
export function onCanvas(at?: Position): EditPlace {
    const { nodes } = useGraphStore.getState();
    const sizes = cardsOnScreen();
    const view = canvasInSight();
    return { at, placeOf: (id) => nodes.get(id)?.position, sizeOf: (id) => sizes.get(id), view, kept: pebbleCorner(view) };
}

/** When the patch was last changed from here, and how long what it plays needs to follow, the meters included. */
let changedAt = -Infinity;
const HEARD_AFTER_MS = 400;

async function edit(binding: CoreGraphBinding, lines: string, place: ToolPlace): Promise<ToolAnswer> {
    const music = splitMusic(lines, useArrangementStore.getState().arrangement, titleOf);
    if ('refused' in music) return no(`Nothing was changed: ${music.refused}`);
    const patch = music.rest.trim() || !music.ops.length ? await editPatch(binding, music.rest, music.ops, place) : { ok: true, text: '' };
    if (!patch.ok || !music.ops.length) return patch;
    const ops = renameNodes(music.ops, patch.renamed);
    const chosen = place.inSong ?? chosenInSong();
    const song = useArrangementStore.getState().arrangement;
    // What played the clips before they were changed: one that is taken out has no track to ask afterwards.
    const held = song && chosen && ops.some((op) => op.op === 'chosen') ? heldOf(song, chosen).map(({ track }) => track.ref) : [];
    const written = await writeMusic(binding, ops, place.label ?? 'Ask', chosen);
    if (!written.ok) return { ...patch, ok: false, text: `${patch.changed ? 'The patch is changed, but the music: ' : ''}${written.summary}` };
    const played = ops.flatMap((op) => (op.op === 'track' ? [op.to] : []));
    return { ok: true, text: `${patch.text || 'Done.'}${written.summary && ` ${written.summary}`}`, touched: [...new Set([...(patch.touched ?? []), ...held, ...played])], changed: true };
}

const titleOf = (id: string) => {
    const node = useGraphStore.getState().nodes.get(id);
    return node && nodeName(node);
};

/** The music on the nodes by the names they got. */
const renameNodes = (music: readonly MusicOp[], renamed?: ReadonlyMap<string, string>) => music.map((op) => (op.op === 'track' ? { ...op, to: renamed?.get(op.to) ?? op.to } : op));

/** The lines of an edit that are about the patch. Nothing is changed when `music` could not be written after them. */
async function editPatch(binding: CoreGraphBinding, lines: string, music: readonly MusicOp[], place: ToolPlace): Promise<ToolAnswer & { renamed?: Map<string, string> }> {
    let planned: PlannedEdit | { refused: string } | undefined;
    const answer = await binding.applyEdit((model, claimed) => {
        planned = planEdit(model, claimed, lines, onCanvas(place.at));
        if ('refused' in planned) return null;
        const { renamed, after, lines: ops } = planned;
        const why = music.length ? whyNoMusic(renameNodes(music, renamed), after, model.kinds, place.inSong ?? chosenInSong()) : null;
        if (why) planned = { refused: why };
        return why || !ops.length ? null : ops;
    }, place.label ?? 'Ask');
    if (!planned) return no(answer.reasons.join('; ') || 'the engine is not connected');
    if ('refused' in planned) return no(`Nothing was changed: ${planned.refused}`);
    if (!planned.lines.length) return { ok: true, text: 'It is so already.', touched: planned.touched };
    if (!answer.ok) {
        const why = answer.reasons.join('; ') || 'the engine refused it';
        return no(answer.unknown ? `The connection to the engine went away, so some of it may be in: look at the patch. ${why}` : `Nothing was changed: ${why}`);
    }
    changedAt = performance.now();
    if (planned.room) stepBackFor(planned.room);
    const { renamed } = planned;
    const names = renamed.size ? ` Names that were taken: ${[...renamed].map(([asked, given]) => `${asked} -> ${given}`).join(', ')}.` : '';
    return { ok: true, text: `Done.${names}${unheard(binding, planned.added)}${await unseen(binding, planned.touched)}`, touched: planned.touched, changed: true, renamed };
}

/** What an agent is told of how things are: the patch, and the music on the timeline in the lines that write it. */
export function printAll(binding: CoreGraphBinding): string {
    const model = binding.model();
    const { arrangement, loopEnabled } = useArrangementStore.getState();
    const music = arrangement?.tracks.length ? printMusic(arrangement, loopEnabled, (id) => model.patch.nodes.get(id)?.kind) : '';
    return [printPatch(model), music].filter(Boolean).join('\n');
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
    return [nodes && `# they have chosen: ${nodes}`, notes && `# they have chosen on the timeline, and \`chosen\` lines work on it:\n${notes.replace(/^/gm, '# ')}`].filter(Boolean).join('\n');
}

/** Says when nothing of what an edit added is heard, the mistake no engine refuses. */
function unheard(binding: CoreGraphBinding, added: readonly string[]): string {
    const model = binding.model();
    const sounds = added.filter((id) => model.kinds.get(model.patch.nodes.get(id)?.kind ?? '')?.out.some((port) => port.flow === 'stream' && port.type === 'audio'));
    if (!sounds.length) return '';
    const heard = new Set([...model.patch.nodes].filter(([, node]) => node.kind === 'audio.out').map(([id]) => id));
    const wires = [...model.patch.wires].map(([to, from]) => [to.slice(0, to.indexOf('.')), from.slice(0, from.indexOf('.'))] as const);
    for (let grew = true; grew; ) {
        grew = false;
        for (const [to, from] of wires) {
            if (heard.has(to) && !heard.has(from)) {
                heard.add(from);
                grew = true;
            }
        }
    }
    const silent = sounds.filter((id) => !heard.has(id));
    return silent.length ? ` Not heard, since it reaches no audio.out: ${silent.join(', ')}.` : '';
}

async function look(binding: CoreGraphBinding, what: string, of: string): Promise<ToolAnswer> {
    const model = binding.model();
    switch (what) {
        case 'patch':
            return { ok: true, text: [printAll(binding) || 'The canvas is empty.', chosenNow(binding)].filter(Boolean).join('\n') };
        case 'kinds': {
            const all = printKinds(model.kinds).split('\n');
            const words = of.toLowerCase().split(/\s+/).filter(Boolean);
            const found = words.length ? all.filter((line) => words.some((word) => line.toLowerCase().includes(word))) : all;
            return { ok: true, text: found.length ? `${KINDS_LEGEND}\n\n${found.join('\n')}` : `No kind has ${of} in it.` };
        }
        case 'node': {
            // Right after an edit the meters still tell of the sound before it.
            const wait = changedAt + HEARD_AFTER_MS - performance.now();
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
            const answer = said(await lookAtNode(binding, of));
            return answer.ok ? { ...answer, touched: [of] } : answer;
        }
        case 'sound':
            return said(await lookAtSound(binding));
        default:
            return no('look: what is patch, kinds, node or sound.');
    }
}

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
        case 'tempo': {
            const bpm = Number(args.bpm);
            if (!(bpm > 0)) return no('tempo: bpm is a number over 0.');
            return (await setCoreTempo(binding, bpm)) ? { ok: true, text: `${bpm} bpm.`, changed: true } : no('The tempo was not taken: the patch may have no ctl.transport.');
        }
        default:
            return no('transport: do is play, pause, seek or tempo.');
    }
}

/** An answer as the agent reads it: what happened, then what was read. */
function said(found: Found): ToolAnswer {
    return { ok: found.ok, text: found.data === undefined ? found.summary : `${found.summary}\n${JSON.stringify(found.data)}` };
}
