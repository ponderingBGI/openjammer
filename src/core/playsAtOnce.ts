/**
 * What is added plays: the cables a person would draw right after, as patch
 * text ({@link planEdit}), so that adding and joining are one step and one undo.
 *
 * - An effect (one sound in, one out) goes behind the card the person points at
 *   or has chosen, else right before the speaker, so it is heard in what plays.
 *   With the head of a lane chosen it goes on that track, behind what is on it
 *   already, and on a group's for all that is in it.
 *   One that listens to a second sound, a duck, hears the drum kit there is.
 *   A looper behind a microphone nobody hears goes to the speaker with what it
 *   recorded, and leaves out the voice as it is sung: that would howl. An input
 *   that is called something else, a guitar, is heard as it is played.
 * - The master goes last, right before the speaker, and all else before it (`master.ts`).
 * - An instrument (notes in, sound out) takes the keyboard (`keyboardInHand.ts`),
 *   and goes to the speaker beside what is there already: two cables in one
 *   socket add up (`joins.ts`). Where a looper loops an instrument already it goes in there
 *   too: what is played next is laid over the loop. One that is played on its own card (`playedByHand.ts`)
 *   leaves the keyboard to what it plays, and so does a sampler with no sound yet;
 *   a drum kit is played by the pads of a controller. A `midi.out` takes the
 *   keyboard too, and the one machine that is plugged in.
 * - A sound that waits to be started (a sample, a song) goes to the speaker the same way.
 * - A Decks takes what goes on by itself as its first row, and leaves what is
 *   played by hand beside it.
 * - The first sound on a canvas brings its speaker ({@link playsOnCanvas}), and
 *   the first speaker hears what is there. A keyboard plays the instrument nothing plays yet.
 * - What changes notes on their way (a chord for each key, an arpeggio) goes
 *   right before the instrument, behind its track: what is kept is what the hand did.
 * - A sequencer plays the instrument, beside the keyboard, with a pattern to
 *   begin with. It waits for the song, so nothing sounds before Play.
 * - A recorder listens to the card that is chosen, beside it and not in
 *   between. With none chosen it needs no cable: it hears what the speaker does.
 * - A tuner listens beside too, to the card that is chosen or to the microphone,
 *   and brings one where there is none.
 * - A light show brings the lamps it lights, and lamps a light show.
 * - What talks to the assistant takes the microphone, before all that hears it, and answers in
 *   the headphones, over what is heard there already. It brings what there is none of. A
 *   microphone nobody hears stays unheard.
 *
 * The instrument is the chosen one, or the one that is heard in the chosen effect.
 *
 * Only where there is one answer: with two speakers, two keyboards or two
 * instruments and none of them chosen, the card stays loose. So does anything
 * else, a tone above all: it would sound by itself. So would a microphone, into
 * the speaker beside it.
 */

import { afterStrip, backstage, TRACK_KIND } from './backstage';
import { LOOPER, turnedLike } from './effectsLike';
import { mixesOf } from './faderLast';
import { playsAlone, tracksToCome } from './decks';
import { controllerWithPads } from './drumPads';
import { LAMPS, LIGHT_SHOW } from './lamps';
import { hears as hearing, jointsOf, ownMixLines, patchAfter, wiresInto } from './joins';
import { handLines, hasPlayer, isEmptySampler, isInstrument, isPlayer, playerOf, plays } from './keyboardInHand';
import { PADS, stepInput } from './kindPorts';
import { PLAYED_BY_HAND } from './liveFaces';
import { MACHINE, machineMeant } from './machines';
import { heardThrough, MASTER, masterOf } from './master';
import { MORPH_KIND } from './morph';
import { leavesKeys, playedByHand } from './playedByHand';
import { EARS, effectOf, endOf, isNotes, isSound, kindOf, noteEffectOf, only, outForEars, playedBy, SWITCH, wiresOut } from './passes';
import { chosenName, connectLines, freeId, freeName, givenName, startSets, type CoreModel } from './projection';
import { parseOp, quoteText, splitRef, type Kind } from './protocol';

const SPEAKER = 'audio.out';
const RECORDER = 'audio.recorder';
/** It says where its song is beside the sound it makes. */
export const PLAYER = 'audio.player';
const STEPS = 'note.steps';
const CUE = 'audio.cue';
const TUNER = 'audio.tuner';
const DECKS = 'audio.decks';
const TALKBACK = 'audio.talkback';
const MICROPHONE = 'audio.in';

/** What a new sequencer plays, in sixteenths, a rest where there is none: a melody on white keys, or a beat where it plays drums. */
const MELODY = [57, -1, 64, 60, -1, 67, 64, 60];
const BEAT = [36, 42, -1, 42, 38, 42, 36, 42];

/** The lines that add a node of `kind` where it plays, or null when nobody can say where that is. */
export function playsAtOnce(model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets: ReadonlyMap<string, number | string> = new Map(), beside?: string, id = freeId(model, kind, claimed)): string[] | null {
    const joins = joinsOf({ ...model, patch: patchAfter(model.patch, [[`node ${id} ${kind}`, ...[...sets].map(([port, value]) => `${port}=${value}`)].join(' ')]) }, id, beside);
    if (!joins.length) return null;
    const first = parseOp(joins[0]!);
    const player = first?.op === 'wire' ? kindOf(model, splitRef(first.to)[0])?.id : undefined;
    const quiet: [string, number][] = kind === LOOPER && unheardInputs(model, beside).some((input) => isVoice(model, input)) ? [['dry', 0]] : [];
    const set = startSets(kind, new Map([...firstSets(kind, player), ...quiet, ...sets]));
    return [[`node ${id} ${kind}`, ...[...set].map(([port, value]) => `${port}=${value}`)].join(' '), ...joins];
}

/**
 * The same on the canvas itself, whose first sound brings the speaker it is
 * heard at: without one it would be played and nobody would hear it. Inside a
 * group the panel is the way out.
 */
export function playsOnCanvas(model: CoreModel, claimed: ReadonlySet<string>, kind: string, sets?: ReadonlyMap<string, number | string>, beside?: string, id = freeId(model, kind, claimed)): string[] | null {
    if (kind !== SPEAKER && model.kinds.has(SPEAKER) && !speakersOf(model).length) {
        const out = freeId(model, SPEAKER, new Set([...claimed, id]));
        const speaker = `node ${out} ${SPEAKER}`;
        const lines = playsAtOnce({ ...model, patch: patchAfter(model.patch, [speaker]) }, claimed, kind, sets, beside, id);
        if (lines?.some((line) => line.includes(` -> ${out}.`))) return [lines[0]!, speaker, ...lines.slice(1)];
    }
    return playsAtOnce(model, claimed, kind, sets, beside, id);
}

/** What a new node of a kind is set to, so that it has something to play: `plays` is the kind of what it plays. */
export function firstSets(kind: string, plays = ''): ReadonlyMap<string, number> {
    // What is heard is the mood on its left: it stands on the right, where the other one is made.
    if (kind === MORPH_KIND) return new Map([['at', 1]]);
    // As long as a new looper has always been: its tape shows how far a take has got.
    if (kind === LOOPER) return new Map([['length', 10]]);
    if (kind !== STEPS) return new Map();
    const pattern = PLAYED_BY_HAND.has(plays) ? BEAT : MELODY;
    return new Map([...pattern.map((key, i): [string, number] => [stepInput(i + 1), key]), ['beats', 0.25]]);
}

/**
 * The lines by which copies are heard where the originals are, beside them:
 * `names` has the copy of each, in a model that has both.
 */
export function heardToo(model: CoreModel, claimed: ReadonlySet<string>, names: ReadonlyMap<string, string>): string[] {
    const joints = jointsOf(model.patch);
    const lines: string[] = [];
    let patch = model.patch;
    for (const [node, copy] of names) {
        for (const { name } of kindOf(model, node)?.out.filter((port) => isSound(port) && port.name !== EARS) ?? []) {
            const heard = afterStrip(model.patch, `${node}.${name}`);
            const inputs = [...model.patch.wires].flatMap(([to, from]) => (from === heard ? [endOf(joints, to)] : []));
            for (const to of new Set(inputs)) {
                const [target] = splitRef(to);
                if (names.has(target) || model.patch.nodes.get(target)?.kind === TRACK_KIND) continue;
                const more = connectLines({ ...model, patch }, `${copy}.${name}`, to, claimed);
                patch = patchAfter(patch, more);
                lines.push(...more);
            }
        }
    }
    return lines;
}

/**
 * The lines that copy an effect: behind the original, for beside it the same
 * sound would only be louder. What turns the original turns the copy too, each
 * through joints of its own: one of two dials would be a card. Null for what is
 * no effect, and where the original is not heard. `on` puts it on what plays
 * there instead, off and under a name of its own, and `was` has the original
 * where `model` has it no more.
 */
export function copyBehind(model: CoreModel, claimed: ReadonlySet<string>, node: string, on?: { beside: string; id: string }, was = model): string[] | null {
    const passes = effectOf(kindOf(was, node));
    const { kind, sets } = was.patch.nodes.get(node)!;
    const lines = passes ? playsAtOnce(model, claimed, kind, on ? new Map<string, number | string>([...sets, [SWITCH, 0]]) : sets, on?.beside ?? node, on?.id) : null;
    if (!lines) return null;
    const copy = lines[0]!.split(' ')[1]!;
    const taken = new Set([...claimed, copy]);
    return [...lines, ...turnedLike(was.patch, model.patch, node, copy, passes!.in.name, (base) => {
        const own = freeName(model, base, taken);
        taken.add(own);
        return own;
    })];
}

/** The lines that join a node of the patch, which nothing is wired to yet, to what plays there. None when nobody can say where. */
export const joinLines = (model: CoreModel, claimed: ReadonlySet<string>, id: string): string[] => cabled(model, claimed, joinsOf(model, id));

/** The same lines, with every cable beside those that are in its socket already. */
export function cabled(model: CoreModel, claimed: ReadonlySet<string>, wanted: readonly string[]): string[] {
    let patch = model.patch;
    return wanted.flatMap((line) => {
        const op = parseOp(line);
        const lines = op?.op === 'wire' ? connectLines({ ...model, patch }, op.from, op.to, claimed) : [line];
        patch = patchAfter(patch, lines);
        return lines;
    });
}

/** The cables of a node nothing is wired to yet. */
function joinsOf(model: CoreModel, id: string, beside?: string): string[] {
    const spec = kindOf(model, id);
    if (!spec) return [];
    if (spec.id === MASTER) return masterJoins(model, id);
    if (spec.id === TUNER) return tunerJoins(model, id, spec, beside);
    if (spec.id === TALKBACK) return talkbackJoins(model, id, spec, beside);
    if (spec.id === DECKS) return decksJoins(model, id, spec, beside);
    if (effectOf(spec)) return effectJoins(model, id, spec, beside);
    if (noteEffectOf(spec)) return noteJoins(model, id, spec, beside);
    if (spec.id === MACHINE) return machineJoins(model, id, beside);
    if (isInstrument(spec)) return instrumentJoins(model, id, spec, beside);
    if (waitsForSong(spec)) return sequencerJoins(model, id, spec, beside);
    if (spec.id === CUE) return cueJoins(model, id, spec, beside);
    if (spec.id === RECORDER) return recorderJoins(model, id, spec, beside);
    if (spec.id === LIGHT_SHOW || spec.id === LAMPS) return lightJoins(model, id, spec, beside);
    if (spec.id === SPEAKER) return speakerJoins(model, id);
    if (isPlayer(spec)) return keyboardJoins(model, id, beside);
    return waits(spec) ? toSpeaker(model, id, spec) : [];
}

/** A light show has lamps, and lamps have light: each brings the other where there is none that is free. Lamps show the picture that is chosen. */
function lightJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const free = (kind: string, taken: (node: string) => boolean) => [...model.patch.nodes].find(([node, own]) => own.kind === kind && node !== id && !taken(node))?.[0];
    if (spec.id === LIGHT_SHOW) {
        const lamps = free(LAMPS, (node) => model.patch.wires.has(`${node}.picture`));
        const to = lamps ?? freeId(model, LAMPS);
        return [...(lamps ? [] : [`node ${to} ${LAMPS}`]), `wire ${id}.picture -> ${to}.picture`];
    }
    const chosen = beside === undefined ? undefined : kindOf(model, beside)?.out.find((port) => port.type === 'picture');
    if (chosen) return [`wire ${beside}.${chosen.name} -> ${id}.picture`];
    const given = new Set([...model.patch.wires.values()].map((from) => splitRef(from)[0]));
    const show = free(LIGHT_SHOW, (node) => given.has(node));
    const from = show ?? freeId(model, LIGHT_SHOW);
    return [...(show ? [] : [`node ${from} ${LIGHT_SHOW}`]), `wire ${from}.picture -> ${id}.picture`];
}

/** Makes a sound, and nothing else, only when it is told to, by a trigger that nothing gives it by itself. */
const waits = (kind: Kind) => (kind.id === PLAYER || (kind.out.length > 0 && kind.out.every(isSound))) && kind.in.some((port) => port.flow === 'event' && !port.from) && !kind.in.some((port) => isSound(port) || isNotes(port));

/** Plays notes of its own once the song plays: a sequencer. */
export const waitsForSong = (kind: Kind | undefined): boolean => Boolean(kind?.out.some(isNotes) && !kind.in.some(isNotes) && kind.in.some((port) => port.from === 'ctl.transport.playing'));

/** Whether a kind of sound is silent while nothing is wired into it: an instrument, a sample that waits, an effect. One that is told what to do, a looper, may play on what it holds. */
export const silentAlone = (kind: Kind | undefined): boolean => Boolean(kind && (isInstrument(kind) || waits(kind) || (kind.in.some(isSound) && !kind.in.some((port) => port.flow === 'event'))));

function effectJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const { in: into, out } = effectOf(spec)!;
    const heardAt = soundAt(model, beside);
    if (!heardAt.from) return [];
    const speaker = spec.id === LOOPER && unheardInputs(model, beside).length ? speakerIn(model) : undefined;
    const place = speaker ? { ...heardAt, to: [speaker] } : heardAt;
    const ears = spec.in.filter((port) => isSound(port) && port !== into);
    const drums = ears.length ? only([...model.patch.nodes].filter(([, { kind }]) => PLAYED_BY_HAND.has(kind)).map(([node]) => node)) : undefined;
    const beat = drums === undefined ? undefined : kindOf(model, drums)?.out.find(isSound);
    const { from, to } = beat ? besideDrums(model, drums!, place) : place;
    // It steps back for the drums where they are not in what steps back.
    const heard = beat && !comesFrom(model, splitRef(from!)[0], drums!) ? [`wire ${drums}.${beat.name} -> ${id}.${ears[0]!.name}`] : [];
    return [`wire ${from} -> ${id}.${into.name}`, ...to.map((input) => `wire ${id}.${out.name} -> ${input}`), ...heard];
}

/** The sound inputs in what the card pointed at gives, where that goes nowhere yet. */
function unheardInputs(model: CoreModel, beside: string | undefined): string[] {
    if (beside === undefined || soundAt(model, beside).to.some((input) => model.patch.wires.has(input))) return [];
    return [...model.patch.nodes].flatMap(([node, { kind }]) => (kind === MICROPHONE && comesFrom(model, beside, node) ? [node] : []));
}

/** An input is a microphone until it is called something else. */
const isVoice = (model: CoreModel, input: string) => /mic|voice|vocal|sing/i.test(givenName(model.layout, input) ?? chosenName(model.kinds, kindOf(model, input), input) ?? 'mic');

/** Last of all, once. A speaker that is one track's own becomes everyone's: the track's level goes before the master, or it would turn what comes after too. */
function masterJoins(model: CoreModel, id: string): string[] {
    const speaker = speakerOf(model);
    if (speaker === undefined || masterOf(model.patch, speaker) !== undefined) return [];
    const alone = ownMixLines(model.patch, `${speaker}.audio`, (base) => freeId(model, base, new Set([id])));
    const from = patchAfter(model.patch, alone).wires.get(`${speaker}.audio`);
    return from ? [...alone, `wire ${from} -> ${id}.audio`, `wire ${id}.audio -> ${speaker}.audio`] : [];
}

/** Whether `node` is heard in the sound of `card`. */
function comesFrom(model: CoreModel, card: string, node: string): boolean {
    const [seen, left] = [new Set<string>(), [card]];
    for (let at = left.pop(); at !== undefined; at = left.pop()) {
        if (at === node) return true;
        if (seen.has(at)) continue;
        seen.add(at);
        for (const { name } of kindOf(model, at)?.in.filter(isSound) ?? []) {
            const from = model.patch.wires.get(`${at}.${name}`);
            if (from) left.push(splitRef(from)[0]);
        }
    }
    return false;
}

/** Where the drums are added to other sound right there, the place of that sound before they are. */
function besideDrums(model: CoreModel, drums: string, place: SoundPlace): SoundPlace {
    const node = splitRef(place.from!)[0];
    if (!jointsOf(model.patch).has(node)) return place;
    const sides = [...model.patch.wires].filter(([to]) => splitRef(to)[0] === node);
    const others = sides.filter(([, from]) => !comesFrom(model, splitRef(from)[0], drums));
    const other = others.length < sides.length ? only(others) : undefined;
    return other ? { from: other[1], to: [other[0]] } : place;
}

/**
 * What goes on by itself, a song or a beat, is its first row, so that the next
 * song comes after that. What is played by hand stays beside it, straight to
 * the speaker: in a row it would be silent as soon as a song comes in. So does
 * a looper, which lets the hand through, and a track that hands play into,
 * whatever it has of them already.
 */
function decksJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const { from, to } = soundAt(model, beside);
    const heard = toSpeaker(model, id, spec);
    if (!from || !to.length) return heard;
    const songs = [...model.patch.nodes].flatMap(([node, { kind }]) => (kind === PLAYER ? [node] : []));
    const tracks = model.song ? tracksToCome(model.song, 0, true).filter((track) => !model.patch.wires.has(`${track}.input`)) : [];
    const sounding = new Set([...songs, ...tracks]);
    const goesOn = (source: string) => playsAlone(model, source, sounding);
    const [input] = to;
    const sources = to.length === 1 ? wiresInto(model.patch, input!, jointsOf(model.patch)).map((wire) => wire.from) : [from];
    const rows = sources.filter(goesOn);
    if (!rows.length) return heard;
    if (rows.length === sources.length) return [`wire ${from} -> ${id}.in1`, ...to.map((input) => `wire ${id}.audio -> ${input}`)];
    return [...rows.map((source) => `wire ${source} -> ${id}.in1`), ...rows.map((source) => `unwire ${source} -> ${input}`), `wire ${id}.audio -> ${input}`];
}

/** It speaks where the music plays, or in the headphones where there are some. A microphone the audience hears goes through it, so that they do not hear what is said to it. */
function talkbackJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const { patch } = model;
    const all = (kind: string) => [...patch.nodes].flatMap(([node, own]) => (own.kind === kind ? [node] : []));
    const meant = (kind: string) => all(kind).find((node) => node === beside) ?? all(kind)[0];
    const [mic, phones] = [meant(MICROPHONE), meant(CUE)];
    const heard = phones && patch.wires.get(`${phones}.audio`);
    return [
        ...(mic ? [`wire ${mic}.audio -> ${id}.audio`, ...[...patch.wires].flatMap(([to, source]) => (source === `${mic}.audio` ? [`wire ${id}.audio -> ${to}`] : []))] : []),
        ...(heard ? [`wire ${heard} -> ${id}.mix`] : []),
        ...(phones ? [`wire ${id}.ears -> ${phones}.audio`] : toSpeaker(model, id, { ...spec, out: spec.out.filter(({ name }) => name === 'ears') })),
    ];
}

/** A string goes in by the microphone; an instrument of the app is in tune. */
function tunerJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const chosen = beside === undefined ? undefined : kindOf(model, beside);
    const out = isInstrument(chosen) ? undefined : chosen?.out.find(isSound);
    const mics = [...model.patch.nodes].filter(([, { kind }]) => kind === MICROPHONE).map(([mic]) => mic);
    const mic = mics[0] ?? freeId(model, MICROPHONE);
    const from = out ? `${beside}.${out.name}` : `${mic}.audio`;
    return [...(out || mics.length ? [] : [`node ${mic} ${MICROPHONE}`]), `wire ${from} -> ${id}.${spec.in.find(isSound)!.name}`];
}

/** The headphones hear the chosen card, before any fader. */
function cueJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const out = beside === undefined ? undefined : outForEars(kindOf(model, beside));
    return out ? [`wire ${beside}.${out} -> ${id}.${spec.in.find(isSound)!.name}`] : [];
}

/** The sound an effect goes on, and the inputs that hear it. */
interface SoundPlace {
    from?: string;
    to: string[];
}

/** Behind all that is on the sound of the track `node`: where its mix ends, or before the pan of an output that is its own. */
function onTrack({ patch }: CoreModel, node: string): SoundPlace {
    const [mix] = mixesOf(patch, node);
    if (mix) return { from: `${mix.gain}.audio`, to: hearing(patch, `${mix.gain}.audio`) };
    const pan = hearing(patch, `${node}.pan`)[0];
    const from = pan && patch.wires.get(`${splitRef(pan)[0]}.audio`);
    return from ? { from, to: [`${splitRef(pan)[0]}.audio`] } : { to: [] };
}

/** Behind `beside`, else before the speaker. */
function soundAt(model: CoreModel, beside: string | undefined): SoundPlace {
    const chosen = beside === undefined ? undefined : kindOf(model, beside);
    if (chosen?.id === TRACK_KIND) return onTrack(model, beside!);
    if (chosen?.id === MASTER) return into(model, `${beside}.audio`);
    const out = chosen?.out.find(isSound);
    if (out) {
        // Behind the fader of its track, as a cable drawn from the card.
        const from = afterStrip(model.patch, `${beside}.${out.name}`);
        const heard = hearing(model.patch, from);
        const free = speakerIn(model);
        return { from, to: heard.length || !free || model.patch.wires.has(free) ? heard : [free] };
    }
    return into(model, chosen?.id === SPEAKER ? heardThrough(model.patch, beside!) : speakerIn(model));
}

/** Right before the input `to`. */
function into({ patch }: CoreModel, to: string | undefined): SoundPlace {
    const from = to && patch.wires.get(to);
    return from ? { from, to: [to] } : { to: [] };
}

function instrumentJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const chosen = chosenPlayer(model, beside);
    const keyboard = chosen ?? playerOf(model);
    const empty = isEmptySampler(model, id);
    const player = !chosen && keyboard !== undefined && plays(model, keyboard) && (empty || leavesKeys(model.patch, id, keyboard)) ? undefined : keyboard;
    // A sampler's pads lie on keys of their own, not on a controller's drums.
    const pads = PLAYED_BY_HAND.has(spec.id) && player === undefined ? controllerWithPads(model) : undefined;
    const notes = pads !== undefined ? [`wire ${pads}.${PADS} -> ${notesInto(model, id)}`] : player === undefined ? [] : handLines(model, player, id, true);
    // Of two keyboards nobody said which, so it would only seem to work. With none, the next one that comes takes it.
    return notes.length || empty || !hasPlayer(model) || playedByHand(model.patch.nodes.get(id)!) ? [...notes, ...instrumentHeard(model, id)] : [];
}

/** The cable that lets a new instrument be heard beside the others. */
export const instrumentHeard = (model: CoreModel, id: string): string[] => toSpeaker(model, id, kindOf(model, id)!, looperIn(model, id));

/** Where a looper takes in what is played: the only one that loops an instrument, and lets it be heard at the speaker as it is played. */
function looperIn(model: CoreModel, id: string): string | undefined {
    const { nodes, wires } = model.patch;
    const speaker = speakerOf(model);
    if (speaker === undefined) return undefined;
    const others = instrumentsOf(model).filter((node) => node !== id);
    return only([...nodes].flatMap(([node, { kind, sets }]) => {
        const loops = kind === LOOPER && !wires.has(`${node}.dry`) && Number(sets.get('dry') ?? 1) > 0
            && comesFrom(model, speaker, node) && others.some((one) => comesFrom(model, node, one));
        return loops ? [`${node}.audio`] : [];
    }));
}

/** The keyboard plays the machine that is there. Its sound comes from a socket of the sound card, and which one only a person knows. */
function machineJoins(model: CoreModel, id: string, beside: string | undefined): string[] {
    const player = chosenPlayer(model, beside) ?? playerOf(model);
    const name = model.patch.nodes.get(id)!.sets.has('name') ? undefined : machineMeant();
    return [...(player === undefined ? [] : handLines(model, player, id, true)), ...(name === undefined ? [] : [`set ${id}.name ${quoteText(name)}`])];
}

const instrumentsOf = (model: CoreModel): string[] => [...model.patch.nodes.keys()].filter((node) => isInstrument(kindOf(model, node)));

/** The instrument that is chosen, or the one that is heard in the effect or the looper that is. */
function instrumentMeant(model: CoreModel, beside: string | undefined): string | undefined {
    if (beside === undefined) return undefined;
    const all = instrumentsOf(model);
    return all.includes(beside) ? beside : only(all.filter((node) => comesFrom(model, beside, node)));
}

/** The instrument that is chosen, else the one the keyboard plays, else the only one; one that is hit by hand only where there is no other. */
function instrumentAt(model: CoreModel, beside: string | undefined): string | undefined {
    const meant = instrumentMeant(model, beside);
    if (meant !== undefined) return meant;
    const all = instrumentsOf(model);
    const byKeys = all.filter((node) => !playedByHand(model.patch.nodes.get(node)!));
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

/** The card that is chosen, where notes are what it gives: one with a sound of its own is played, and plays nothing by itself. */
function chosenPlayer(model: CoreModel, beside: string | undefined): string | undefined {
    const kind = beside === undefined ? undefined : kindOf(model, beside);
    return kind?.out.some(isNotes) && !isInstrument(kind) ? beside : undefined;
}

/** The output of a player its notes come out of. */
function notesOf(model: CoreModel, player: string | undefined): string | undefined {
    const out = player === undefined ? undefined : kindOf(model, player)?.out.find(isNotes);
    return out && `${player}.${out.name}`;
}

/** Where several players are added up on the way into `input`, the place of the one asked about: a pattern beside the keyboard stays as it is. */
function sideOf(model: CoreModel, input: string, player: string | undefined): string {
    const { patch } = model;
    const from = patch.wires.get(input);
    const joint = from && splitRef(from)[0];
    if (!joint || player === undefined || !jointsOf(patch).has(joint)) return input;
    const side = only([...patch.wires.keys()].filter((to) => splitRef(to)[0] === joint && notesOutsInto(model, to).some((from) => splitRef(from)[0] === player)));
    return side === undefined ? input : sideOf(model, side, player);
}

/** Before the instrument that is chosen, or the one the keyboard plays; behind what changes its notes already, or behind that one of those which is chosen. */
function noteJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const { in: into, out } = noteEffectOf(spec)!;
    const chosen = beside === undefined ? undefined : kindOf(model, beside);
    const wires = wiresOut(model.patch);
    const heard = () => {
        const meant = instrumentMeant(model, beside);
        if (meant !== undefined) return [`${meant}.notes`];
        if (noteEffectOf(chosen)) return wires(beside!).map(([, target, port]) => `${target}.${port}`);
        const player = chosenPlayer(model, beside) ?? playerOf(model);
        const played = (player === undefined ? undefined : only(playedBy(wires, player))) ?? instrumentAt(model, beside);
        return played === undefined ? [] : [`${played}.notes`];
    };
    const inputs = heard().map((input) => sideOf(model, input, chosenPlayer(model, beside) ?? playerOf(model)));
    const played = [...new Set(inputs.map((input) => model.patch.wires.get(input)))];
    // An instrument nothing plays yet hears the keyboard through it.
    const from = only(played) ?? (played.length === 1 ? notesOf(model, chosenPlayer(model, beside) ?? playerOf(model)) : undefined);
    // On no cable, it would only seem to work.
    return from ? [`wire ${from} -> ${id}.${into.name}`, ...inputs.flatMap((input) => [`unwire ${input}`, `wire ${id}.${out.name} -> ${input}`])] : [];
}

/** The sound of the card that is chosen. With no cable it hears what the speaker does, also what is wired there later. */
function recorderJoins(model: CoreModel, id: string, spec: Kind, beside: string | undefined): string[] {
    const last = speakerOf(model);
    if (last && (beside === undefined || beside === last || beside === masterOf(model.patch, last))) return [];
    const { from } = soundAt(model, beside);
    return from ? [`wire ${from} -> ${id}.${spec.in.find(isSound)!.name}`] : [];
}

/** The cable that takes the sound of a new node to the speaker, or to what is on the way there, beside what is heard there already. */
function toSpeaker(model: CoreModel, id: string, spec: Kind, to = speakerIn(model)): string[] {
    return to ? [`wire ${id}.${spec.out.find(isSound)!.name} -> ${to}`] : [];
}

/** The first speaker hears all that is heard nowhere yet, but for a microphone, which would howl, and what would sound by itself. */
function speakerJoins(model: CoreModel, id: string): string[] {
    if (speakerOf(model) !== id) return [];
    const { patch } = model;
    const hidden = backstage(patch);
    const mics = [...patch.nodes].flatMap(([node, { kind }]) => (kind === MICROPHONE ? [node] : []));
    return [...patch.nodes.keys()].flatMap((node) => {
        const spec = kindOf(model, node);
        const out = spec?.out.find(isSound);
        if (!out || hidden.has(node) || !(isInstrument(spec) || waits(spec!) || spec!.in.some(isSound))) return [];
        const from = afterStrip(patch, `${node}.${out.name}`);
        return hearing(patch, from).length || mics.some((mic) => comesFrom(model, node, mic)) ? [] : [`wire ${from} -> ${id}.audio`];
    });
}

/** A keyboard plays the instrument that is chosen, or the only one nothing plays yet. */
function keyboardJoins(model: CoreModel, id: string, beside: string | undefined): string[] {
    const free = instrumentsOf(model).filter((node) => !model.patch.wires.has(notesInto(model, node)));
    const instrument = instrumentMeant(model, beside) ?? only(free);
    return instrument === undefined ? [] : handLines(model, id, instrument, true);
}

/** The speakers of this level: the metronome's own is on no canvas. */
function speakersOf({ patch }: CoreModel): string[] {
    const hidden = backstage(patch);
    return [...patch.nodes].flatMap(([id, node]) => (node.kind === SPEAKER && !hidden.has(id) ? [id] : []));
}

/** The only one of them. */
const speakerOf = (model: CoreModel): string | undefined => only(speakersOf(model));

/** Where a sound goes to be heard from that speaker. */
export function speakerIn(model: CoreModel): string | undefined {
    const speaker = speakerOf(model);
    return speaker && heardThrough(model.patch, speaker);
}
