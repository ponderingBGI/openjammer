/**
 * One keyboard for more than one sound: two under every key, or the low keys
 * for one and the high keys for another. Nothing here is a mode. It lays the
 * cables somebody would lay by hand, and for a part of the keys a card that
 * lets only those through (`note.range`), so all of it can be seen, turned and
 * pulled apart.
 */

import { isMappedOutput } from '../midi/controls';
import { faceFor, useDevices } from '../midi/deviceStore';
import { textOf } from './deviceEdits';
import { PADS } from './kindPorts';
import { dials, isInstrument, joins, playerOf } from './keyboardInHand';
import { TRACK_KIND } from './backstage';
import { isNotes, isSound, kindOf, notesReach, RANGE_KIND, wiresOut } from './passes';
import { patchAfter } from './joins';
import { instrumentHeard } from './playsAtOnce';
import { playedByHand } from './playedByHand';
import { freeId, freeName, startSets, type CoreModel } from './projection';
import { parseOp, splitRef } from './protocol';

/** An instrument and the keys that play it, all of them where none are said. */
export interface Part {
    /** The one that is there, or the kind of one that comes with this, with what it is set to. */
    on: string | { kind: string; sets?: ReadonlyMap<string, number | string> };
    low?: number;
    high?: number;
}

/** What the notes of `player` go to first: what sounds, and what changes notes on the way. */
const headsOf = (model: CoreModel, player: string): string[] => [...new Set([...model.patch.wires].flatMap(([to, from]) => {
    const [node, output] = splitRef(from);
    const head = splitRef(to)[0];
    const notes = node === player && output !== PADS && kindOf(model, player)?.out.some((port) => isNotes(port) && port.name === output);
    return notes && kindOf(model, head)?.out.some((port) => isNotes(port) || isSound(port)) ? [head] : [];
}))];

/** The card that lets a part of the keys through to `instrument`, in front of its track or behind it. */
function rangeOf({ patch }: CoreModel, instrument: string): string | undefined {
    let from = patch.wires.get(`${instrument}.notes`);
    const track = from && splitRef(from)[0];
    if (track && patch.nodes.get(track)?.kind === TRACK_KIND) from = patch.wires.get(`${track}.input`);
    const node = from && splitRef(from)[0];
    return node && patch.nodes.get(node)?.kind === RANGE_KIND ? node : undefined;
}

/** Every instrument the keys play now, the one of the lowest keys first. */
export function underTheKeys(model: CoreModel, player: string): string[] {
    const out = wiresOut(model.patch);
    const found = headsOf(model, player).flatMap((head) => {
        const { on, ends } = notesReach(out, head);
        return [head, ...on, ...ends];
    });
    const from = (instrument: string) => Number(model.patch.nodes.get(rangeOf(model, instrument) ?? '')?.sets.get('low') ?? 0);
    return [...new Set(found)].filter((node) => isInstrument(kindOf(model, node))).sort((a, b) => from(a) - from(b));
}

/** The instruments keys are for, and not sticks. */
export const forKeys = (model: CoreModel): string[] => [...model.patch.nodes].filter(([id, node]) => isInstrument(kindOf(model, id)) && !playedByHand(node)).map(([id]) => id);

/** The C nearest to the middle of a keyboard; middle C where its keys are not known. */
export function middleOf(model: CoreModel, player: string): number {
    const controls = faceFor(useDevices.getState(), textOf(model, player, 'name'))?.controls ?? [];
    const [, low, high] = controls.map(([, , source]) => /^keys(\d+)-(\d+)$/.exec(source)).find(Boolean) ?? [];
    return low && high ? Math.round((Number(low) + Number(high)) / 24) * 12 : 60;
}

/**
 * The lines by which the only keyboard plays `parts` and nothing else, or null
 * where it cannot: where something else plays an instrument, it is
 * somebody's own patch. A cable that stays is not touched, so a held note goes on.
 */
export function sharedLines(model: CoreModel, claimed: ReadonlySet<string>, parts: readonly Part[]): string[] | null {
    const player = playerOf(model);
    if (player === undefined) return null;
    const { patch } = model;
    const out = wiresOut(patch);
    const heads = headsOf(model, player);
    const reach = heads.map((head) => notesReach(out, head));
    const left = new Set(heads.flatMap((head, i) => [head, ...reach[i]!.on, ...reach[i]!.ends]));
    const kind = kindOf(model, player)?.id;
    const old = [...patch.wires].filter(([to, from]) => {
        const [node, output] = splitRef(from);
        return node === player && output !== PADS && !isMappedOutput(kind, output) && left.has(splitRef(to)[0]);
    });
    // The cards of the split before go with it.
    const ranges = heads.filter((head) => patch.nodes.get(head)?.kind === RANGE_KIND);
    const gone = [...old.map(([to]) => `unwire ${to}`), ...ranges.flatMap((range) => [...[...patch.wires].filter(([, from]) => splitRef(from)[0] === range).map(([to]) => `unwire ${to}`), `del ${range}`])];

    const taken = new Set(claimed);
    const nodes: string[] = [];
    const laid: string[] = [];
    let now: CoreModel = { ...model, patch: patchAfter(patch, gone) };
    const say = (into: string[], ...lines: string[]) => {
        into.push(...lines);
        now = { ...now, patch: patchAfter(now.patch, lines) };
    };
    const mint = (id: string) => (taken.add(id), id);
    let last = '';
    for (const { on, low, high } of parts) {
        let id = on as string;
        if (typeof on !== 'string') {
            id = mint(freeId(model, on.kind, taken));
            const sets = startSets(on.kind, new Map(on.sets));
            say(nodes, [`node ${id} ${on.kind}`, ...[...sets].map(([port, value]) => `${port}=${value}`)].join(' '));
        }
        const cables = joins(now, player, id);
        const notes = cables.find((line) => line.startsWith(`wire ${player}.notes `));
        const op = notes === undefined ? null : parseOp(notes);
        if (op?.op !== 'wire') return null;
        const own = rangeOf(now, id);
        // One that stands behind its track already is turned: a second in front of it would let nothing through.
        if (own !== undefined) {
            const { sets } = now.patch.nodes.get(own)!;
            const turn = (port: string, value?: number) => (value === undefined ? (sets.has(port) ? [`unset ${own}.${port}`] : []) : [`set ${own}.${port} ${value}`]);
            say(laid, ...turn('low', low), ...turn('high', high), ...cables);
        } else if (low === undefined && high === undefined) say(laid, ...cables);
        else {
            const range = mint(freeName(model, 'range', taken));
            say(nodes, [`node ${range} ${RANGE_KIND}`, ...(low === undefined ? [] : [`low=${low}`]), ...(high === undefined ? [] : [`high=${high}`])].join(' '));
            say(laid, `wire ${player}.notes -> ${range}.notes`, `wire ${range}.notes -> ${op.to}`, ...cables.filter((line) => line !== notes));
        }
        if (typeof on !== 'string') say(laid, ...instrumentHeard(now, id));
        last = id;
    }
    const stays = new Set(old.map(([to, from]) => `wire ${from} -> ${to}`).filter((line) => laid.includes(line)));
    const kept = new Set([...stays].map((line) => `unwire ${line.split(' -> ')[1]}`));
    const goOn = parts.some(({ on }) => typeof on === 'string' && left.has(on));
    return [...nodes, ...gone.filter((line) => !kept.has(line)), ...laid.filter((line) => !stays.has(line)), ...(goOn ? [] : dials({ ...model, patch: patchAfter(patch, nodes) }, player, left, last))];
}
