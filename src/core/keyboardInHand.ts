/**
 * One keyboard for the whole song: its cable goes to the instrument in hand.
 * An instrument that is added takes it, and so does one that is chosen, by its
 * card, its track or a clip that is gone into, so each part is played alone and kept in a lane of its own.
 * What was played before stays in the song and plays on. A sampler takes it
 * with its first sound, not before: until then the keys play what goes on its pad.
 *
 * The cable moves by itself only while it is the one the app would have drawn:
 * from the only keyboard there is, to one instrument. One pulled out, a layer,
 * a split or a second keyboard is somebody's own patch, and stays.
 */

import { isMappedOutput } from '../midi/controls';
import { faceFor, useDevices } from '../midi/deviceStore';
import { trackOfClips } from '../song/chosen';
import { useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useGraphStore } from '../store/graphStore';
import { useTrackLaneViewStore } from '../store/trackLaneViewStore';
import { throughTrack, TRACK_KIND } from './backstage';
import { joinOf } from './cables';
import { patchAfter } from './joins';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreSession } from './CoreSession';
import { songId } from './coreSongNotes';
import { dialsAlong, textOf } from './deviceEdits';
import { freePads, hearsDrums } from './drumPads';
import { PADS } from './kindPorts';
import { PLAYED_BY_HAND } from './liveFaces';
import { MACHINE } from './machines';
import { isNotes, isSound, kindOf, notesInto, notesReach, only, playedBy, wiresOut } from './passes';
import { leavesKeys } from './playedByHand';
import type { CoreModel } from './projection';
import { splitRef, type Kind } from './protocol';

/** Whether notes go in and a sound of its own comes out, here or of the machine it plays. A plugin says itself that it is one: some take a sound in too. A track plays an instrument, or sounds, and is none itself. */
export const isInstrument = (kind: Kind | undefined): boolean => Boolean(kind && (kind.id === MACHINE || (kind.id !== TRACK_KIND && kind.in.some(isNotes) && kind.out.some(isSound) && (kind.plugin?.instrument || !kind.in.some(isSound)))));

/** A sampler with no sound yet: keys that went to it would be silent, just when a phrase is played for its first pad. */
export const isEmptySampler = ({ patch }: CoreModel, node: string): boolean => {
    const one = patch.nodes.get(node);
    const filled = (port: string) => /^zone\d+$/.test(port);
    return one?.kind === 'audio.sampler' && ![...one.sets].some(([port, value]) => filled(port) && value) && ![...patch.wires.keys()].some((to) => splitRef(to)[0] === node && filled(splitRef(to)[1]));
};

/** What a person plays: notes come out, and none go in. A sequencer plays them with the song, by itself. */
export const isPlayer = (kind: Kind | undefined): boolean => Boolean(kind?.out.some(isNotes) && kind.in.every((port) => port.flow === 'value' && port.from !== 'ctl.transport.playing'));

/** What has keys to play with: electronic drums play their drums, and no instrument that comes. */
const players = (model: CoreModel): string[] => [...model.patch.nodes.keys()].filter((node) => isPlayer(kindOf(model, node)) && !hearsDrums(model, node));

/** Whether there is a keyboard on this level. */
export const hasPlayer = (model: CoreModel): boolean => players(model).length > 0;

/** Whether a keyboard plays something. */
export const plays = (model: CoreModel, player: string): boolean => [...model.patch.wires.values()].some((from) => splitRef(from)[0] === player && splitRef(from)[1] !== PADS);

/** The only keyboard of this level, or the only one that plays something. */
export function playerOf(model: CoreModel): string | undefined {
    const all = players(model);
    return only(all) ?? only(all.filter((node) => plays(model, node)));
}

/** The instrument the keys play: one of them, where they play more. */
export function playedNow(model: CoreModel): string | undefined {
    const player = playerOf(model);
    const heads = player === undefined ? [] : [...model.patch.wires].filter(([, from]) => { const [node, output] = splitRef(from); return node === player && output === 'notes'; }).map(([to]) => splitRef(to)[0]);
    return heads.flatMap((head) => { const { on, ends } = notesReach(wiresOut(model.patch), head); return [head, ...on, ...ends]; }).find((node) => isInstrument(kindOf(model, node)));
}

/** The cables `player` has into `instrument`, or into the track that plays it: as {@link joinOf} gives them, whatever is wired there now. */
export function joins(model: CoreModel, player: string, instrument: string): string[] {
    const { wires, nodes } = model.patch;
    // Its notes go into what changes them first, such as the chords of one finger.
    const into = (input: string) => (input === 'notes' ? notesInto(model, instrument) : `${instrument}.${input}`);
    const trackOf = (input: string) => {
        const from = wires.get(into(input));
        const track = from && splitRef(from)[0];
        return track && nodes.get(track)?.kind === TRACK_KIND ? track : undefined;
    };
    const kind = kindOf(model, instrument);
    const free = (input: string) => !wires.has(into(input)) || trackOf(input) !== undefined;
    // What is set on it, no cable takes away: the pedal of pads is down.
    const set = nodes.get(instrument)?.sets;
    return joinOf(kindOf(model, player), kind, free).filter(([, input]) => !set?.has(input)).map(([output, input]) => {
        const track = trackOf(input);
        return `wire ${player}.${output} -> ${track ? `${track}.input` : into(input)}`;
    });
}

/** The knobs and faders of a controller go where its keys go. One that nothing is known of keeps what it turns. */
export function dials(model: CoreModel, player: string, left: ReadonlySet<string>, instrument: string): string[] {
    const face = faceFor(useDevices.getState(), textOf(model, player, 'name'));
    return face?.controls.length ? dialsAlong(model, player, face, left, instrument) : [];
}

/**
 * The lines that give `instrument` the cable of the keyboard `player`, taken
 * from what it plays now. None where it has it, or where the keyboard's cables
 * are not the app's to move; `beside` then joins it to what is played already.
 */
export function handLines(model: CoreModel, player: string, instrument: string, beside = false): string[] {
    // Its pads play it already: the keys stay where they are.
    const pads = [...model.patch.wires].find(([, from]) => from === `${player}.${PADS}`)?.[0];
    if (pads && [notesInto(model, instrument), throughTrack(model.patch, notesInto(model, instrument))].includes(pads)) return [];
    const outputs = new Set(kindOf(model, player)?.out.filter((port) => isNotes(port) && port.name !== PADS).map((port) => `${player}.${port.name}`));
    // What only shows the notes, such as a colour for each chord, plays nothing.
    const sounds = (node: string) => kindOf(model, node)?.out.some((port) => isNotes(port) || isSound(port));
    const heads = [...model.patch.wires].filter(([, from]) => outputs.has(from)).map(([to]) => splitRef(to)[0]).filter(sounds);
    const mine = joins(model, player, instrument);
    const head = only(heads);
    if (!head) return beside ? [...mine, ...(heads.length ? [] : dials(model, player, new Set(), instrument))] : [];
    const { on, ends } = notesReach(wiresOut(model.patch), head);
    const left = new Set([head, ...on, ...ends]);
    if (!mine.length || left.has(instrument)) return [];
    const kind = kindOf(model, player)?.id;
    const gone = [...model.patch.wires].flatMap(([to, from]) => {
        const [node, output] = splitRef(from);
        return node === player && output !== PADS && !isMappedOutput(kind, output) && left.has(splitRef(to)[0]) ? [`unwire ${to}`] : [];
    });
    // The keys go on from the drums; the pads stay on them.
    const drums = PLAYED_BY_HAND.has(kindOf(model, only([...ends]) ?? head)?.id ?? '') && freePads(model, player);
    const stay = drums ? [...model.patch.wires].flatMap(([to, from]) => (from === `${player}.notes` && left.has(splitRef(to)[0]) ? [`wire ${player}.${PADS} -> ${to}`] : [])) : [];
    return [...gone, ...mine, ...stay, ...dials(model, player, left, instrument)];
}

/**
 * `lines` with the keyboard handed on, where they take away the last thing it
 * plays: to the instrument that came in last of those that stay.
 */
export function handedOn(model: CoreModel, lines: readonly string[]): string[] {
    const player = lines.length ? playerOf(model) : undefined;
    if (!player) return [...lines];
    const after = { ...model, patch: patchAfter(model.patch, lines) };
    // A cable pulled out leaves its instrument: that is what was asked for.
    const lost = [...model.patch.nodes.keys()].some((node) => !after.patch.nodes.has(node) && isInstrument(kindOf(model, node)));
    if (!lost || !after.patch.nodes.has(player) || !plays(model, player) || plays(after, player)) return [...lines];
    const next = [...after.patch.nodes.keys()].filter((node) => isInstrument(kindOf(after, node))).at(-1);
    return next ? [...lines, ...handLines(after, player, next, true)] : [...lines];
}

/** `lines` with the keyboard joined to the instrument they bring, where it plays nothing yet. */
export function givenToNew(model: CoreModel, lines: readonly string[]): string[] {
    const player = lines.length ? playerOf(model) : undefined;
    if (!player || plays(model, player)) return [...lines];
    const after = { ...model, patch: patchAfter(model.patch, lines) };
    const next = [...after.patch.nodes.keys()].filter((node) => !model.patch.nodes.has(node) && isInstrument(kindOf(after, node))).at(-1);
    return next && after.patch.nodes.has(player) ? [...lines, ...handLines(after, player, next, true)] : [...lines];
}

/** The instrument that was just chosen: by its track alone, or by its card alone. */
export function chosenInstrument(model: CoreModel, chosen: { node?: string; track?: string }): string | undefined {
    const id = chosen.track === undefined ? chosen.node : only(playedBy(wiresOut(model.patch), songId(chosen.track)));
    if (id === undefined || !isInstrument(kindOf(model, id))) return undefined;
    return chosen.track !== undefined || !(isEmptySampler(model, id) || leavesKeys(model.patch, id, playerOf(model))) ? id : undefined;
}

/** Give the keyboard to an instrument. No edit of the person's: undo passes over it. */
export function giveKeyboard(session: CoreSession, binding: Pick<CoreGraphBinding, 'applyEdit'>, chosen: { node?: string; track?: string }): void {
    // The part being recorded stays with the instrument it was begun on.
    if (useArrangementStore.getState().isRecording) return;
    const linesIn = (model: CoreModel) => {
        const player = playerOf(model);
        const instrument = chosenInstrument(model, chosen);
        const lines = player && instrument ? handLines(model, player, instrument) : [];
        return lines.length ? lines : null;
    };
    if (linesIn(session)) void binding.applyEdit(linesIn, 'Play', { aside: true });
}

/** Give the keyboard to what the person chooses. */
export function attachKeyboardInHand(session: CoreSession, binding: Pick<CoreGraphBinding, 'applyEdit'>): () => void {
    /** A track chosen as it was made: it has its instrument in a moment. */
    let coming: string | undefined;
    const isThere = (track: string) => session.patch.nodes.has(songId(track));
    const give = (chosen: { node?: string; track?: string }) => {
        coming = chosen.track !== undefined && !isThere(chosen.track) ? chosen.track : undefined;
        giveKeyboard(session, binding, chosen);
    };
    const offs = [
        session.on('settled', () => { if (coming !== undefined && isThere(coming)) give({ track: coming }); }),
        useGraphStore.subscribe(({ selectedNodeIds }, before) => {
            if (selectedNodeIds !== before.selectedNodeIds && selectedNodeIds.size === 1) give({ node: [...selectedNodeIds][0]! });
        }),
        useEditingContextStore.subscribe(({ viewports }, before) => {
            const { trackIds, clipIds } = viewports.arrangement.selection;
            const had = before.viewports.arrangement.selection;
            if (trackIds !== had.trackIds && trackIds.length === 1) give({ track: trackIds[0]! });
            else if (clipIds !== had.clipIds && clipIds.length) {
                const track = trackOfClips(clipIds);
                if (track) give({ track });
            }
        }),
        // Inside a clip, what is played goes into it.
        useTrackLaneViewStore.subscribe(({ inside }, before) => {
            if (inside && inside !== before.inside) give({ track: inside.trackId });
        }),
    ];
    return () => offs.forEach((off) => off());
}
