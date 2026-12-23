/**
 * What is added plays: the cables a person would draw right after, as patch
 * text ({@link planEdit}), so that adding and joining are one step and one undo.
 *
 * - An effect (one sound in, one out) goes behind the card the person points at
 *   or has chosen, else right before the speaker, so it is heard in what plays.
 * - An instrument (notes in, sound out) takes the keyboard (`keyboardInHand.ts`),
 *   and goes to the speaker beside what is there already: two cables in one
 *   socket add up (`joins.ts`). One that is played on its own card, a drum kit,
 *   leaves the keyboard to what it plays.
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

import { afterStrip, backstage, TRACK_KIND } from './backstage';
import { patchAfter, wiresInto } from './joins';
import { handLines, isInstrument, isNotes, isSound, kindOf, only, playerOf, plays } from './keyboardInHand';
import { PLAYED_BY_HAND, stepInput } from './liveFaces';
import { connectLines, freeId, startSets, type CoreModel } from './projection';
import { parseOp, splitRef, type Kind } from './protocol';

const SPEAKER = 'audio.out';
const RECORDER = 'audio.recorder';
const STEPS = 'note.steps';

/** What a new sequencer plays, in sixteenths, a rest where there is none: a melody on white keys, or a beat where it plays drums. */
const MELODY = [57, -1, 64, 60, -1, 67, 64, 60];
const BEAT = [36, 42, -1, 42, 38, 42, 36, 42];

/** The lines that add a node of `kind` where it plays, or null when nobody can say where that is. */
export function playsAtOnce(model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets: ReadonlyMap<string, number> = new Map(), beside?: string): string[] | null {
    const id = freeId(model, kind, claimed);
    const joins = joinsOf({ ...model, patch: patchAfter(model.patch, [`node ${id} ${kind}`]) }, id, beside);
    if (!joins.length) return null;
    const first = parseOp(joins[0]!);
    const player = first?.op === 'wire' ? kindOf(model, splitRef(first.to)[0])?.id : undefined;
    const set = startSets(kind, new Map([...firstSets(kind, player), ...sets]));
    return [[`node ${id} ${kind}`, ...[...set].map(([port, value]) => `${port}=${value}`)].join(' '), ...joins];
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
    return joinsOf(model, id, undefined, byHand).flatMap((line) => {
        const op = parseOp(line);
        const lines = op?.op === 'wire' ? connectLines({ ...model, patch }, op.from, op.to, claimed) : [line];
        patch = patchAfter(patch, lines);
        return lines;
    });
}

/** The cables of a node nothing is wired to yet. */
function joinsOf(model: CoreModel, id: string, beside?: string, byHand?: boolean): string[] {
    const spec = kindOf(model, id);
    if (!spec) return [];
    if (isEffect(spec)) return effectJoins(model, id, spec, beside);
    if (isInstrument(spec)) return instrumentJoins(model, id, spec, beside, byHand ?? PLAYED_BY_HAND.has(spec.id));
    if (changesNotes(spec)) return betweenJoins(model, id, spec, beside);
    if (waitsForSong(spec)) return sequencerJoins(model, id, spec, beside);
    if (spec.id === RECORDER) return recorderJoins(model, id, spec, beside);
    return waits(spec) ? toSpeaker(model, id, spec) : [];
}

const isEffect = (kind: Kind) => kind.in.filter(isSound).length === 1 && kind.out.filter(isSound).length === 1 && (kind.plugin ? !kind.plugin.instrument : !kind.in.some(isNotes));
/** Makes a sound, and nothing else, only when it is told to, by a trigger that nothing gives it by itself. */
const waits = (kind: Kind) => kind.out.length > 0 && kind.out.every(isSound) && kind.in.some((port) => port.flow === 'event' && !port.from) && !kind.in.some((port) => isSound(port) || isNotes(port));

/** Takes notes, gives notes and nothing else. */
const changesNotes = (kind: Kind) => kind.in.filter((port) => port.flow === 'event').length === 1 && kind.in.some(isNotes) && kind.out.length === 1 && kind.out.every(isNotes);
/** Plays notes of its own once the song plays: a sequencer. */
export const waitsForSong = (kind: Kind | undefined): boolean => Boolean(kind?.out.some(isNotes) && !kind.in.some(isNotes) && kind.in.some((port) => port.from === 'ctl.transport.playing'));

/** Whether a kind of sound is silent while nothing is wired into it: an instrument, a sample that waits, an effect. One that is told what to do, a looper, may play on what it holds. */
export const silentAlone = (kind: Kind | undefined): boolean => Boolean(kind && (isInstrument(kind) || waits(kind) || (kind.in.some(isSound) && !kind.in.some((port) => port.flow === 'event'))));

function effectJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const { from, to } = soundAt(model, beside);
    if (!from) return [];
    return [`wire ${from} -> ${id}.${spec.in.find(isSound)!.name}`, ...to.map((input) => `wire ${id}.${spec.out.find(isSound)!.name} -> ${input}`)];
}

/** The sound an effect goes on and the inputs that hear it: behind `beside`, else before the speaker. */
function soundAt(model: CoreModel, beside: string | undefined): { from?: string; to: string[] } {
    const chosen = beside === undefined ? undefined : kindOf(model, beside);
    const out = chosen?.out.find(isSound);
    if (out) {
        // Behind the fader of its track, as a cable drawn from the card.
        const from = afterStrip(model.patch, `${beside}.${out.name}`);
        const heard = [...model.patch.wires].flatMap(([to, source]) => (source === from ? [to] : []));
        const free = speakerIn(model);
        return { from, to: heard.length || !free || model.patch.wires.has(free) ? heard : [free] };
    }
    const speaker = chosen?.id === SPEAKER ? `${beside}.${chosen.in.find(isSound)!.name}` : speakerIn(model);
    const from = speaker && model.patch.wires.get(speaker);
    return from ? { from, to: [speaker] } : { to: [] };
}

function instrumentJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined, byHand: boolean): string[] {
    const chosen = beside !== undefined && kindOf(model, beside)?.out.some(isNotes) ? beside : undefined;
    const keyboard = chosen ?? playerOf(model);
    const player = byHand && !chosen && keyboard !== undefined && plays(model, keyboard) ? undefined : keyboard;
    const notes = player === undefined ? [] : handLines(model, player, id, true);
    // Played by nobody, it would only seem to work.
    return notes.length || byHand ? [...notes, ...toSpeaker(model, id, spec)] : [];
}

const instrumentsOf = (model: CoreModel): string[] => [...model.patch.nodes.keys()].filter((node) => isInstrument(kindOf(model, node)));

/** The instrument that is chosen, else the one the keyboard plays, else the only one; one that is hit by hand only where there is no other. */
function instrumentAt(model: CoreModel, beside: string | undefined): string | undefined {
    const all = instrumentsOf(model);
    if (beside !== undefined && all.includes(beside)) return beside;
    const byKeys = all.filter((node) => !PLAYED_BY_HAND.has(model.patch.nodes.get(node)!.kind));
    const player = playerOf(model);
    return only(byKeys.filter((node) => player !== undefined && hears(model, node, player))) ?? only(byKeys.length ? byKeys : all);
}

const notesInto = (model: CoreModel, node: string) => `${node}.${kindOf(model, node)!.in.find(isNotes)!.name}`;

/** The outputs whose notes come to an instrument, past the track of the song they are played through. */
function notesOutsInto(model: CoreModel, input: string): string[] {
    return wiresInto(model.patch, input).flatMap(({ from }) => {
        const [node] = splitRef(from);
        return model.patch.nodes.get(node)?.kind === TRACK_KIND ? notesOutsInto(model, `${node}.input`) : [from];
    });
}

/** Whether an instrument is played by `player`, with nothing in between but its track. */
const hears = (model: CoreModel, instrument: string, player: string): boolean => notesOutsInto(model, notesInto(model, instrument)).some((from) => splitRef(from)[0] === player);

function sequencerJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const instrument = instrumentAt(model, beside);
    return instrument === undefined ? [] : [`wire ${id}.${spec.out.find(isNotes)!.name} -> ${notesInto(model, instrument)}`];
}

/** Between what plays an instrument and the instrument: the player that is chosen, else the keyboard, else the only one. */
function betweenJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const chosen = beside !== undefined && kindOf(model, beside)?.out.some(isNotes) ? beside : undefined;
    const instrument = (chosen && only(instrumentsOf(model).filter((node) => hears(model, node, chosen)))) ?? instrumentAt(model, beside);
    if (instrument === undefined) return [];
    const outs = notesOutsInto(model, notesInto(model, instrument));
    const player = chosen ?? playerOf(model);
    const free = player && kindOf(model, player)!.out.find(isNotes);
    const from = outs.find((out) => splitRef(out)[0] === player) ?? (free ? `${player}.${free.name}` : only(outs));
    return from ? [`wire ${from} -> ${id}.${spec.in.find(isNotes)!.name}`, `wire ${id}.${spec.out.find(isNotes)!.name} -> ${notesInto(model, instrument)}`] : [];
}

/** Every sound that goes into the speaker, or the sound of the card that is chosen. */
function recorderJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const { from, to } = soundAt(model, beside);
    if (!from) return [];
    // Several that add up on the way are each heard: what adds them for the speaker is on no canvas.
    const speaker = to.find((input) => model.patch.wires.get(input) === from);
    const heard = speaker ? wiresInto(model.patch, speaker).map((wire) => wire.from) : [from];
    return heard.map((sound) => `wire ${sound} -> ${id}.${spec.in.find(isSound)!.name}`);
}

/** The cable that takes the sound of a new node to the speaker, beside what is heard there already. */
function toSpeaker(model: CoreModel, id: string, spec: Kind): string[] {
    const speaker = speakerIn(model);
    return speaker ? [`wire ${id}.${spec.out.find(isSound)!.name} -> ${speaker}`] : [];
}

/** The sound input of the only speaker of this level: the metronome's own is on no canvas. */
function speakerIn(model: CoreModel): string | undefined {
    const hidden = backstage(model.patch);
    const speaker = only([...model.patch.nodes].filter(([id, node]) => node.kind === SPEAKER && !hidden.has(id)));
    const input = model.kinds.get(SPEAKER)?.in.find(isSound);
    return speaker && input ? `${speaker[0]}.${input.name}` : undefined;
}
