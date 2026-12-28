/**
 * Music as text, both ways: what an agent reads of the timeline and what it
 * writes to change it. The lines go in one edit with those of the patch
 * (`patchText.ts`), so a beat and the drums that play it are one request:
 *
 *     track beat -> drums
 *     notes beat 1 x4 kick:1 snare:1 kick:1 snare:1
 *
 * Bars and beats, never ticks or ids: a clip is found, or made, for whatever
 * bars the notes are in.
 */

import { applyVerb, applyVerbs, type Verb } from '../../song/verbs';
import { plainName } from '../../song/goTo';
import { addSection, drawNotes, ownNotes, splitAt, writtenOut } from '../../song/ops';
import { sectionSpans } from '../../song/sections';
import { soundsIn } from '../../song/soundsIn';
import { heardOfTakes, picksOf, pickTake, takeRows } from '../../song/takes';
import { heardOf, roundsOf, tickInSource } from '../../song/rounds';
import { arrangementLengthTicks, barEnd, barOf, barStart, barToTick, DEFAULT_PPQ, meterAt, timebase, type Timebase } from '../../song/time';
import { ticksPerMsAt } from '../../song/tempoMap';
import { linePoints, tempoLine } from '../../song/tempoChanges';
import { outputStageRefs, TRACK_GAIN_MAX_DB, TRACK_GAIN_MIN_DB } from '../../song/automation';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack, AutomationLane, SongMeter } from '../../song/types';
import { toldApart } from '../../components/Arrangement/trackTint';
import { noteLabel } from '../../components/controls/noteNames';
import { findKey, keyName, MODE_NAMES, readKey, spelled, type Key } from '../../music/key';
import { readKey as namedKey } from '../../core/songKeys';
import { songId } from '../../core/coreSongNotes';
import { KEYS_KIND } from '../../core/keysModes';
import type { sendsOf } from '../../core/sends';
import { isNotes, isSound } from '../../core/passes';
import type { Kind } from '../../core/protocol';
import { hearsOthers } from '../../song/groups';
import { isKeptFree } from '../../core/keptFree';
import { DRUM_KITS } from '../../core/recorded';
import { SLICER } from '../../core/sampleHits';
import type { ChosenInSong } from '../../song/chosen';
import { NAME_LINE, withoutRemark } from './patchText';
import { BARS_LINE, CHOSEN_LINE, heldOf, isEarly, isWithin, planChosen, STRETCH_LINE, wayTo, type ChosenOp, type Held, type Place } from './chosen';
import { CHORDS_LINE, DRUMS_LINE, layBars, PLAIN, printBars, readChords, readDrums, sameAs, sameBar, type BarOf, type ChordsOp, type DrumsOp, type Laid, type Struck } from './barLines';
import { barsOfSections, withBars } from './sectionBars';
import { straightened, type HeardNote, type Straight } from './straight';
import { unevenBars, whatIsWrong, whereWritten, type Written } from './wrong';

/** The keys of the drums, as General MIDI and `instrument.drums` have them. */
const DRUMS: Record<string, number> = {
    kick: 36, rim: 37, snare: 38, clap: 39, lowtom: 41, hat: 42, midtom: 45, openhat: 46, hightom: 48, crash: 49, ride: 51, shaker: 70, bell: 53, tambourine: 54, cowbell: 56,
};
const DRUM_NAMES = new Map(Object.entries(DRUMS).map(([name, key]) => [key, name]));
/** The kinds whose keys are drums, not pitches. */
const DRUM_KINDS = new Set(['audio.drums', ...DRUM_KITS]);

/** The most notes one edit writes, and the most of one track an agent is shown. */
const MOST_NOTES = 4000;
const MOST_SHOWN = 240;
/** Of what the song moves an input by: a movement drawn or recorded has hundreds of points. */
const MOST_POINTS = 48;
/** Of the lines somebody sang in one recording. */
const MOST_LINES = 24;
/** Of the notes they have chosen, for they are in what an agent is shown already. */
const MOST_CHOSEN = 48;
/** How many bars a part that comes again may be long. */
const REPEATS = [1, 2, 4, 8];
/** How many bars of one that does not are read in a line. */
const BARS_A_LINE = 4;

/** What one of the lines may be: those with its first word are said when one is not. */
export const MUSIC_LINES = [
    'track <id> -> <node>',
    'notes <track> <bar.beat> [x<times>] <note> <note> ...',
    CHORDS_LINE,
    DRUMS_LINE,
    'clear <track> [<first bar> <last bar>]',
    'clear <track> from <bar.beat> to <bar.beat>',
    'tempo <bpm>',
    'tempo <bar.beat>=<bpm> <bar.beat>=<bpm> ... [steps]',
    'meter <beats>/<unit>',
    'meter <bar>=<beats>/<unit> <bar>=<beats>/<unit> ...   (bars counted in the meters before them)',
    'key <root> <major, minor, dorian ...>',
    'key off',
    'loop <first bar> <last bar>',
    'loop off',
    'section <first bar> <last bar> <Name>',
    'section <Name> off',
    'play [<bar>]',
    'stop',
    'go <section> [now]',
    'stay',
    'bring <track> <track> ...',
    'drop <track> <track> ...',
    'at next',
    'at <bar>',
    'at <section>',
    'at off',
    'record <track> [<bars of count-in>] [from <bar>] [ready]',
    'take <track> <number> [<first bar> <last bar>]',
    'automate <node>.<input> <bar.beat>=<value> <bar.beat>=<value> ...',
    'automate <node>.<input> off',
    'set <track>.gain <dB>',
    'set <track>.pan <-1 to 1>',
    'set <track>.mute <0 or 1>',
    'set <track>.solo <0 or 1>',
    'click on',
    'click off',
    'keys on [<keyboard>]',
    'keys off',
    'share <name> <kind> <input>=<value> ... <- <track>=<0 to 1> <track>=<0 to 1> ...',
    'share <name> <- <track>=<0 to 1> ...',
    'del <track>',
    CHOSEN_LINE,
    BARS_LINE,
    STRETCH_LINE,
];

/** A number at a place in the song. */
interface Placed extends Place {
    value: number;
}

export type MusicOp =
    | { op: 'track'; id: string; to: string }
    | { op: 'notes'; track: string; bar: number; beat: number; times: number; struck: Struck[]; lines?: number[] }
    | ChordsOp
    | DrumsOp
    | { op: 'clear'; track: string; from?: Place; to?: Place }
    | { op: 'tempo'; bpm: number }
    | { op: 'tempos'; steps: boolean; points: Placed[] }
    | { op: 'meters'; points: { bar: number; meter: [number, number] }[] }
    | { op: 'key'; key?: Key }
    | { op: 'loop'; bars: [number, number] | null }
    | { op: 'play'; bar?: number }
    | { op: 'stop' }
    | { op: 'section'; name: string; bars: [number, number] | null }
    | { op: 'go'; section: string; now: boolean }
    | { op: 'stay' }
    | { op: 'bring' | 'drop'; tracks: string[] }
    | { op: 'at'; when: number | string }
    | { op: 'record'; track: string; countIn: 0 | 1 | 2; bar?: number; ready?: true }
    | { op: 'take'; track: string; take: number; bars?: [number, number] }
    | { op: 'click'; on: boolean }
    | { op: 'keys'; on: boolean; node?: string }
    | { op: 'automate'; node: string; port: string; steps: boolean; points: Placed[] }
    | { op: 'level'; track: string; port: 'gain' | 'pan'; value: number }
    | { op: 'heard'; track: string; port: 'mute' | 'solo'; on: boolean }
    | { op: 'share'; name: string; kind?: string; sets: [input: string, value: string][]; of: { track: string; amount: number }[] }
    | { op: 'del'; track: string }
    | { op: 'name'; track: string; name: string }
    | ChosenOp;

const WORDS = new Set(['track', 'notes', 'chords', 'drums', 'clear', 'tempo', 'meter', 'key', 'loop', 'play', 'stop', 'record', 'take', 'click', 'keys', 'automate', 'chosen', 'bars', 'section', 'go', 'stay', 'bring', 'drop', 'share', 'at']);

/** An edit's lines, those about the music read and the rest left for the patch, or why one is none. */
export function splitMusic(text: string, song: Arrangement | null, titleOf: (node: string) => string | undefined = () => undefined, kinds?: ReadonlyMap<string, Kind>): { ops: MusicOp[]; rest: string } | { refused: string } {
    const ops: MusicOp[] = [];
    const rest: string[] = [];
    const lines = text.split('\n');
    const says = (what: RegExp) => new Set(lines.flatMap((line) => what.exec(line.trim())?.[1] ?? []));
    const [newTracks, newNodes, newShared] = [says(/^track (\S+) -> /), says(/^(?:node|group) (\S+) /), says(/^share (\S+) /)];
    const songTrackIds = new Set<string>();
    const songTrackById = new Map<string, ArrangementTrack[]>();
    const songTrackByRef = new Map<string, ArrangementTrack[]>();
    const songSongIds = new Set<string>();
    const songNames = new Set<string>();
    const songSharedSongIds = new Set<string>();
    const songSharedNames = new Set<string>();
    const songSharedNorm = new Set<string>();
    for (const track of song?.tracks ?? []) {
        const ownId = track.id !== undefined ? songId(track.id) : undefined;
        const sid = songId(nameOf(track));
        songSongIds.add(sid);
        if (track.name !== undefined) songNames.add(track.name);
        if (ownId !== undefined) {
            songTrackIds.add(ownId);
            const list = songTrackById.get(ownId);
            if (list) list.push(track);
            else songTrackById.set(ownId, [track]);
        }
        const byRef = songTrackByRef.get(track.ref);
        if (byRef) byRef.push(track);
        else songTrackByRef.set(track.ref, [track]);
        if (track.shared) {
            songSharedSongIds.add(sid);
            if (track.name !== undefined) songSharedNames.add(track.name);
            songSharedNorm.add(sharedName(track.name ?? ''));
        }
    }
    const matchesExistingShared = (id: string) =>
        songSharedNorm.has(sharedName(id)) || songSharedSongIds.has(id) || songSharedSongIds.has(plain(id)) || songSharedNames.has(id);
    /** The lane of an effect that tracks share goes by the name of the effect, which is a node too. */
    const isShared = (id: string) => newShared.has(id) || matchesExistingShared(id);
    const names: { op: Extract<MusicOp, { op: 'name' }>; part: number }[] = [];
    let sections = barsOfSections(song);
    /** Which part of the edit a line is in: what is so at once, and one for each `at`. */
    const part = () => ops.filter(({ op }) => op === 'at').length;
    const gone = new Set<string>();
    const kindOfNew = new Map([...text.matchAll(/^\s*node (\S+) (\S+)/gm)].map(([, id, kind]) => [id!, kinds?.get(kind!)]));
    /**
     * Whether a line of the patch changes what sounds before any music comes to
     * it: all that changes what is there does, and of what is new what plays by
     * itself, what what is there goes into, and what moves a dial that is there.
     */
    const isHeardAtOnce = (line: string): boolean => {
        const [op, ...about] = line.trim().split(/\s+/).filter((one) => one !== '->').map((one, i) => (i ? one.split('.')[0]! : one));
        if (!about.some((id) => newNodes.has(id))) return true;
        const kind = kindOfNew.get(about[0]!);
        if (op === 'node') return kind !== undefined && playsByItself(kind);
        if (op !== 'wire') return false;
        const [from, to] = about;
        return !newNodes.has(to!) ? kind !== undefined && !kind.out.some((port) => isSound(port) || isNotes(port)) : !newNodes.has(from!) && !newTracks.has(from!);
    };
    // What `gain` and `pan` are said of: a node of that name has inputs of its own.
    const isTrack = (id: string) =>
        !newNodes.has(id)
        && (isShared(id)
            || songTrackIds.has(id)
            || (titleOf(id) === undefined && (newTracks.has(id) || songSongIds.has(id) || songSongIds.has(plain(id)) || songNames.has(id))));
    const delTracks = new Set<string>();
    for (const [i, line] of lines.entries()) {
        if (/^\s*(#|$)/.test(line)) continue;
        const [word, id] = line.trim().split(/\s+/);
        // A track is a node of the patch too, but it is the song that holds it.
        if (word === 'del' && id !== undefined && (songSongIds.has(id) || matchesExistingShared(id))) {
            ops.push({ op: 'del', track: id });
            delTracks.add(id);
        } else if ((word === 'set' || word === 'unset') && LEVEL.test(id ?? '') && isTrack(LEVEL.exec(id!)![1]!)) {
            const [, track, port] = LEVEL.exec(id!)!;
            const [said, more] = withoutRemark(line).trim().split(/\s+/).slice(2);
            const value = word === 'unset' ? 0 : Number(said ?? NaN);
            if (port === 'mute' || port === 'solo') {
                if (more !== undefined || (value !== 0 && value !== 1)) return { refused: `line ${i + 1}, ${line.trim()}: it is 1 or 0: set beat.${port} 1` };
                ops.push({ op: 'heard', track: track!, port, on: value === 1 });
                continue;
            }
            if (more !== undefined || !Number.isFinite(value)) return { refused: `line ${i + 1}, ${line.trim()}: it is one number, ${port === 'gain' ? 'in dB: set beat.gain -6' : '-1 left to 1 right: set beat.pan -0.3'}` };
            ops.push({ op: 'level', track: track!, port: port as 'gain' | 'pan', value });
        } else if (word === 'name') {
            const name = NAME_LINE.exec(withoutRemark(line).trim())?.[2] ?? '';
            // A track the edit itself makes: called so once it is there, and a node of that id beside it too.
            if (name && newTracks.has(id!)) {
                names.push({ op: { op: 'name', track: id!, name }, part: part() });
                if (newNodes.has(id!) || titleOf(id!) !== undefined) rest.push(line);
                continue;
            }
            // A track called after its instrument goes on being called after it.
            const own = (name && songTrackById.get(id!)) || [];
            const title = own.length ? undefined : titleOf(id!);
            const tracks = own.length ? own : (songTrackByRef.get(id!)?.filter((track) => track.name !== undefined && track.name === title) ?? []);
            ops.push(...tracks.map((track) => ({ op: 'name' as const, track: songId(nameOf(track)), name })));
            if (!own.length) rest.push(line);
        } else if (WORDS.has(word!)) {
            const said = withBars(line.replace(/\s#.*$/, ''), sections);
            const op = 'refused' in said ? said.refused : parseMusic(said.line);
            if (typeof op === 'string') return { refused: `line ${i + 1}, ${line.trim()}: ${op}` };
            ops.push(op);
            // One the edit makes itself goes by its name from there on, in place of what was there.
            if (op.op === 'section' && op.bars) {
                const [first, last] = op.bars;
                sections = [...sections.filter((one) => one.last < first || one.first > last), { name: op.name, first, last }];
            }
        } else {
            if (part() && isHeardAtOnce(line)) return { refused: `line ${i + 1}, ${line.trim()}: only music waits for its place, and this would change the patch at once: write it above the line \`at\`` };
            rest.push(line);
            if (word === 'del' && !newNodes.has(id!)) gone.add(id!);
        }
    }
    // What the song moved of a node goes with it, or with the track that moved it.
    const still: MusicOp[] = [];
    if (gone.size) {
        const kept = delTracks.size
            ? (song?.tracks ?? []).filter((track) => {
                const sid = songId(nameOf(track));
                return !delTracks.has(sid) && ![...delTracks].some((d) => isCalled(track, d));
            })
            : (song?.tracks ?? []);
        for (const track of kept) {
            for (const { ref, points } of track.automation ?? []) {
                const [, node, port] = /^([^.]+)\.(.+)$/.exec(ref) ?? [];
                if (points.length && gone.has(node!)) still.push({ op: 'automate', node: node!, port: port!, steps: false, points: [] });
            }
        }
    }
    // What moves over time needs its track, which may be made further down.
    const turn = ({ op }: MusicOp) => (op === 'automate' || op === 'level' || op === 'heard' ? 2 : op === 'share' ? 1 : 0);
    const parts = byWhen(ops);
    // Where it is said, and not before the track is there.
    const madeIn = (track: string) => parts.findIndex(({ ops }) => ops.some((op) => op.op === 'track' && op.id === track));
    const inTurn = parts.flatMap(({ when, ops }, at) => {
        const mine = names.filter(({ op, part }) => at === Math.max(part, madeIn(op.track))).map(({ op }) => op);
        return [...(when === null ? [] : [{ op: 'at' as const, when }]), ...ops.sort((a, b) => turn(a) - turn(b)), ...(when === null ? still : []), ...mine];
    });
    return { ops: inTurn, rest: rest.join('\n') };
}

/** Whether something is heard as soon as it is there, or plays what it is joined to: a tone, a sequencer. */
const playsByItself = (kind: Kind) => [isSound, isNotes].some((carries) => kind.out.some(carries)) && !kind.in.some((port) => isSound(port) || isNotes(port));

/** A track's own loudness or side, and whether it is heard. */
const LEVEL = /^([^\s.]+)\.(gain|pan|mute|solo)$/;

const SEMITONES: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

function keyOf(word: string): number | null {
    const drum = DRUMS[word.toLowerCase()];
    if (drum !== undefined) return drum;
    const named = /^([a-g])(##?|bb?)?(-?\d)$/i.exec(word);
    const bend = named?.[2] ? (named[2][0] === '#' ? 1 : -1) * named[2].length : 0;
    const key = named ? SEMITONES[named[1]!.toLowerCase()]! + bend + 12 * (Number(named[3]) + 1) : /^\d+$/.test(word) ? Number(word) : NaN;
    return key >= 0 && key <= 127 ? key : null;
}

/** A number, or one over another: `0.5`, `1/3`. */
function numberOf(word: string): number {
    const [over, under, more] = word.split('/');
    return more === undefined && over ? Number(over) / (under === undefined ? 1 : Number(under)) : NaN;
}

function struckOf(word: string, before: number): Struck | string {
    const parts = /^([^:!]+)(?::([\d./]+))?(?:!(\d+))?$/.exec(word);
    if (!parts) return `${word} is not a note: C4, C4:0.5, A2+C4+E4:4, C4:1!120, or -:2 for a rest`;
    const beats = parts[2] === undefined ? before : numberOf(parts[2]);
    if (!(beats > 0 && beats <= 1024)) return `${word}: its length in beats is over 0`;
    const vel = parts[3] === undefined ? PLAIN : Number(parts[3]);
    if (vel < 1 || vel > 127) return `${word}: how hard it is played is 1 to 127`;
    const keys: number[] = [];
    for (const name of parts[1] === '-' ? [] : parts[1]!.split('+')) {
        const key = keyOf(name);
        if (key === null) return `${name} is not a key: C4, F#3, Bb2, a MIDI number, or a drum (${Object.keys(DRUMS).join(', ')})`;
        if (!keys.includes(key)) keys.push(key);
    }
    return { keys, beats, vel };
}

/** `5`, `5.3` or `5.3.5`: a bar, and a beat in it. */
const PLACE = /^([1-9]\d{0,4})(?:\.(\d+(?:\.\d+)?))?$/;

/** The stretch that words begin with, whole bars as `5 8` or `from 5.2 to 6.1`, and what follows it. */
function spanOf(words: readonly string[]): { from: Place; to: Place; rest: string[] } | null {
    const exact = words[0] === 'from';
    if (exact && words[2] !== 'to') return null;
    const [from, to] = (exact ? [words[1], words[3]] : words.slice(0, 2)).map((word) => {
        const at = PLACE.exec(word ?? '');
        return at && (exact || !at[2]) ? { bar: Number(at[1]), beat: Number(at[2] ?? 1) } : null;
    });
    if (!from || !to || from.beat < 1 || to.beat < 1) return null;
    if (!exact) to.bar++;
    return from.bar < to.bar || (from.bar === to.bar && from.beat < to.beat) ? { from, to, rest: words.slice(exact ? 4 : 2) } : null;
}

/** Read one line, or say why it is none. */
export function parseMusic(line: string): MusicOp | string {
    const [op, ...words] = line.trim().split(/\s+/);
    const shape = `a line is one of: ${MUSIC_LINES.filter((one) => one.split(' ')[0] === op).join(' | ') || MUSIC_LINES.join(' | ')}`;
    const bar = (word: string | undefined) => (/^[1-9]\d{0,4}$/.test(word ?? '') ? Number(word) : null);
    switch (op) {
        case 'track':
            return words.length === 3 && words[1] === '->' && /^[A-Za-z][\w-]*$/.test(words[0]!) ? { op, id: words[0]!, to: words[2]!.replace(/\.notes$/, '') } : shape;
        case 'notes': {
            const [track, at, ...rest] = line.trim().replace(/\s+(?=[:!])/g, '').split(/\s+/).slice(1);
            const place = PLACE.exec(at ?? '');
            if (!track || !place) return shape;
            const beat = Number(place[2] ?? 1);
            if (beat < 1) return `${at}: beats are counted from 1`;
            const times = rest.map((word) => /^x(\d{1,4})$/.exec(word)?.[1]).filter((n) => n !== undefined).map(Number);
            const struck: Struck[] = [];
            /** Before which of them a bar line stands. */
            const lines: number[] = [];
            for (const word of rest) {
                if (/^x\d+$/.test(word)) continue;
                if (word === '|') {
                    lines.push(struck.length);
                    continue;
                }
                const same = sameAs(word);
                if (same) {
                    struck.push({ keys: [], beats: struck.at(-1)?.beats ?? 1, vel: PLAIN, same });
                    continue;
                }
                const one = struckOf(word, struck.at(-1)?.beats ?? 1);
                if (typeof one === 'string') return one;
                struck.push(one);
            }
            if (!struck.length || times.length > 1 || times[0] === 0) return shape;
            return { op, track, bar: Number(place[1]), beat, times: times[0] ?? 1, struck, ...(lines.length ? { lines } : {}) };
        }
        case 'chords':
        case 'drums': {
            const [track, first, ...rest] = words;
            const from = bar(first);
            const times = rest.flatMap((word) => /^x([1-9]\d{0,3})$/.exec(word)?.[1] ?? []).map(Number);
            if (!track || !from || times.length > 1) return shape;
            const at = { track, bar: from, times: times[0] ?? 1 };
            const said = rest.filter((word) => !/^x\d+$/.test(word));
            return (op === 'chords' ? readChords(at, said, { keyOf, numberOf }) : readDrums(at, said, keyOf)) ?? shape;
        }
        case 'clear': {
            const track = words[0]!;
            if (words.length === 1) return { op, track };
            const span = spanOf(words.length === 2 ? [words[1]!, words[1]!] : words.slice(1));
            return span && !span.rest.length ? { op, track, from: span.from, to: span.to } : shape;
        }
        case 'tempo': {
            const isTempo = (bpm: number) => bpm >= 10 && bpm <= 999;
            const wrong = 'tempo is a number of beats a minute, 10 to 999, for the whole song, or places and tempos: tempo 1=120 31=120 33=80 slows down over bars 31 and 32';
            if (!words[0]?.includes('=')) return words.length === 1 && isTempo(Number(words[0])) ? { op, bpm: Number(words[0]) } : wrong;
            const steps = words.at(-1) === 'steps';
            const points = placedOf(words.slice(0, steps ? -1 : undefined));
            return typeof points === 'string' ? points : points.every(({ value }) => isTempo(value)) ? { op: 'tempos', steps, points } : wrong;
        }
        case 'meter': {
            const points = (words.length > 1 || words[0]?.includes('=') ? words : [`1=${words[0]}`]).flatMap((word) => {
                const [, at, beats, unit] = /^(\d{1,4})=(\d{1,2})\/(1|2|4|8|16|32)$/.exec(word) ?? [];
                return Number(at) > 0 && Number(beats) > 0 ? [{ bar: Number(at), meter: [Number(beats), Number(unit)] as [number, number] }] : [];
            });
            const rises = points.every(({ bar }, i) => (i ? bar > points[i - 1]!.bar : bar === 1));
            return points.length === Math.max(1, words.length) && rises ? { op: 'meters', points } : 'meter is like 3/4 or 6/8 for the whole song, or bars and meters from bar 1 on: meter 1=4/4 9=7/8 10=4/4 has one bar of 7/8';
        }
        case 'key': {
            const said = words.join(' ');
            if (/^off$/i.test(said)) return { op };
            // `Dm` and `d minor` as files and people have it, and the other scales by their names.
            const [, root, minor] = /^([A-G][#b]?)(m?)$/.exec(namedKey(said) ?? '') ?? [];
            const key = readKey(root ? `${root} ${minor ? 'minor' : 'major'}` : said);
            return key ? { op, key } : `a key is like D minor, Bb major or F# dorian; there are ${Object.values(MODE_NAMES).join(', ')}`;
        }
        case 'loop': {
            if (words.length === 1 && words[0] === 'off') return { op, bars: null };
            const [from, to] = [bar(words[0]), bar(words[1])];
            return words.length === 2 && from && to && from <= to ? { op, bars: [from, to] } : shape;
        }
        case 'play': {
            const from = words.length ? bar(words[0]) : undefined;
            return from === null || words.length > 1 ? shape : { op, ...(from ? { bar: from } : {}) };
        }
        case 'stop':
        case 'stay':
            return words.length ? shape : { op };
        case 'section': {
            if (words.length > 1 && words.at(-1) === 'off') return { op, name: words.slice(0, -1).join(' '), bars: null };
            const [from, to] = [bar(words[0]), bar(words[1])];
            return words.length > 2 && from && to && from <= to ? { op, name: words.slice(2).join(' '), bars: [from, to] } : shape;
        }
        case 'bring':
        case 'drop':
            return words.length ? { op, tracks: words } : shape;
        case 'at':
            return words.length ? { op, when: (words.length === 1 && bar(words[0])) || words.join(' ') } : shape;
        case 'go': {
            const now = words.length > 1 && words.at(-1) === 'now';
            const section = (now ? words.slice(0, -1) : words).join(' ');
            return section ? { op, section, now } : shape;
        }
        case 'record': {
            const [, track, bars = '0', at, ready] = /^record (\S+)(?: (\d+))?(?: from (\d+))?( ready)?$/.exec([op, ...words].join(' ')) ?? [];
            const from = at === undefined ? undefined : bar(at);
            if (!track || from === null) return shape;
            return /^[012]$/.test(bars) ? { op, track, countIn: Number(bars) as 0 | 1 | 2, ...(from ? { bar: from } : {}), ...(ready ? { ready: true } : {}) } : 'the count-in is 0, 1 or 2 bars';
        }
        case 'take': {
            const [take, ...bars] = words.slice(1).map(bar);
            if (!take || bars.length % 2 || bars.length > 2 || bars.includes(null) || bars[0]! > bars[1]!) return shape;
            return { op, track: words[0]!, take, ...(bars.length ? { bars: bars as [number, number] } : {}) };
        }
        case 'click':
            return words.length === 1 && /^(on|off)$/.test(words[0]!) ? { op, on: words[0] === 'on' } : shape;
        case 'keys':
            return /^(on( \S+)?|off)$/.test(words.join(' ')) ? { op, on: words[0] === 'on', ...(words[1] !== undefined ? { node: words[1] } : {}) } : shape;
        case 'automate': {
            const [, node, port] = /^(\S+)\.([^\s.]+)$/.exec(words[0] ?? '') ?? [];
            const steps = words.at(-1) === 'steps';
            const rest = words.slice(1, steps ? -1 : undefined);
            if (!node || !port || !rest.length) return shape;
            if (rest.join() === 'off') return { op, node, port, steps, points: [] };
            const points = placedOf(rest);
            return typeof points === 'string' ? points : { op, node, port, steps, points };
        }
        case 'share': {
            const arrow = words.indexOf('<-');
            const [name, kind, ...sets] = words.slice(0, arrow);
            const pairs = [...sets, ...words.slice(arrow + 1)].map((word) => word.split('='));
            const of = pairs.slice(sets.length).map(([track, amount]) => ({ track: track!, amount: Number(amount || NaN) }));
            if (arrow < 1 || !of.length || !/^[A-Za-z][\w-]*$/.test(name!) || pairs.some((pair) => pair.length !== 2 || !pair[0] || !pair[1])) return shape;
            const wrong = of.find(({ amount }) => !(amount >= 0 && amount <= 1));
            return wrong ? `${wrong.track}: how much of a track goes there is 0, nothing, to 1, all of it` : { op, name: name!, ...(kind ? { kind } : {}), sets: pairs.slice(0, sets.length) as [string, string][], of };
        }
        case 'chosen':
            return chosenOf(words) ?? shape;
        case 'bars': {
            const span = spanOf(words);
            if (!span) return shape;
            const told = span.rest;
            const from = told.findIndex((word) => /^(copy|move|del|snap|swing|loose|[+-]\d+|!.*)$/.test(word));
            const made = from < 0 ? null : chosenOf(told.slice(from));
            if (!made || typeof made === 'string') return made ?? shape;
            // Bars go to where a bar begins; so does a stretch from the middle of one, as `clear` counts.
            return { ...made, ...(made.to && { to: { beat: 1, ...made.to } }), bars: { from: span.from, to: span.to, tracks: told.slice(0, from) } };
        }
        default:
            return shape;
    }
}

/** Values at their places, as `5=0.8 5.3=1`, or why one is none. */
function placedOf(words: readonly string[]): Placed[] | string {
    const points = words.map((word) => {
        const [at, value, more] = word.split('=');
        const place = PLACE.exec(at!);
        return { bar: Number(place?.[1]), beat: Number(place?.[2] ?? 1), value: value && more === undefined ? Number(value) : NaN };
    });
    const wrong = points.findIndex(({ bar, beat, value }) => !(bar > 0 && beat >= 1 && Number.isFinite(value)));
    return wrong < 0 ? points : `${words[wrong]} is no place and value: 5=0.8 is 0.8 at the start of bar 5, 5.3=1 is 1 on its third beat`;
}

function chosenOf(words: readonly string[]): ChosenOp | string | null {
    const op: ChosenOp = { op: 'chosen' };
    for (let i = 0; i < words.length; i++) {
        const word = words[i]!;
        const hard = /^!([+-]?)(\d{1,3})$/.exec(word);
        if (word === 'del') op.del = true;
        else if (word === 'copy' || word === 'move') {
            const place = PLACE.exec(words[++i] ?? '');
            if (!place || op.to) return null;
            op.to = { bar: Number(place[1]), copy: word === 'copy', ...(place[2] ? { beat: Number(place[2]) } : {}) };
            if ((op.to.beat ?? 1) < 1) return `${words[i]}: beats are counted from 1`;
        } else if (/^[+-]\d{1,3}$/.test(word)) {
            const inKey = /^steps?$/.test(words[i + 1] ?? '');
            op[inKey ? 'steps' : 'semitones'] = Number(word);
            if (inKey || /^semitones?$/.test(words[i + 1] ?? '')) i++;
        } else if (hard) {
            const much = Number(hard[2]);
            if (much > 127 || (!hard[1] && !much)) return `${word}: how hard it is played is 1 to 127`;
            op.vel = hard[1] ? { by: Number(hard[1] + hard[2]) } : { set: much };
        } else if (word === 'snap') {
            op.snap = numberOf(words[++i] ?? '');
            if (!(op.snap > 0 && op.snap <= 64)) return 'snap is a number of beats, like 1/4 or 1/3';
        } else if (word === 'swing') {
            const share = Number((words[++i] ?? '').replace(/%$/, '')) / 100;
            const step = /^[\d./]+$/.test(words[i + 1] ?? '') ? numberOf(words[++i]!) : 0.5;
            if (!(share > 0.5 && share <= 0.8)) return 'swing is more than 50 percent, which is straight, and at most 80: 58 is a little, 67 a shuffle';
            if (!(step > 0 && step <= 4)) return 'what swings is a number of beats: 1/2 for eighths, 1/4 for sixteenths';
            op.swing = { share, step };
        } else if (word === 'loose') {
            op.loose = Number((words[++i] ?? '').replace(/ms$/, ''));
            if (!(op.loose > 0 && op.loose <= 60)) return 'loose is up to how many milliseconds a note is off the beat, 1 to 60: 8 is a good player';
        } else return null;
    }
    const changes = Object.keys(op).length - 1;
    return changes && !(op.del && changes > 1) ? op : null;
}

/** What the music asks of the patch it is played on. */
export interface Players {
    /** Why a node cannot be played by a new track, else null. */
    whyNot: (node: string) => string | null;
    /** The nodes a new track can play. */
    instruments: () => string[];
    /** Whether a name is taken by a node. */
    taken: (id: string) => boolean;
    /** Why the song cannot move an input to `values` over time, else null. */
    whyNoLane: (node: string, port: string, values: readonly number[]) => string | null;
    /** Whether what a track plays reaches a node. */
    reaches: (track: ArrangementTrack, node: string) => boolean;
    /** The effect of a kind that tracks share, as the song keeps it, or why it can be none. */
    shared: (kind: string, sets: readonly [string, string][]) => { voice: string } | { refused: string };
    /** What they have chosen on the timeline. */
    chosen?: ChosenInSong;
    /** The kind of a node. */
    kindOf: (node: string) => string | undefined;
    /** What an instrument is called, and the keys it has, where that is known. */
    reach: (node: string) => { name: string; low: number; high: number } | undefined;
}

export interface PlannedMusic {
    verbs: Verb[];
    /** The song with them done. */
    after: Arrangement;
    /** The loop switched on or off, when it was asked for. */
    loop?: boolean;
    /** The tracks that come in or go out on the next bar line. */
    brings?: { trackIds: string[]; heard: boolean }[];
    /** What the song does then: play, from a tick when one was said, or pause. */
    then?: { play: true; from?: number } | { play: false } | { go: string; now: boolean } | { stay: true } | { record: string; countIn: 0 | 1 | 2; from?: number; ready?: true };
    /** The metronome switched on or off. */
    click?: boolean;
    /** The keys of the computer play this keyboard, or the first there is, or are shortcuts again. */
    keys?: { on: boolean; node?: string };
    /** What the song moves now, by track: the lane to open under it. */
    lanes: Map<string, string>;
    /** The lanes that are gone: one that is open closes. */
    gone: string[];
    /** The ids its tracks have, by the words the edit has for them. */
    tracks: Map<string, string>;
    /** How much of which track goes to an effect they share, by the ids of both. The patch holds it, not the song. */
    sends: { from: string; to: string; amount: number }[];
    /** Those amounts that move over time: their inputs are there once the sends are. */
    moves: { from: string; to: string; line: Extract<MusicOp, { op: 'automate' }> }[];
    /** What was done, for the agent. */
    said: string[];
}

const nameOf = (track: ArrangementTrack) => track.id ?? track.ref;

/** The id of a new track for the word an agent has for it: the engine's name of one with `_` in it reads as another (`songId`). */
const plain = (word: string) => word.replaceAll('_', '-');
/** The word as its lane shows it. */
const titled = (word: string) => word[0]!.toUpperCase() + word.slice(1).replace(/[-_]+/g, ' ');
/** What an effect that tracks share is called in a line: as its node is. */
const sharedName = (name: string) => name.toLowerCase().replace(/[-_\s]+/g, '-');
/** Whether an agent's word means the track. */
export const isCalled = (track: ArrangementTrack, word: string) => (track.shared && sharedName(track.name ?? '') === sharedName(word)) || songId(nameOf(track)) === word || track.name === word || songId(nameOf(track)) === plain(word);

/** Why a track cannot be as loud or as far to a side as that. */
function outOfRange(track: string, port: 'gain' | 'pan', values: readonly number[]): string | null {
    const [least, most] = port === 'gain' ? [TRACK_GAIN_MIN_DB, TRACK_GAIN_MAX_DB] : [-1, 1];
    return values.some((value) => value < least || value > most) ? `${track}.${port} goes from ${least} to ${most}${port === 'gain' ? ' dB, 0 as it is played' : ', left to right'}` : null;
}

/** The music of an edit by when it is to be so: at first what is so at once, and then what comes `at` a place in the song. */
export function byWhen(ops: readonly MusicOp[]): { when: number | string | null; ops: MusicOp[] }[] {
    const groups: { when: number | string | null; ops: MusicOp[] }[] = [{ when: null, ops: [] }];
    for (const op of ops) {
        if (op.op === 'at') groups.push({ when: op.when, ops: [] });
        else groups.at(-1)!.ops.push(op);
    }
    return groups;
}

/** What can wait for a place in the song, for the rest is about the whole of it, or done by who plays it. */
const CAN_WAIT = new Set<MusicOp['op']>(['track', 'notes', 'chords', 'drums', 'clear', 'automate', 'level', 'heard', 'name', 'take', 'chosen', 'section', 'bring', 'drop']);
const INSTEAD: Partial<Record<MusicOp['op'], string>> = {
    tempo: 'a tempo that changes on the way is said by its bars: tempo 1=120 17=140 steps',
    del: 'drop the track there, and take it out later',
};

/** The verbs for the music of an edit, or why it cannot be done; with `waits` it is for a place in the song to come. Nothing is changed here. */
export function planMusic(song: Arrangement, ops: readonly MusicOp[], players: Players, mint: (prefix: string) => string, waits = false): PlannedMusic | { refused: string } {
    const early = waits && ops.find(({ op }) => !CAN_WAIT.has(op));
    if (early) return { refused: `${early.op} is said before the line \`at\`, for it cannot wait${INSTEAD[early.op] ? `; ${INSTEAD[early.op]}` : ''}` };
    let now = song;
    const plan: PlannedMusic = { verbs: [], after: song, lanes: new Map(), gone: [], tracks: new Map(), sends: [], moves: [], said: [] };
    const put = (...verbs: Verb[]) => {
        now = applyVerbs(now, verbs).next;
        plan.verbs.push(...verbs);
    };
    /** A loop that is changed in one place only says each of its notes from then on. */
    const sayEach = (clips: readonly ArrangementClip[]) => { for (const clip of clips) put(...writtenOut(now, clip, mint)); };
    let indexedTracks: readonly ArrangementTrack[] | null = null;
    type IndexedTrack = { track: ArrangementTrack; index: number };
    let bySongId = new Map<string, IndexedTrack>();
    let byTrackName = new Map<string, IndexedTrack>();
    let bySharedName = new Map<string, IndexedTrack>();
    let byNameKey = new Map<string, ArrangementTrack>();
    let byRef = new Map<string, ArrangementTrack>();
    const ensureIndex = () => {
        if (indexedTracks === now.tracks) return;
        indexedTracks = now.tracks;
        bySongId = new Map();
        byTrackName = new Map();
        bySharedName = new Map();
        byNameKey = new Map();
        byRef = new Map();
        for (let index = 0; index < now.tracks.length; index++) {
            const track = now.tracks[index]!;
            const key = nameOf(track);
            const sid = songId(key);
            if (!byNameKey.has(key)) byNameKey.set(key, track);
            if (!bySongId.has(sid)) bySongId.set(sid, { track, index });
            if (!byRef.has(track.ref)) byRef.set(track.ref, track);
            if (track.name !== undefined && !byTrackName.has(track.name)) byTrackName.set(track.name, { track, index });
            if (track.shared) {
                const sn = sharedName(track.name ?? '');
                if (!bySharedName.has(sn)) bySharedName.set(sn, { track, index });
            }
        }
    };
    const find = (word: string) => {
        ensureIndex();
        const id = plan.tracks.get(word) ?? word;
        const exact = bySongId.get(id);
        if (exact) return exact.track;
        let best: IndexedTrack | undefined;
        const consider = (hit: IndexedTrack | undefined) => {
            if (hit && (!best || hit.index < best.index)) best = hit;
        };
        consider(bySongId.get(plain(id)));
        consider(byTrackName.get(id));
        consider(bySharedName.get(sharedName(id)));
        return best?.track;
    };
    const trackByKey = (key: string) => {
        ensureIndex();
        return byNameKey.get(key);
    };
    /** The track a word means, and the keys of it when it names one: `beat.hat`. */
    const pickOf = (word: string): { track?: ArrangementTrack; keys?: ReadonlySet<number> } => {
        const [, id, name] = /^(.+)\.([^.]+)$/.exec(find(word) ? '' : word) ?? [];
        const key = name === undefined ? null : keyOf(name);
        return key === null ? { track: find(word) } : { track: find(id!), keys: new Set([key]) };
    };
    const lacks = (word: string) => {
        const names = now.tracks.slice(0, 12).map((track) => songId(nameOf(track)));
        const more = now.tracks.length > names.length ? `, and ${now.tracks.length - names.length} more` : '';
        return { refused: `there is no track ${word}${now.tracks.length ? `; there are ${names.join(', ')}${more}` : ''}; ${word.toLowerCase() in DRUMS ? `one drum of a track is said with it: beat.${word}` : `make one with: track ${word} -> <node>`}` };
    };
    const sections = () => (now.locations ?? []).filter(({ kind }) => kind === 'section');
    const isNamed = (name: string, said: string) => name.toLowerCase() === said.toLowerCase();
    const noSection = (word: string) => ({ refused: `there is no section ${word}${sections().length ? `; there are ${sections().map(({ name }) => name).join(', ')}` : ''}; make one with: section <first bar> <last bar> <Name>` });
    const written: Written[] = [];
    let count = 0;
    const noteOpIndices = ops.flatMap((op, idx) => (op.op === 'notes' || op.op === 'chords' || op.op === 'drums' ? [idx] : []));

    for (const [at, op] of ops.entries()) {
        const tb = timebase(now);
        switch (op.op) {
            case 'tempo':
                if (op.bpm !== now.tempoBpm) put({ kind: 'setTempo', tempoBpm: op.bpm });
                break;
            case 'tempos': {
                const points = op.points.map((point) => ({ tick: tickOf(tb, point), bpm: point.value }));
                put({ kind: 'setTempos', tempos: op.steps ? points : tempoLine(points) });
                break;
            }
            case 'meters': {
                const meters: SongMeter[] = [];
                // Each bar is counted in the meters before it.
                for (const { bar, meter: [beats, unit] } of op.points) {
                    const [first] = meters;
                    meters.push({ tick: first ? barToTick(timebase({ ...now, timeSignature: [first.beats, first.unit], meters }), bar) : 0, beats, unit });
                }
                if (meterLine(timebase(applyVerb(now, { kind: 'setMeters', meters }).next)) !== meterLine(tb)) put({ kind: 'setMeters', meters });
                break;
            }
            case 'key': {
                const key = op.key && keyName(op.key);
                if (key !== now.key) put({ kind: 'setKey', ...(key ? { key } : {}) });
                break;
            }
            case 'track': {
                const there = find(op.id);
                if (there?.ref === op.to) {
                    plan.tracks.set(op.id, songId(nameOf(there)));
                    break;
                }
                ensureIndex();
                const player = byRef.get(op.to);
                const why = player ? `${op.to} has the track ${songId(nameOf(player))} already: write its notes there, or record there again for another take. For a track beside it, add another node` : players.whyNot(op.to);
                if (why) return { refused: why };
                const id = addTrack(op.id, op.to);
                plan.tracks.set(op.id, id);
                if (id !== plain(op.id)) plan.said.push(`The track ${op.id} is named ${id}, since there is a ${op.id} already.`);
                break;
            }
            case 'clear': {
                const { track, keys } = pickOf(op.track);
                if (!track) return lacks(op.track);
                const [from, to] = [op.from ? tickOf(tb, op.from) : 0, op.to ? tickOf(tb, op.to) : Infinity];
                sayEach(partly(track.clips, from, to));
                // What is left of a recording stays where it is.
                if (!keys) put(...cutSounds(now, [nameOf(track)], [from, to], mint));
                put(...clearing(now, trackByKey(nameOf(track))!, from, to, mint, keys));
                put(...unplayed(now, track));
                break;
            }
            case 'notes':
            case 'chords':
            case 'drums': {
                const track = find(op.track);
                if (!track) return lacks(op.track);
                if (hearsOthers(now.tracks, nameOf(track))) return { refused: `${op.track} plays no notes: it is what the sound of other tracks goes through` };
                const laid = op.op === 'notes' ? laidOut(tb, op, barsOf(track)) : layBars(tb, op, barsOf(track), chordBefore(track, barToTick(tb, op.bar)));
                if (typeof laid === 'string') return { refused: laid };
                const { notes, start, end, instead } = laid;
                if ((count += notes.length) > MOST_NOTES) return { refused: `that is more than ${MOST_NOTES} notes: write fewer bars and loop them` };
                // One clip holds what the whole edit writes, not one for each line.
                let spanFrom = barStart(tb, start);
                let spanTo = barEnd(tb, end);
                for (const idx of noteOpIndices) {
                    if (idx <= at) continue;
                    const other = ops[idx] as NotesOp | ChordsOp | DrumsOp;
                    if (find(other.track) !== track) continue;
                    const reach = reachOf(tb, other);
                    const f = barStart(tb, reach.start);
                    const t = barEnd(tb, reach.end);
                    if (f < spanFrom) spanFrom = f;
                    if (t > spanTo) spanTo = t;
                }
                const span = { from: spanFrom, to: spanTo };
                for (const { from, to, keys } of instead) {
                    sayEach(partly(find(op.track)!.clips, from, to));
                    put(...clearing(now, find(op.track)!, from, to, mint, keys, true));
                }
                const refused = write(track, notes, span);
                if (refused) return { refused };
                written.push({ track: songId(nameOf(track)), start, end });
                if (op.op === 'notes') plan.said.push(...unevenBars(tb, songId(nameOf(track)), op, beatsIn(tb, op)));
                break;
            }
            case 'loop': {
                const old = now.locations?.find((location) => location.kind === 'loop');
                if (op.bars) put({ kind: 'setLoopRange', location: { id: old?.id ?? mint('location'), name: old?.name ?? 'Loop', kind: 'loop', startTick: barToTick(tb, op.bars[0]), endTick: barToTick(tb, op.bars[1] + 1) } });
                plan.loop = op.bars !== null;
                break;
            }
            case 'play':
                plan.then = { play: true, ...(op.bar ? { from: barToTick(tb, op.bar) } : {}) };
                break;
            case 'stop':
                plan.then = { play: false };
                break;
            case 'section': {
                if (op.bars) {
                    put(...addSection(now, barToTick(tb, op.bars[0]), barToTick(tb, op.bars[1] + 1), mint, op.name).verbs);
                    break;
                }
                const gone = sections().filter(({ name }) => isNamed(name, op.name));
                if (!gone.length) return noSection(op.name);
                put(...gone.map(({ id }): Verb => ({ kind: 'removeLocation', locationId: id! })));
                break;
            }
            case 'go':
                if (!sections().some(({ name }) => isNamed(name, op.section) || isNamed(plainName(name), op.section))) return noSection(op.section);
                plan.then = { go: op.section, now: op.now };
                break;
            case 'stay':
                if (!sections().length) return noSection('here');
                plan.then = { stay: true };
                break;
            case 'bring':
            case 'drop': {
                const lost = op.tracks.find((word) => !find(word));
                if (lost) return lacks(lost);
                if (waits) put(...op.tracks.map((word): Verb => ({ kind: 'setTrackMute', trackId: nameOf(find(word)!), mute: op.op === 'drop' })));
                else (plan.brings ??= []).push({ trackIds: op.tracks.map((word) => nameOf(find(word)!)), heard: op.op === 'bring' });
                break;
            }
            case 'record': {
                const track = find(op.track);
                if (!track) return lacks(op.track);
                plan.then = { record: nameOf(track), countIn: op.countIn, ...(op.ready ? { ready: true } : {}), ...(op.bar ? { from: barToTick(tb, op.bar) } : {}) };
                break;
            }
            case 'take': {
                const track = find(op.track);
                if (!track) return lacks(op.track);
                const [from, to] = op.bars ? [barToTick(tb, op.bars[0]), barToTick(tb, op.bars[1] + 1)] : [0, Infinity];
                const rows = takeRows(now, track);
                const those = (rows[op.take - 1] ?? []).filter((clip) => clip.startTick < to && from < clip.startTick + clip.lengthTick);
                if (!those.length) return { refused: rows.length ? `${op.track} has ${rows.length} takes, and ${op.take > rows.length ? 'no more' : `take ${op.take} does not lie in those bars`}` : `${op.track} has no takes that lie over each other: record one over what is there, with: record ${op.track}` };
                for (const { id } of those) {
                    const here = find(op.track)!;
                    put(...pickTake(now, here, here.clips.find((clip) => clip.id === id)!, from, to, mint));
                }
                break;
            }
            case 'click':
                if (op.on && !now.tracks.length) return { refused: 'the click needs a song to keep the time of: add a track with it, track <id> -> <instrument they play>' };
                plan.click = op.on;
                break;
            case 'keys':
                if (op.node !== undefined && players.kindOf(op.node) !== KEYS_KIND) return { refused: `${op.node} is no keyboard of theirs: the keys of the computer play a ${KEYS_KIND}` };
                plan.keys = { on: op.on, ...(op.node !== undefined ? { node: op.node } : {}) };
                break;
            case 'share': {
                const { name, kind, sets, of } = op;
                let to = find(name);
                if (to && !to.shared) return { refused: `${name} is a track that plays: give what the tracks share a name of its own` };
                if (to && kind) return { refused: `${name} is there already: say only how much goes there, share ${name} <- ${of.map(({ track, amount }) => `${track}=${amount}`).join(' ')}, and change the effect with set ${name}.<input>` };
                if (!to) {
                    if (!kind) return { refused: `there is no effect ${name} that tracks share; make one with its kind: share ${name} audio.reverb size=0.7 <- ${of[0]!.track}=0.25` };
                    const made = players.shared(kind, sets);
                    if ('refused' in made) return made;
                    const id = mint('track');
                    put({ kind: 'addTrack', index: now.tracks.length, track: toldApart({ id, name: titled(name), ref: id, shared: true, voice: made.voice, hears: [], clips: [] }, now.tracks) });
                    to = now.tracks.at(-1)!;
                    if (sharedName(name) !== name) plan.said.push(`The effect ${name} is named ${sharedName(name)}.`);
                }
                for (const { track, amount } of of) {
                    const from = find(track);
                    if (!from) return lacks(track);
                    if (from === to) return { refused: `${name} cannot go into itself` };
                    plan.sends.push({ from: songId(nameOf(from)), to: songId(nameOf(to)), amount });
                }
                break;
            }
            case 'automate': {
                // How much of the lead goes to the room, said either way round.
                const [one, other] = [find(op.node), find(op.port)];
                const [to, from] = one && other?.shared && !one.shared ? [other, one] : [one, other];
                if (to?.shared && from && from !== to) {
                    if (op.points.some(({ value }) => value < 0 || value > 1)) return { refused: `${op.node}.${op.port} is how much goes there: 0 to 1` };
                    if (waits) return { refused: `how much of ${op.node} goes to ${op.port} cannot wait: write that line above the line \`at\`, with the bars it moves in` };
                    plan.moves.push({ from: songId(nameOf(from)), to: songId(nameOf(to)), line: op });
                    break;
                }
                const refused = automate(op, tb);
                if (refused) return { refused };
                break;
            }
            case 'level': {
                const { port, value } = op;
                const track = find(op.track);
                if (!track) return lacks(op.track);
                const wrong = outOfRange(op.track, port, [value]);
                if (wrong) return { refused: wrong };
                if (track.automation?.some(({ ref, points }) => points.length && ref === outputStageRefs(track)[port])) return { refused: `the song moves ${op.track}.${port}: write its line anew, or first: automate ${op.track}.${port} off` };
                put(port === 'gain' ? { kind: 'setTrackGain', trackId: nameOf(track), gainDb: value } : { kind: 'setTrackPan', trackId: nameOf(track), pan: value });
                break;
            }
            case 'heard': {
                const track = find(op.track);
                if (!track) return lacks(op.track);
                put(op.port === 'mute' ? { kind: 'setTrackMute', trackId: nameOf(track), mute: op.on } : { kind: 'setTrackSolo', trackId: nameOf(track), solo: op.on });
                break;
            }
            case 'chosen': {
                let { chosen } = players;
                const only = new Map<string, ReadonlySet<number>>();
                if (op.bars) {
                    const { from, to, tracks } = op.bars;
                    const picks = tracks.map(pickOf);
                    const lost = tracks.find((_, i) => !picks[i]!.track);
                    if (lost) return lacks(lost);
                    for (const { track, keys } of picks) if (keys) only.set(nameOf(track!), new Set([...(only.get(nameOf(track!)) ?? []), ...keys]));
                    // The keys of a drum kit are its drums: a song that goes up a step keeps its beat.
                    const pitched = (track: ArrangementTrack) => !(op.semitones || op.steps) || !DRUM_KINDS.has(players.kindOf(track.ref) ?? '');
                    const theirs = tracks.length ? picks.map(({ track }) => track!) : now.tracks.filter(pitched);
                    chosen = { range: { trackIds: theirs.map(nameOf), fromTick: tickOf(tb, from), toTick: tickOf(tb, to) } };
                }
                if (chosen && 'range' in chosen) {
                    const { trackIds, fromTick, toTick } = chosen.range;
                    sayEach(partly(now.tracks.filter((track) => trackIds.includes(nameOf(track))).flatMap((track) => track.clips), fromTick, toTick));
                }
                const goes = chosen && 'range' in chosen && (op.to || op.del) ? chosen.range : null;
                const cuts = goes ? cutSounds(now, goes.trackIds.filter((id) => !only.has(id)), [goes.fromTick, goes.toTick], mint) : [];
                // What is copied is cut out of the copy alone.
                const pieces = applyVerbs(now, cuts).next;
                if (!op.to?.copy) put(...cuts);
                const key = op.steps ? keyIn(now, players.kindOf) : null;
                const done = planChosen(pieces, chosen, op, tb, mint, { key, only });
                if ('refused' in done) return done;
                if (key && !now.key) plan.said.push(`The song has no key set, so the steps are those of ${plainKey(key)}, which its notes are in.`);
                if (goes && op.to) giveWay(goes, wayTo(op.to, goes.fromTick, tb), pieces, op.to.copy);
                put(...done.verbs);
                for (const { track, notes } of done.written) {
                    const span = { from: barStart(tb, Math.min(...notes.map((note) => meantAt(tb, note)))), to: barEnd(tb, Math.max(...notes.map(({ tick, durTick }) => tick + durTick))) };
                    const refused = write(track, notes, span);
                    if (refused) return { refused };
                }
                break;
            }
            case 'name': {
                const track = find(op.track);
                if (!track) return lacks(op.track);
                put({ kind: 'setTrackName', trackId: nameOf(track), name: op.name });
                break;
            }
            case 'del': {
                const track = find(op.track);
                if (!track) return lacks(op.track);
                put({ kind: 'removeTrack', trackId: nameOf(track) });
                break;
            }
        }
    }
    if (written.length || ops.some(({ op }) => op === 'chosen')) {
        let cachedNamer: ((key: number) => string) | undefined;
        plan.said.push(...whereWritten(timebase(now), written), ...whatIsWrong(song, now, written, {
            // The keys of a slicer are the pieces of a sample.
            pitched: ({ ref }) => {
                const kind = players.kindOf(ref) ?? '';
                return !DRUM_KINDS.has(kind) && kind !== SLICER;
            },
            reach: ({ ref }) => players.reach(ref),
            keyName: (pitch) => (cachedNamer ??= namer(keyIn(now, players.kindOf)))(pitch),
            called: (track) => songId(nameOf(track)),
        }));
    }
    plan.after = now;
    return plan;

    /** The notes of a track in one bar of the song. */
    function barsOf(track: ArrangementTrack): BarOf {
        return (bar) => {
            const tb = timebase(now);
            return heldOf(now, { range: { trackIds: [nameOf(track)], fromTick: barToTick(tb, bar), toTick: barToTick(tb, bar + 1) } }).flatMap(({ clip, notes }) => (clip.mute ? [] : notes.map(({ note, at, end }) => ({ tick: at, durTick: end - at, pitch: note.pitch, vel: note.vel }))));
        };
    }

    /** The chord a track strikes last before a place, for the next to lie near it. */
    function chordBefore(track: ArrangementTrack, tick: number): number[] | undefined {
        const bar = barOf(timebase(now), tick) - 1;
        const notes = bar < 1 ? [] : barsOf(track)(bar);
        const last = Math.max(...notes.map((note) => note.tick));
        const keys = notes.filter((note) => note.tick > last - (now.ppq ?? DEFAULT_PPQ) / 8).map(({ pitch }) => pitch);
        return keys.length > 2 ? keys : undefined;
    }

    /** A new last track that plays `ref`, called what `word` says. Its id is free. */
    function addTrack(word: string, ref: string): string {
        ensureIndex();
        const asked = plain(word);
        let id = asked;
        for (let n = 2; players.taken(id) || bySongId.has(id) || isKeptFree(id); n++) id = `${asked}-${n}`;
        put({ kind: 'addTrack', index: now.tracks.length, track: toldApart({ id, name: titled(word), ref, clips: [] }, now.tracks) });
        return id;
    }

    /** The first track of a song that has none, for what moves `node`: of an instrument heard through it, else of any. */
    function firstTrack(node: string): ArrangementTrack | undefined {
        const free = players.instruments();
        const ref = free.find((one) => players.reaches({ ref: one, clips: [] }, node)) ?? free[0];
        if (!ref) return undefined;
        const id = addTrack(ref, ref);
        plan.said.push(`What moves ${node} is kept on a new track ${id}, which plays ${ref}.`);
        return now.tracks.at(-1);
    }

    /** Let the song move an input, or a track's own loudness or side, in place of what moved it before. */
    function automate({ node, port, points, steps }: Extract<MusicOp, { op: 'automate' }>, tb: Timebase): string | null {
        const own = port === 'gain' || port === 'pan' ? find(node) : undefined;
        const ref = own ? outputStageRefs(own)[port as 'gain' | 'pan'] : `${node}.${port}`;
        const values = points.map(({ value }) => value);
        const why = own ? outOfRange(node, port as 'gain' | 'pan', values) : points.length ? players.whyNoLane(node, port, values) : null;
        if (why) return why;
        const old = now.tracks.flatMap((track) => (track.automation ?? []).flatMap((lane, index) => (lane.ref === ref ? [{ track, lane, index }] : [])));
        if (!points.length && !old.length) return `nothing on the timeline moves ${ref}`;
        const holder = own ?? old[0]?.track ?? now.tracks.find((track) => players.reaches(track, node)) ?? now.tracks[0] ?? firstTrack(node);
        if (!holder) return `the song has no track yet, and one has to hold what moves ${ref}: add an instrument and its track`;
        put(...old.map(({ lane }): Verb => ({ kind: 'removeAutomationLane', laneId: lane.id! })));
        plan.gone.push(...old.map(({ lane }) => lane.id!));
        if (!points.length) return null;
        const placed = points.map((point) => ({ tick: tickOf(tb, point), value: point.value })).sort((a, b) => a.tick - b.tick);
        const lane: AutomationLane = { id: mint('lane'), ref, param: 0, points: placed, ...(steps ? {} : { interp: 'Linear' as const }) };
        put({ kind: 'addAutomationLane', trackId: nameOf(holder), index: trackByKey(nameOf(holder))!.automation?.length ?? 0, lane });
        plan.lanes.set(nameOf(holder), lane.id!);
        return null;
    }

    /** A recording that goes somewhere is heard there alone: what a track had recorded there goes. */
    function giveWay({ trackIds, fromTick, toTick }: { trackIds: readonly string[]; fromTick: number; toTick: number }, way: number, pieces: Arrangement, copy: boolean) {
        const within = (song: Arrangement, from: number, to: number) => (one: string) => soundsOf(song, [one]).filter((clip) => clip.startTick >= from && clip.startTick + clip.lengthTick <= to);
        for (const one of trackIds) {
            const going = within(pieces, fromTick, toTick)(one);
            if (!going.length) continue;
            const stay = new Set(copy ? [] : going.map(({ id }) => id));
            put(...cutSounds(now, [one], [fromTick + way, toTick + way], mint, stay));
            put(...within(now, fromTick + way, toTick + way)(one).flatMap(({ id }): Verb[] => (stay.has(id) ? [] : [{ kind: 'removeClip', clipId: id! }])));
        }
    }

    /** Put notes on a track: in the clip that is there, else in a new one over the free bars of `span`. */
    function write(track: ArrangementTrack, notes: readonly ArrangementNote[], span: { from: number; to: number }): string | null {
        const trackKey = nameOf(track);
        const tb = timebase(now);
        const inside = new Map<string, ArrangementNote[]>();
        for (const one of notes) {
            const clips = trackByKey(trackKey)!.clips;
            // One that comes a little early goes with the bar behind the line, and no earlier than its clip.
            const line = meantAt(tb, one);
            const note = line > one.tick && !clips.some((clip) => clip.startTick < line && clip.startTick + clip.lengthTick > line) ? { ...one, tick: line, durTick: one.tick + one.durTick - line } : one;
            const midi = (clip: ArrangementClip) => now.sources?.[clip.sourceId]?.kind === 'midi' && !clip.locked && !clip.mute;
            const over = (clip: ArrangementClip) => note.tick >= clip.startTick && note.tick < clip.startTick + clip.lengthTick;
            let clip = clips.find((one) => over(one) && midi(one));
            if (clip?.round) {
                sayEach([clip]);
                clip = trackByKey(trackKey)!.clips.find((one) => one.id === clip!.id)!;
            }
            if (!clip) {
                if (clips.some(over)) return `${songId(trackKey)} holds something else than notes there: write them on another track`;
                let from = span.from;
                let to = span.to;
                for (const other of clips) {
                    if (other.startTick < note.tick) {
                        const otherEnd = other.startTick + other.lengthTick;
                        if (otherEnd > from) from = otherEnd;
                    } else if (other.startTick > note.tick && other.startTick < to) {
                        to = other.startTick;
                    }
                }
                const sourceId = mint('src:midi');
                const name = track.name ?? trackKey;
                clip = { id: mint('clip'), sourceId, startTick: from, lengthTick: to - from };
                put({ kind: 'compound', verbs: [{ kind: 'addSource', source: { id: sourceId, kind: 'midi', name, notes: [], lengthTick: to - from } }, { kind: 'addClip', trackId: trackKey, clip }] });
            }
            let bucket = inside.get(clip.id!);
            if (!bucket) {
                bucket = [];
                inside.set(clip.id!, bucket);
            }
            bucket.push({ ...note, tick: tickInSource(clip, note.tick) });
        }
        for (const [clipId, theirs] of inside) {
            const clip = trackByKey(trackKey)!.clips.find(({ id }) => id === clipId)!;
            const source = now.sources?.[clip.sourceId];
            if (source?.kind === 'midi' && isLent(now, clip)) put(...ownNotes(source, clip, mint));
            const drawn = drawNotes(now, clipId, theirs, mint);
            if (drawn.rejected) return drawn.rejected;
            put(...drawn.verbs);
        }
        return null;
    }
}

/** Where a note begins, or the bar line it comes a little before. */
function meantAt(tb: Timebase, { tick, durTick }: ArrangementNote): number {
    const line = barEnd(tb, tick);
    return isEarly(tick, tick + durTick, line, tb.ppq) ? line : tick;
}

type NotesOp = Extract<MusicOp, { op: 'notes' }>;

/** Where each note of a line begins, in beats from the first, and where the last ends. A bar that is the same as another is as long as the meter has it. */
function beatsIn(tb: Timebase, op: NotesOp): number[] {
    const line = barToTick(tb, op.bar);
    const { ticksPerBeat } = meterAt(tb, line);
    const starts = [0];
    for (const { beats, same } of op.struck) {
        const at = starts.at(-1)!;
        starts.push(at + (same ? meterAt(tb, Math.round(line + (op.beat - 1 + at) * ticksPerBeat)).ticksPerBar / ticksPerBeat : beats));
    }
    return starts;
}

/** What stretch of the song a line is about. */
function reachOf(tb: Timebase, op: NotesOp | ChordsOp | DrumsOp): { start: number; end: number } {
    const line = barToTick(tb, op.bar);
    if (op.op !== 'notes') return { start: line, end: barToTick(tb, op.bar + op.times * op.bars.length) };
    const { ticksPerBeat } = meterAt(tb, line);
    const start = line + (op.beat - 1) * ticksPerBeat;
    return { start: Math.round(start), end: Math.round(start + op.times * beatsIn(tb, op).at(-1)! * ticksPerBeat) };
}

/** The notes of a line on the timeline, one after another, as often as it says. */
function laidOut(tb: Timebase, op: NotesOp, barOfTrack: BarOf): Laid | string {
    const { ticksPerBeat } = meterAt(tb, barToTick(tb, op.bar));
    const start = barToTick(tb, op.bar) + (op.beat - 1) * ticksPerBeat;
    const starts = beatsIn(tb, op);
    const last = barOf(tb, reachOf(tb, op).end - 1);
    const notes: ArrangementNote[] = [];
    // Counted in beats and rounded once, so that thirds of a beat do not drift.
    const tickAt = (at: number) => Math.round(start + at * ticksPerBeat);
    for (let time = 0; time < op.times && notes.length <= MOST_NOTES; time++) {
        for (const [i, { keys, vel, same }] of op.struck.entries()) {
            const [from, to] = [starts[i]!, starts[i + 1]!].map((at) => tickAt(time * starts.at(-1)! + at)) as [number, number];
            if (same) {
                const those = sameBar(tb, same, from, op.bar, last, notes, barOfTrack);
                if (typeof those === 'string') return those;
                notes.push(...those);
            }
            for (const pitch of keys) notes.push({ tick: from, durTick: Math.max(1, to - from), pitch, vel });
        }
    }
    return { notes, ...reachOf(tb, op), instead: [] };
}

/** The clips one can write in that reach into a stretch of the song and out of it. */
const partly = (clips: readonly ArrangementClip[], from: number, to: number) => clips.filter(({ startTick, lengthTick, locked }) => !locked && startTick < to && startTick + lengthTick > from && (startTick < from || startTick + lengthTick > to));

/** The recordings of some tracks, but for locked ones. */
const soundsOf = (song: Arrangement, trackIds: readonly string[]) =>
    song.tracks.filter((track) => trackIds.includes(nameOf(track))).flatMap(({ clips }) => clips.filter((clip) => !clip.locked && song.sources?.[clip.sourceId]?.kind === 'audio'));

/** The verbs that cut the recordings of some tracks at each of the edges, but for those in `whole`. */
function cutSounds(song: Arrangement, trackIds: readonly string[], edges: readonly number[], mint: (prefix: string) => string, whole: ReadonlySet<string | undefined> = new Set()): Verb[] {
    const verbs: Verb[] = [];
    for (const edge of edges) {
        const now = applyVerbs(song, verbs).next;
        verbs.push(...splitAt(now, soundsOf(now, trackIds).flatMap(({ id }) => (id && !whole.has(id) ? [id] : [])), edge, mint).verbs);
    }
    return verbs;
}

/** Whether another clip plays the same notes: those stay with it. */
const isLent = (song: Arrangement, clip: ArrangementClip): boolean => song.tracks.some(({ clips }) => clips.some((other) => other.id !== clip.id && other.sourceId === clip.sourceId));

/** How many clips play each source in `song`. */
function sourceRefCounts(song: Arrangement): Map<string, number> {
    const counts = new Map<string, number>();
    for (const track of song.tracks) {
        for (const clip of track.clips) counts.set(clip.sourceId, (counts.get(clip.sourceId) ?? 0) + 1);
    }
    return counts;
}

/** The verbs that empty a part of a track, or of some of its keys: a clip that lies in it goes, unless it is to `stay` for others, and one that reaches out of it loses its notes there. */
function clearing(song: Arrangement, track: ArrangementTrack, from: number, to: number, mint: (prefix: string) => string, keys?: ReadonlySet<number>, stay = false): Verb[] {
    const verbs: Verb[] = [];
    let refCounts: Map<string, number> | undefined;
    for (const clip of track.clips) {
        const end = clip.startTick + clip.lengthTick;
        if (clip.locked || end <= from || clip.startTick >= to) continue;
        refCounts ??= sourceRefCounts(song);
        const lent = (refCounts.get(clip.sourceId) ?? 0) > 1;
        if (!keys && (!stay || lent) && clip.startTick >= from && end <= to) {
            verbs.push({ kind: 'removeClip', clipId: clip.id! });
            continue;
        }
        const source = song.sources?.[clip.sourceId];
        if (source?.kind !== 'midi') continue;
        const goes = (note: (typeof source.notes)[number]) => {
            if (keys && !keys.has(note.pitch)) return false;
            const at = note.tick - (clip.sourceStart ?? 0) + clip.startTick;
            return at >= clip.startTick && at < end && isWithin({ at, end: Math.min(end, at + note.durTick) }, from, to, song.ppq ?? DEFAULT_PPQ);
        };
        const gone = source.notes.filter(goes);
        if (gone.length && lent) {
            const own = ownNotes(source, clip, mint);
            verbs.push(...own);
            const { source: its } = own[0] as Extract<Verb, { kind: 'addSource' }>;
            if (its.kind === 'midi') verbs.push(...its.notes.filter(goes).map((note): Verb => ({ kind: 'removeNote', noteId: note.id! })));
        } else verbs.push(...gone.map((note): Verb => ({ kind: 'removeNote', noteId: note.id! })));
    }
    return verbs;
}

/** The verbs that take out the notes of clips `track` had, when no clip plays them any more: a part written anew every few bars would fill the song with them. */
function unplayed(song: Arrangement, track: ArrangementTrack): Verb[] {
    const plays = new Set(song.tracks.flatMap(({ clips }) => clips.map(({ sourceId }) => sourceId)));
    return [...new Set(track.clips.map(({ sourceId }) => sourceId))].flatMap((sourceId): Verb[] => (song.sources?.[sourceId]?.kind === 'midi' && !plays.has(sourceId) ? [{ kind: 'removeSource', sourceId }] : []));
}

const tickOf = (tb: Timebase, { bar, beat }: Place) => {
    const line = barToTick(tb, bar);
    return Math.round(line + (beat - 1) * meterAt(tb, line).ticksPerBeat);
};

/** The meters of the song in the line that writes them. */
const meterLine = ({ meters }: Timebase): string => `meter ${meters.map(({ bar, beatsPerBar, unit }) => `${meters.length > 1 ? `${bar}=` : ''}${beatsPerBar}/${unit}`).join(' ')}`;

const short = (value: number) => String(Math.round(value * 1000) / 1000);

/** The key the song is set to, else the one its notes are in; drums have none. */
function keyIn(song: Arrangement, kindOf: (node: string) => string | undefined): Key | null {
    const played = song.tracks.filter((track) => !DRUM_KINDS.has(kindOf(track.ref) ?? '') && kindOf(track.ref) !== SLICER);
    return readKey(song.key) ?? findKey(played.flatMap(({ clips }) => clips.flatMap(({ sourceId }) => { const source = song.sources?.[sourceId]; return source?.kind === 'midi' ? source.notes : []; })));
}
/** As one types it: `Bb minor`. */
const plainKey = (key: Key) => keyName(key).replace('♯', '#').replace('♭', 'b');
const namer = (key: Key | null) => (key ? (pitch: number) => spelled(pitch, key) : noteLabel);

/** Heard notes of one track's non-muted MIDI clips, bounded to `[from, to)` when a bar range is asked. */
function trackHeardNotes(song: Arrangement, track: ArrangementTrack, from: number, to: number, bounded: boolean): HeardNote[] {
    const out: HeardNote[] = [];
    for (const clip of track.clips) {
        if (clip.mute) continue;
        const clipEnd = clip.startTick + clip.lengthTick;
        if (bounded && (clip.startTick >= to || clipEnd <= from)) continue;
        const source = song.sources?.[clip.sourceId];
        if (source?.kind !== 'midi' || !source.notes.length) continue;
        const rounds = roundsOf(clip);
        for (const note of source.notes) {
            const vel = note.vel ?? PLAIN;
            for (const h of heardOf(note, clip, rounds)) {
                if (h.tick !== note.tick + h.shift) continue;
                const end = Math.min(clipEnd, h.tick + note.durTick);
                if (bounded && (h.tick >= to || end <= from)) continue;
                out.push({ tick: h.tick, end, key: note.pitch, vel });
            }
        }
    }
    return out;
}

/** The timeline in the lines that write it, or some `bars` / `onlyTracks` of it. `kindOf` tells drums from pitches, and `sends` how much of which track goes to an effect they share. */
export function printMusic(
    song: Arrangement,
    looping: boolean,
    kindOf: (node: string) => string | undefined,
    sends: ReturnType<typeof sendsOf> = new Map(),
    bars?: readonly [number, number],
    onlyTracks?: readonly ArrangementTrack[],
): string {
    const tb = timebase(song);
    const bounded = bars !== undefined;
    const [from, to] = bars ? [barToTick(tb, bars[0]), barToTick(tb, bars[1] + 1)] : [0, Infinity];
    const loose: ({ id: string } & Straight)[] = [];
    const lines = [song.tempos ? `tempo ${linePoints(song.tempos).map(({ tick, bpm }) => `${placeOf(tb, tick)}=${short(bpm)}`).join(' ')}` : `tempo ${short(song.tempoBpm)}`];
    if (meterLine(tb) !== 'meter 4/4') lines.push(meterLine(tb));
    const key = keyIn(song, kindOf);
    if (key && song.key) lines.push(`key ${plainKey(key)}`);
    const loop = song.locations?.find((location) => location.kind === 'loop' && location.endTick !== undefined);
    if (loop && looping && !bars && !onlyTracks) lines.push(`loop ${barOf(tb, loop.startTick)} ${barOf(tb, loop.endTick! - 1)}`);
    for (const { location, fromTick, toTick } of sectionSpans(song.locations ?? [], arrangementLengthTicks(song))) if (fromTick < to && toTick > from) lines.push(`section ${barOf(tb, fromTick)} ${barOf(tb, toTick - 1)} ${location.name}`);
    const tracks = onlyTracks ?? song.tracks;
    /** What an input of the patch is called in a line: `room.lead` for how much of the lead goes to the room. */
    const called = new Map<string, string>();
    const nameKey = namer(key);
    for (const track of tracks) {
        const id = songId(nameOf(track));
        if (track.shared) {
            if (bars) continue;
            const name = /^[a-z][\w-]*$/.test(sharedName(track.name ?? '')) ? sharedName(track.name!) : id;
            const there = [...sends.get(id) ?? []].flatMap(([from, all]) => all.map((send) => ({ ...send, from })));
            for (const { node, from } of there) called.set(`${node}.amount`, `${name}.${from}`);
            const amounts = there.map(({ from, amount }) => `${from}=${short(amount)}`).join(' ');
            lines.push(`${amounts ? `share ${name} <- ${amounts}` : `# ${name} is an effect the tracks share, and nothing goes there yet`}${there.map(({ node, by, from }) => (by ? ` # ${by} turns ${from}, at ${node}.amount` : '')).join('')}`);
            continue;
        }
        const drums = DRUM_KINDS.has(kindOf(track.ref) ?? '');
        if (!bars) lines.push(`track ${id} -> ${track.ref}${track.name && track.name.toLowerCase() !== id.toLowerCase() ? ` # ${track.name}` : ''}`);
        if (track.mute) lines.push(`set ${id}.mute 1`);
        if (track.solo) lines.push(`set ${id}.solo 1`);
        if (track.gainDb && !bars) lines.push(`set ${id}.gain ${short(track.gainDb)}`);
        if (track.pan && !bars) lines.push(`set ${id}.pan ${short(track.pan)}`);
        const heard = trackHeardNotes(song, track, from, to, bounded);
        if (heard.length) {
            const straight = straightened(tb, heard, drums);
            if (straight) loose.push({ id, ...straight });
            const shown = bounded ? (straight?.notes ?? heard).filter(({ tick, end }) => isWithin({ at: tick, end }, from, to, tb.ppq)) : (straight?.notes ?? heard);
            if (shown.length) lines.push(...noteLines(tb, id, shown, drums, MOST_SHOWN, nameKey));
        }
        const hasAudioOrMulti = track.clips.length > 1 || track.clips.some((clip) => song.sources?.[clip.sourceId]?.kind === 'audio');
        if (hasAudioOrMulti) {
            const [rows, picks] = [takeRows(song, track), picksOf(song, track)];
            for (const clip of track.clips) {
                const source = song.sources?.[clip.sourceId];
                const take = rows.findIndex((row) => row.includes(clip)) + 1;
                // Notes are written out above, and what was picked of a take is said of the take.
                const end = clip.startTick + clip.lengthTick;
                if (picks.has(clip) || (source?.kind !== 'audio' && !take) || clip.startTick >= to || end <= from) continue;
                const heard = take ? heardOfTakes(song, track, clip.startTick, end).filter((one) => one.take === clip) : [];
                const whole = heard.length === 1 && heard[0]!.from === clip.startTick && heard[0]!.to === end;
                const where = !take || whole ? '' : heard.length ? `, heard from ${heard.map(({ from, to }) => `${near(tb, from)} to ${near(tb, to)}`).join(', ')}` : ', not heard: another take is';
                const sounds = source?.kind !== 'audio' || clip.mute || (take && !heard.length) ? '' : printSounds(tb, clip, soundsIn(source, clip, song, tb.ppq));
                lines.push(`# ${id} has ${take ? `take ${take} of ${rows.length}` : `the recording ${clip.name ?? clip.id}`} from ${near(tb, clip.startTick)} to ${near(tb, end)}${clip.mute ? ', muted' : `${where}${sounds}`}`);
            }
        }
    }
    if (loose.length) lines.push(sayLoose(song, loose));
    if (bars) return lines.join('\n');
    // After all the tracks, for one of them may play what another moves.
    for (const track of tracks) lines.push(...(track.automation ?? []).filter(({ points }) => points.length).map((lane) => laneLine(tb, songId(nameOf(track)), track, called.has(lane.ref) ? { ...lane, ref: called.get(lane.ref)! } : lane)));
    return lines.join('\n');
}

/** That some tracks are not played as straight as they are read, how, and what brings it back where a bar is written anew. */
function sayLoose(song: Arrangement, loose: readonly ({ id: string } & Straight)[]): string {
    const words = ({ off, swing }: Straight) => {
        const ms = Math.min(60, Math.round(off / ticksPerMsAt(song, 0)));
        return [swing && `swing ${short(swing.share * 100)}${swing.step === 0.5 ? '' : ` ${short(swing.step)}`}`, ms && `loose ${ms}`].filter(Boolean).join(' ');
    };
    const timed = loose.find((one) => words(one));
    return `# Played by a hand, and read straight here: ${loose.map((one) => `${one.id} (${words(one) || 'uneven in how hard'})`).join(', ')}. Bars you leave alone keep how they are played, and read_song has each note of it.${timed ? ` A bar you write anew is straight until you say so of it: bars 3 3 ${timed.id} ${words(timed)}` : ''}`;
}

/** What the song moves, in the line that writes it. */
function laneLine(tb: Timebase, id: string, track: ArrangementTrack, { ref, points, interp, state }: AutomationLane): string {
    const own = outputStageRefs(track);
    const what = ref === own.gain ? `${id}.gain` : ref === own.pan ? `${id}.pan` : ref;
    if (points.length > MOST_POINTS) return `# ${what} is moved by ${points.length} points on the timeline: read_song`;
    return `${state === 'Off' ? '# switched off: ' : ''}automate ${what} ${points.map(({ tick, value }) => `${placeOf(tb, tick)}=${short(value)}`).join(' ')}${interp === 'Linear' ? '' : ' steps'}`;
}

/** Notes in the lines that write them, as many as an agent is shown. */
function noteLines(tb: Timebase, id: string, notes: readonly HeardNote[], drums: boolean, most: number, nameIn: (key: number) => string): string[] {
    const keyName = (key: number) => (drums && DRUM_NAMES.get(key)) || nameIn(key);
    const lines: string[] = [];
    let shown = 0;
    const voices = voicesOf(notes, drums);
    const parts = voices.flatMap((voice) => partsOf(tb, voice).map((part) => ({ ...part, voice })));
    for (const { tick, times, chords, end, voice } of parts) {
        if ((shown += chords.length) > most) {
            lines.push(`# ${id} has more notes than these: read_song`);
            break;
        }
        const often = times > 1 ? `x${times} ` : '';
        const line = `notes ${id} ${placeOf(tb, tick)} ${often}${printChords(tb, chords, tick, end, keyName)}`;
        // A line of chords takes the place of all there is in its bars, so nothing else may lie there.
        const until = barEnd(tb, tick + (end - tick) * times);
        const alone = !drums && voices.every((other) => other === voice || other.every((chord) => chord.end <= tick || chord.tick >= until));
        const bars = alone && printBars(tb, chords, tick, barEnd(tb, end), keyName, short);
        const other = bars && `chords ${id} ${placeOf(tb, tick)} ${often}${bars}`;
        lines.push(other && other.length < line.length ? other : line);
    }
    return lines;
}

/** Notes of one clip in the lines that write them, or null when they are more than an agent is told of unasked. */
export const printHeld = (tb: Timebase, id: string, held: Held, kind: string | undefined, nameIn = noteLabel): string[] | null =>
    (held.notes.length <= MOST_CHOSEN ? noteLines(tb, id, heardNotes([held]), DRUM_KINDS.has(kind ?? ''), MOST_CHOSEN, nameIn) : null);

/** What they have chosen on the timeline, a line for each clip; empty when it is not there any more. */
export function printChosen(song: Arrangement, chosen: ChosenInSong, kindOf: (node: string) => string | undefined): string {
    const tb = timebase(song);
    const bars = (from: number, to: number) => {
        const [first, last] = [barOf(tb, from), barOf(tb, Math.max(0, to - 1))];
        return last > first ? `bars ${first} to ${last}` : `bar ${first}`;
    };
    return heldOf(song, chosen)
        .flatMap((held) => {
            const { track, clip, whole, notes } = held;
            const id = songId(nameOf(track));
            if (whole) return `${id}, ${bars(clip.startTick, clip.startTick + clip.lengthTick)}: ${song.sources?.[clip.sourceId]?.kind === 'audio' ? 'the recording' : 'the clip'} ${clip.name ?? ''}`.trimEnd();
            return printHeld(tb, id, held, kindOf(track.ref), namer(keyIn(song, kindOf))) ?? `${id}, ${bars(Math.min(...notes.map(({ at }) => at)), Math.max(...notes.map(({ note, at }) => at + note.durTick)))}: ${notes.length} notes`;
        })
        .join('\n');
}

const placeOf = (tb: Timebase, tick: number) => {
    const beat = (tick - barStart(tb, tick)) / meterAt(tb, tick).ticksPerBeat + 1;
    return `${barOf(tb, tick)}${beat === 1 ? '' : `.${short(beat)}`}`;
};

/** A place in a recording, to a tenth of a beat. */
const near = (tb: Timebase, tick: number, round = Math.round) => {
    const tenth = meterAt(tb, tick).ticksPerBeat / 10;
    const start = barStart(tb, tick);
    return placeOf(tb, start + round((tick - start) / tenth) * tenth);
};

/** Where a recording sounds, when that is not all along: rather too long than a word cut off. */
function printSounds(tb: Timebase, clip: ArrangementClip, found: ReturnType<typeof soundsIn>): string {
    if (!found) return '';
    if (!found.length) return ', and nothing sounds in it';
    const quarter = tb.ppq;
    if (found.length === 1 && found[0]!.from - clip.startTick < quarter && clip.startTick + clip.lengthTick - found[0]!.to < quarter) return '';
    return `; it sounds from ${found.slice(0, MOST_LINES).map(({ from, to }) => `${near(tb, from, (tenths) => Math.floor(tenths + 0.01))} to ${near(tb, to, (tenths) => Math.ceil(tenths - 0.01))}`).join(', ')}${found.length > MOST_LINES ? ' and so on' : ''}`;
}

interface Chord {
    tick: number;
    end: number;
    keys: number[];
    vel: number;
}

const heardNotes = (held: readonly Held[]): HeardNote[] =>
    held.flatMap(({ clip, notes }) => notes.map(({ note, at }) => ({ tick: at, end: Math.min(clip.startTick + clip.lengthTick, at + note.durTick), key: note.pitch, vel: note.vel ?? PLAIN })));

/** Notes as voices that each play one thing after another: one for each drum, or as few as hold them all. */
function voicesOf(notes: readonly HeardNote[], drums: boolean): Chord[][] {
    const chords = new Map<string, Chord>();
    for (const { tick, end, key, vel } of [...notes].sort((a, b) => a.tick - b.tick || a.key - b.key)) {
        const together = `${tick} ${end} ${vel}${drums ? ` ${key}` : ''}`;
        const chord = chords.get(together);
        if (chord) chord.keys.push(key);
        else chords.set(together, { tick, end, vel, keys: [key] });
    }
    const voices: Chord[][] = [];
    for (const chord of chords.values()) {
        const free = voices.find((voice) => voice.at(-1)!.end <= chord.tick && (!drums || voice[0]!.keys[0] === chord.keys[0]));
        if (free) free.push(chord);
        else voices.push([chord]);
    }
    return voices;
}

/** A part of a voice, played `times` times one after another; `end` is where one time of it ends. */
interface Part {
    tick: number;
    end: number;
    times: number;
    chords: Chord[];
}

/** A voice in parts: whole bars that come again are told once. */
function partsOf(tb: Timebase, voice: readonly Chord[]): Part[] {
    const bars = new Map<number, Chord[]>();
    for (const chord of voice) {
        const bar = barOf(tb, chord.tick);
        let list = bars.get(bar);
        if (!list) {
            list = [];
            bars.set(bar, list);
        }
        list.push(chord);
    }
    const last = barOf(tb, voice.at(-1)!.tick);
    const span = (from: number, count: number) => Array.from({ length: count }, (_, i) => bars.get(from + i) ?? []).flat();
    const looks = (from: number, count: number) => {
        const start = barToTick(tb, from);
        const heard = span(from, count).map(({ tick, end, keys, vel }) => `${tick - start} ${end - start} ${keys} ${vel}`).join();
        // The same notes in a longer bar are not the same again.
        return heard && `${barToTick(tb, from + count) - start}: ${heard}`;
    };
    const parts: Part[] = [];
    let once: Chord[] = [];
    const flush = () => {
        // A line for four bars, and none for an empty one.
        let line: Chord[] = [];
        for (const chord of [...once, null]) {
            const [first, before] = [line[0], line.at(-1)];
            if (first && (!chord || barOf(tb, chord.tick) - barOf(tb, first.tick) >= BARS_A_LINE || barOf(tb, chord.tick) - barOf(tb, before!.end) > 1)) {
                parts.push({ tick: first.tick, end: before!.end, times: 1, chords: line });
                line = [];
            }
            if (chord) line.push(chord);
        }
        once = [];
    };
    for (let bar = barOf(tb, voice[0]!.tick); bar <= last; ) {
        let [long, times] = [0, 0];
        for (const count of REPEATS) {
            const one = looks(bar, count);
            const chords = span(bar, count);
            if (!one || chords.at(-1)!.end > barToTick(tb, bar + count)) continue;
            let again = 1;
            while (looks(bar + again * count, count) === one) again++;
            if (again > 1 && again * count > long * times) [long, times] = [count, again];
        }
        if (!times) {
            once.push(...(bars.get(bar++) ?? []));
            continue;
        }
        flush();
        parts.push({ tick: barToTick(tb, bar), end: barToTick(tb, bar + long), times, chords: span(bar, long) });
        bar += long * times;
    }
    flush();
    return parts;
}

function printChords(tb: Timebase, chords: readonly Chord[], from: number, to: number, keyName: (key: number) => string): string {
    const words: string[] = [];
    const { ticksPerBeat } = meterAt(tb, from);
    let at = from;
    let long = '1';
    const word = (what: string, ticks: number, vel: number) => {
        const beats = short(ticks / ticksPerBeat);
        words.push(`${what}${beats === long ? '' : `:${beats}`}${vel === PLAIN ? '' : `!${vel}`}`);
        long = beats;
    };
    // A bar line stands between two notes or in a rest, and not where a note is held over it.
    const line = (tick: number) => { if (tick > from && tick < to && barStart(tb, tick) === tick) words.push('|'); };
    const restTo = (tick: number) => {
        while (at < tick) {
            const next = Math.min(tick, barStart(tb, at) + meterAt(tb, at).ticksPerBar);
            line(at);
            word('-', next - at, PLAIN);
            at = next;
        }
    };
    for (const { tick, end, keys, vel } of chords) {
        restTo(tick);
        line(tick);
        word(keys.map(keyName).join('+'), end - tick, vel);
        at = end;
    }
    restTo(to);
    return words.join(' ');
}
