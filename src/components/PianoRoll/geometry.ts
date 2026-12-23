import type { ArrangementClip, ArrangementNote } from '../../song/types';
import type { PitchRange } from '../../store/trackLaneViewStore';

/** The strip below the notes: how hard each was played. */
export const VELOCITY_HEIGHT = 40;
/** The least a row can be and still be taken by a hand, and the most it needs. */
const ROW = { least: 8, most: 16 };
/** A row of a kit has a name in it. */
const KIT_ROW = { least: 13, most: 20 };

const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

export function isBlackPitch(pitch: number): boolean {
    return BLACK_PITCH_CLASSES.has(((pitch % 12) + 12) % 12);
}

export function pitchName(pitch: number): string {
    const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
    return `${names[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}

const span = (pitches: PitchRange): number => pitches.hi - pitches.lo + 1;

/** `rows` rows round `middle`, within what a note can be. */
function pitchesRound(middle: number, rows: number): PitchRange {
    const lo = Math.max(0, Math.min(128 - rows, middle - rows / 2));
    return { lo, hi: lo + rows - 1 };
}

/** As many rows as a hand can take in this height, round the middle of `pitches`. */
export function fitPitches(pitches: PitchRange, height: number, drums: boolean): PitchRange {
    const { least, most } = drums ? KIT_ROW : ROW;
    const rows = Math.min(128, Math.max(height / most, Math.min(height / least, span(pitches))));
    return rows === span(pitches) ? pitches : pitchesRound((pitches.lo + pitches.hi + 1) / 2, rows);
}

/** The pitches a clip opens on: all its notes, or where most of them are. */
export function openingPitches(notes: readonly ArrangementNote[], height: number, drums: boolean): PitchRange {
    if (!notes.length) return fitPitches({ lo: 54, hi: 66 }, height, drums);
    const played = notes.map((note) => note.pitch).sort((a, b) => a - b);
    const all = { lo: played[0]! - 2, hi: played.at(-1)! + 2 };
    const least = height / (drums ? KIT_ROW : ROW).least;
    return span(all) <= least ? fitPitches(all, height, drums) : pitchesRound(played[played.length >> 1]! + 0.5, least);
}

/** Up (`by` above 0) or down, as far as there are pitches. */
export function movePitches(pitches: PitchRange, by: number): PitchRange {
    const lo = Math.max(0, Math.min(128 - span(pitches), pitches.lo + by));
    return { lo, hi: lo + span(pitches) - 1 };
}

/** Rows `by` times as tall, as far as a hand and the height allow. The pitch `about` stays where it is. */
export function scalePitches(pitches: PitchRange, by: number, about: number, height: number, drums: boolean): PitchRange {
    const { least, most } = drums ? KIT_ROW : ROW;
    const rows = Math.min(128, Math.max(height / most, Math.min(height / least, span(pitches) / by)));
    const lo = Math.max(0, Math.min(128 - rows, about - (about - pitches.lo) * rows / span(pitches)));
    return { lo, hi: lo + rows - 1 };
}

/** Moved just far enough that `lo` to `hi` can be seen, with a row to spare. */
export function showPitches(pitches: PitchRange, lo: number, hi: number): PitchRange {
    const by = hi > pitches.hi ? hi + 1 - pitches.hi : lo < pitches.lo ? lo - 1 - pitches.lo : 0;
    return by ? movePitches(pitches, by) : pitches;
}

export function betweenPitches(from: PitchRange, to: PitchRange, at: number): PitchRange {
    return at >= 1 ? to : { lo: from.lo + (to.lo - from.lo) * at, hi: from.hi + (to.hi - from.hi) * at };
}

/** Every pitch with a row that shows, the highest first. */
export function pitchesShown({ lo, hi }: PitchRange): number[] {
    const top = Math.min(127, Math.ceil(hi));
    return Array.from({ length: Math.max(0, top - Math.max(0, Math.floor(lo)) + 1) }, (_, index) => top - index);
}

/** How full of its track's colour a note is drawn, 0 to 1: the harder it was played, the fuller. */
export function noteForce(velocity = 96): number {
    return 0.28 + 0.67 * Math.max(0, Math.min(127, velocity)) / 127;
}

/**
 * The General MIDI percussion map, as this app actually knows it.
 *
 * It lives HERE, beside the predicate that reads it, and `PianoRoll` imports it
 * for the key gutter — one map, one meaning. It used to be declared privately in
 * `PianoRoll.tsx`, which is how the roll came to label a pitch `Ride` while the
 * predicate that put it in drum mode had never looked at this map at all.
 */
export const GM_DRUM_NAMES: Readonly<Record<number, string>> = {
    35: 'Kick 2', 36: 'Kick', 37: 'Side stick', 38: 'Snare', 39: 'Clap', 40: 'Snare 2',
    41: 'Floor tom 2', 42: 'Closed HH', 43: 'Floor tom', 44: 'Pedal HH', 45: 'Low tom',
    46: 'Open HH', 47: 'Mid tom 2', 48: 'Mid tom', 49: 'Crash', 50: 'High tom',
    51: 'Ride', 52: 'China', 53: 'Ride bell', 54: 'Tambourine', 55: 'Splash',
    56: 'Cowbell', 57: 'Crash 2', 59: 'Ride 2', 60: 'High bongo', 61: 'Low bongo',
};

/** Quarter-note ticks, as the engine's song counts them (`PPQ` in
 *  `core/oj-timeline/src/song.rs`). Only a default — a caller with a real
 *  arrangement passes its own. */
const DEFAULT_PPQ = 960;

/**
 * The longest a note may be and still read as a HIT rather than a pitch: a
 * sixteenth. A drum is struck, not held, so length carries no musical meaning on
 * a kit and drum mode is free to draw every note as one 10px diamond. That is
 * exactly why guessing wrong is expensive: a melodic part opened as drums loses
 * the difference between a 480-tick note and a 60-tick one, and gets a key gutter
 * full of `Ride` and `Cowbell` for pitches the player hears as chords.
 */
const HIT_TICKS = DEFAULT_PPQ / 4;

/** Words a human or an importer writes when the track IS a kit. */
const KIT_WORDS = /\b(drum|drums|kit|perc|percussion|beat|beats|groove)\b/i;

/**
 * What a caller can tell the predicate about the track, beyond its notes.
 *
 * These are the only kit DECLARATIONS this codebase can actually make. There is
 * no channel on an `ArrangementNote` — `{ id, tick, durTick, pitch, vel }` is the
 * whole shape — so "channel 10" is not a signal we have, and pretending otherwise
 * would be the same guess in a smarter costume.
 */
export interface DrumDetectionContext {
    /** The bound instrument's registry `category` is `percussion`. The one
     *  unambiguous statement in the system: the player picked a kit. */
    instrumentIsPercussion?: boolean;
    /** The track's name, as the player typed it or an importer wrote it. */
    trackName?: string;
    /** The bound instrument's id, e.g. `gm-standard-kit`. */
    instrumentId?: string;
    /** The arrangement's tick resolution, when the caller has one. */
    ppq?: number;
}

/**
 * Does this clip open as a drum grid?
 *
 * The old rule was `pitches.size <= 16 && every pitch in [35, 81]` — which is
 * MOST TONAL MUSIC. The shipped starter's "Nylon Chords" (a four-note karplus
 * arpeggio in A minor) matched it, so the first clip a new player ever opened
 * rendered as duration-less diamonds beside a gutter reading
 * `D5 · C♯5 · … · Low bongo · Ride · Cowbell`. Pre-existing, but the New DNA roll,
 * the new inline roll and the new starter together put it on the first-run path.
 *
 * So the rule now needs a DRUM-KIT SIGNAL, in descending order of how much the
 * system actually knows:
 *
 *  1. **The instrument is a kit.** `instrumentIsPercussion` — a fact, not a guess.
 *  2. **Someone said so in a name.** A track or instrument called `Drums`, `Kit`,
 *     `Perc`, `Groove`. Weak evidence, but it is evidence; a hash of pitches is not.
 *  3. **The material has the shape of a kit and NOTHING else.** Few distinct
 *     pitches, every one of them named in {@link GM_DRUM_NAMES} (not merely inside
 *     a 47-semitone window), and not one sustained note. A single held note is
 *     enough to disqualify: things you hold are pitches.
 *
 * Ties go to melodic on purpose. Opening a kit in melodic mode costs one click of
 * the `Drums` toggle; opening a song in drum mode misnames every row and throws
 * away every duration on screen.
 */
export function shouldAutoDetectDrums(
    notes: readonly ArrangementNote[],
    context: DrumDetectionContext = {},
): boolean {
    if (notes.length === 0) return false;
    if (context.instrumentIsPercussion) return true;
    if (KIT_WORDS.test(context.trackName ?? '') || KIT_WORDS.test(context.instrumentId ?? '')) return true;

    const pitches = new Set(notes.map((note) => note.pitch));
    if (pitches.size > 16) return false;
    if (![...pitches].every((pitch) => pitch in GM_DRUM_NAMES)) return false;
    const hitTicks = context.ppq ? context.ppq / 4 : HIT_TICKS;
    return notes.every((note) => note.durTick <= hitTicks);
}

/**
 * The smallest note the resize edges are offered on (HA-18).
 *
 * `10` used to be an EXCLUSIVE floor (`width <= 10 → null`), so a note exactly
 * ten pixels wide — the width one `Ctrl+wheel` notch produced from the inline
 * roll's opening zoom — was still un-trimmable, and the player's only feedback
 * was a cursor that never changed. Ten pixels is enough for a 4px zone at each
 * end with two clear pixels of body between them, so ten pixels is where the
 * edges START working, not where they stop.
 */
export const MIN_RESIZE_EDGE_WIDTH_PX = 10;

export function resizeEdge(pointerX: number, width: number): 'start' | 'end' | null {
    if (width < MIN_RESIZE_EDGE_WIDTH_PX) return null;
    const zone = Math.min(8, width / 2 - 1);
    if (pointerX <= zone) return 'start';
    if (pointerX >= width - zone) return 'end';
    return null;
}

/** The narrowest half a beat may be when a clip opens: a note that short still has two ends and a middle to take. */
const HALF_BEAT = 24;

/**
 * The stretch of time one sees inside a clip: all of it with a little of what
 * is beside it, no closer than one bar and no further than a short note can be
 * taken by its ends. A clip too long for that opens where the hand was. A hand
 * that was closer already stays as close.
 */
export function clipTimeView(
    clip: { startTick: number; lengthTick: number },
    now: { leftTick: number; pxPerTick: number },
    { field, ticksPerBar, ticksPerBeat, atTick }: { field: number; ticksPerBar: number; ticksPerBeat: number; atTick?: number },
): { leftTick: number; pxPerTick: number } {
    const near = field / ticksPerBar;
    const far = HALF_BEAT / (ticksPerBeat / 2);
    const pxPerTick = Math.max(now.pxPerTick, Math.min(near, Math.max(far, (field * 0.86) / clip.lengthTick)));
    const seen = field / pxPerTick;
    const beside = seen * 0.07;
    const leftTick = clip.lengthTick <= seen
        ? clip.startTick - (seen - clip.lengthTick) / 2
        : Math.max(clip.startTick - beside, Math.min(clip.startTick + clip.lengthTick + beside - seen, (atTick ?? clip.startTick) - seen / 2));
    return { leftTick: Math.max(0, leftTick), pxPerTick };
}

/** What of a note its clip lets through, in ticks of the song; `null` when that is nothing. */
export function noteInSong(note: ArrangementNote, clip: ArrangementClip): { tick: number; endTick: number } | null {
    const start = clip.sourceStart ?? 0;
    const from = Math.max(start, note.tick);
    const to = Math.min(start + clip.lengthTick, note.tick + note.durTick);
    return to <= from ? null : { tick: clip.startTick + from - start, endTick: clip.startTick + to - start };
}

export interface Box { x: number; y: number; width: number; height: number }

/** The box that a drag from `a` to `b` goes over. */
export const boxBetween = (a: { x: number; y: number }, b: { x: number; y: number }): Box => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
