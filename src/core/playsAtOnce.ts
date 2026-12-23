/**
 * What is added plays: the cables a person would draw right after, as patch
 * text ({@link planEdit}), so that adding and joining are one step and one undo.
 *
 * - An effect (one sound in, one out) goes behind the card the person points at
 *   or has chosen, else right before the speaker, so it is heard in what plays.
 * - An instrument (notes in, sound out) hears the keyboard, and goes to the
 *   speaker beside what is there already. One that is played on its own card, a
 *   drum kit, leaves the keyboard to what it plays: nobody wants a drum with
 *   every note of the synth.
 * - A sound that waits to be started (a sample) goes to the speaker the same way.
 * - What changes notes on their way (an arpeggiator) goes between the keyboard
 *   and the instrument, as an effect goes on a sound.
 * - A sequencer plays the instrument, beside the keyboard, with a pattern to
 *   begin with. It waits for the song, so nothing sounds before Play.
 * - A recorder listens to what goes into the speaker, or to the card that is
 *   chosen: beside it, not in between.
 *
 * Only where there is one answer: with two speakers, two keyboards or two
 * instruments and none of them chosen, the card stays loose. So does anything
 * else, a tone above all: it would sound by itself. So would a microphone, into
 * the speaker beside it.
 */

import { backstage, TRACK_KIND } from './backstage';
import { joinOf } from './cables';
import { patchAfter, wiresInto } from './joins';
import { PLAYED_BY_HAND, stepInput } from './liveFaces';
import { connectLines, freeId, type CoreModel } from './projection';
import { splitRef, type Kind, type KindPort } from './protocol';

const SPEAKER = 'audio.out';
const RECORDER = 'audio.recorder';
const STEPS = 'note.steps';

/** What a new sequencer plays, in sixteenths, a rest where there is none: a melody on white keys, or a beat where it plays drums. */
const MELODY = [57, -1, 64, 60, -1, 67, 64, 60];
const BEAT = [36, 42, -1, 42, 38, 42, 36, 42];

const isSound = (port: KindPort) => port.flow === 'stream' && port.type === 'audio';
const isNotes = (port: KindPort) => port.flow === 'event' && port.type === 'note';

/** The one item there is, or nothing. */
const only = <T>(items: readonly T[]): T | undefined => (items.length === 1 ? items[0] : undefined);

/** An output and the input it goes to. */
type Cable = [from: string, to: string];

/** The text that adds a node of `kind` where it plays, or null when nobody can say where that is. */
export function playsAtOnce(model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets: ReadonlyMap<string, number> = new Map(), beside?: string): string[] | null {
    const id = freeId(model, kind, claimed);
    const cables = cablesFor(model, id, kind, beside);
    if (!cables.length) return null;
    const player = kindOf(model, splitRef(cables[0]![1])[0])?.id;
    return [[`node ${id} ${kind}`, ...[...firstSets(kind, player), ...sets].map(([port, value]) => `${port}=${value}`)].join(' '), ...cables.map(([from, to]) => `wire ${from} -> ${to}`)];
}

/** What a new node of a kind is set to, so that it has something to play: `plays` is the kind of what it plays. */
export function firstSets(kind: string, plays = ''): ReadonlyMap<string, number> {
    if (kind !== STEPS) return new Map();
    const pattern = PLAYED_BY_HAND.has(plays) ? BEAT : MELODY;
    return new Map([...pattern.map((key, i): [string, number] => [stepInput(i + 1), key]), ['beats', 0.25]]);
}

/** The lines that join a node of the patch, which nothing is wired to yet, to what plays there; `byHand` when it is hit on its card. None when nobody can say where. */
export function joinLines(model: CoreModel, claimed: ReadonlySet<string>, id: string, byHand?: boolean): string[] {
    let patch = model.patch;
    return cablesFor(model, id, patch.nodes.get(id)?.kind ?? '', undefined, byHand).flatMap(([from, to]) => {
        const lines = connectLines({ ...model, patch }, from, to, claimed);
        patch = patchAfter(patch, lines);
        return lines;
    });
}

function cablesFor(model: CoreModel, id: string, kind: string, beside?: string, byHand = PLAYED_BY_HAND.has(kind)): Cable[] {
    const spec = model.kinds.get(kind);
    if (!spec) return [];
    if (isEffect(spec)) return effectCables(model, id, spec, beside);
    if (isInstrument(spec)) return instrumentCables(model, id, spec, beside, byHand);
    if (changesNotes(spec)) return betweenCables(model, id, spec, beside);
    if (waitsForSong(spec)) return sequencerCables(model, id, spec, beside);
    if (kind === RECORDER) return recorderCables(model, id, spec, beside);
    return waits(spec) ? toSpeaker(model, id, spec) : [];
}

const isEffect = (kind: Kind) => kind.in.filter(isSound).length === 1 && kind.out.filter(isSound).length === 1 && !kind.in.some(isNotes);
const isInstrument = (kind: Kind) => kind.in.some(isNotes) && kind.out.some(isSound) && !kind.in.some(isSound);
/** Makes a sound, and nothing else, only when it is told to, by a trigger that nothing gives it by itself. */
const waits = (kind: Kind) => kind.out.length > 0 && kind.out.every(isSound) && kind.in.some((port) => port.flow === 'event' && !port.from) && !kind.in.some((port) => isSound(port) || isNotes(port));

/** Takes notes, gives notes and nothing else. */
const changesNotes = (kind: Kind) => kind.in.filter((port) => port.flow === 'event').length === 1 && kind.in.some(isNotes) && kind.out.length === 1 && kind.out.every(isNotes);
/** Plays notes of its own once the song plays: a sequencer. */
export const waitsForSong = (kind: Kind | undefined): boolean => Boolean(kind?.out.some(isNotes) && !kind.in.some(isNotes) && kind.in.some((port) => port.from === 'ctl.transport.playing'));

/** Whether a kind of sound is silent while nothing is wired into it: an instrument, a sample that waits, an effect. One that is told what to do, a looper, may play on what it holds. */
export const silentAlone = (kind: Kind | undefined): boolean => Boolean(kind && (isInstrument(kind) || waits(kind) || (kind.in.some(isSound) && !kind.in.some((port) => port.flow === 'event'))));

function effectCables(model: CoreModel, id: string, spec: Kind, beside: string | undefined): Cable[] {
    const { from, to } = soundAt(model, beside);
    if (!from) return [];
    return [[from, `${id}.${spec.in.find(isSound)!.name}`], ...to.map((input): Cable => [`${id}.${spec.out.find(isSound)!.name}`, input])];
}

/** The sound an effect goes on and the inputs that hear it: behind `beside`, else before the speaker. */
function soundAt(model: CoreModel, beside: string | undefined): { from?: string; to: string[] } {
    const chosen = beside === undefined ? undefined : kindOf(model, beside);
    const out = chosen?.out.find(isSound);
    if (out) {
        const from = `${beside}.${out.name}`;
        const heard = [...model.patch.wires].flatMap(([to, source]) => (source === from ? [to] : []));
        const free = speakerIn(model);
        return { from, to: heard.length || !free || model.patch.wires.has(free) ? heard : [free] };
    }
    const speaker = chosen?.id === SPEAKER ? `${beside}.${chosen.in.find(isSound)!.name}` : speakerIn(model);
    const from = speaker && model.patch.wires.get(speaker);
    return from ? { from, to: [speaker] } : { to: [] };
}

function instrumentCables(model: CoreModel, id: string, spec: Kind, beside: string | undefined, byHand: boolean): Cable[] {
    const chosen = beside !== undefined && kindOf(model, beside)?.out.some(isNotes) ? beside : undefined;
    const keyboard = chosen ?? playerOf(model);
    const player = byHand && !chosen && keyboard !== undefined && plays(model, keyboard) ? undefined : keyboard;
    // What is set on it already, no cable takes away: the pedal of pads is down.
    const sets = model.patch.nodes.get(id)?.sets;
    const notes = player === undefined ? [] : joinOf(kindOf(model, player), spec, () => true).filter(([, input]) => !sets?.has(input)).map(([output, input]): Cable => [`${player}.${output}`, `${id}.${input}`]);
    // Played by nobody, it would only seem to work.
    return notes.length || byHand ? [...notes, ...toSpeaker(model, id, spec)] : [];
}

/** The instruments of this level. A track of the song takes notes and gives sound too, and is none. */
const instrumentsOf = (model: CoreModel): string[] => [...model.patch.nodes.keys()].filter((node) => {
    const kind = kindOf(model, node);
    return kind !== undefined && kind.id !== TRACK_KIND && isInstrument(kind);
});

/** The instrument that is chosen, or the only one; one that is hit by hand only where there is no other. */
function instrumentAt(model: CoreModel, beside: string | undefined): string | undefined {
    const all = instrumentsOf(model);
    if (beside !== undefined && all.includes(beside)) return beside;
    const byKeys = all.filter((node) => !PLAYED_BY_HAND.has(model.patch.nodes.get(node)!.kind));
    return only(byKeys.length ? byKeys : all);
}

const notesInto = (model: CoreModel, node: string) => `${node}.${kindOf(model, node)!.in.find(isNotes)!.name}`;

function sequencerCables(model: CoreModel, id: string, spec: Kind, beside: string | undefined): Cable[] {
    const instrument = instrumentAt(model, beside);
    return instrument === undefined ? [] : [[`${id}.${spec.out.find(isNotes)!.name}`, notesInto(model, instrument)]];
}

/** The outputs whose notes come to an instrument, past the track of the song they are played through. */
function notesOutsInto(model: CoreModel, input: string): string[] {
    return wiresInto(model.patch, input).flatMap(({ from }) => {
        const [node] = splitRef(from);
        return model.patch.nodes.get(node)?.kind === TRACK_KIND ? notesOutsInto(model, `${node}.input`) : [from];
    });
}

/** Between what plays an instrument and the instrument: the player that is chosen, else the keyboard, else the only one. */
function betweenCables(model: CoreModel, id: string, spec: Kind, beside: string | undefined): Cable[] {
    const chosen = beside !== undefined && kindOf(model, beside)?.out.some(isNotes) ? beside : undefined;
    const playedBy = (player: string) => only(instrumentsOf(model).filter((node) => notesOutsInto(model, notesInto(model, node)).some((from) => splitRef(from)[0] === player)));
    const instrument = (chosen && playedBy(chosen)) ?? instrumentAt(model, beside);
    if (instrument === undefined) return [];
    const outs = notesOutsInto(model, notesInto(model, instrument));
    const player = chosen ?? playerOf(model);
    const free = player && kindOf(model, player)!.out.find(isNotes);
    const from = outs.find((out) => splitRef(out)[0] === player) ?? (free ? `${player}.${free.name}` : only(outs));
    return from ? [[from, `${id}.${spec.in.find(isNotes)!.name}`], [`${id}.${spec.out.find(isNotes)!.name}`, notesInto(model, instrument)]] : [];
}

/** Every sound that goes into the speaker, or the sound of the card that is chosen. */
function recorderCables(model: CoreModel, id: string, spec: Kind, beside: string | undefined): Cable[] {
    const { from, to } = soundAt(model, beside);
    if (!from) return [];
    // Several that add up on the way are each heard: what adds them for the speaker is on no canvas.
    const speaker = to.find((input) => model.patch.wires.get(input) === from);
    const heard = speaker ? wiresInto(model.patch, speaker).map((wire) => wire.from) : [from];
    return heard.map((sound) => [sound, `${id}.${spec.in.find(isSound)!.name}`]);
}

/** The cable that takes the sound of a new node to the speaker, beside what is heard there already. */
function toSpeaker(model: CoreModel, id: string, spec: Kind): Cable[] {
    const speaker = speakerIn(model);
    return speaker ? [[`${id}.${spec.out.find(isSound)!.name}`, speaker]] : [];
}

const kindOf = (model: CoreModel, node: string): Kind | undefined => model.kinds.get(model.patch.nodes.get(node)?.kind ?? '');

/** The only keyboard of this level, or the only one that plays something. */
function playerOf(model: CoreModel): string | undefined {
    const players = [...model.patch.nodes.keys()].filter((node) => {
        const kind = kindOf(model, node);
        return kind?.out.some(isNotes) && kind.in.every((port) => port.flow === 'value');
    });
    return only(players) ?? only(players.filter((node) => plays(model, node)));
}

const plays = (model: CoreModel, player: string): boolean => [...model.patch.wires.values()].some((from) => splitRef(from)[0] === player);

/** The sound input of the only speaker of this level: the metronome's own is on no canvas. */
function speakerIn(model: CoreModel): string | undefined {
    const hidden = backstage(model.patch);
    const speaker = only([...model.patch.nodes].filter(([id, node]) => node.kind === SPEAKER && !hidden.has(id)));
    const input = model.kinds.get(SPEAKER)?.in.find(isSound);
    return speaker && input ? `${speaker[0]}.${input.name}` : undefined;
}
