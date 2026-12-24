/**
 * A loop unrolled: the rounds it was played, laid one after another where it
 * lies, as they were heard (`show.ts` remembers them). A track that was silent
 * leaves a gap, what was played in the third round is there from the third on,
 * and a dial that a hand turned has a line. What stood behind the loop goes
 * along, and the loop is as long as all of it.
 *
 * What came the same round after round stays one clip that repeats, so that
 * a note of it is still changed in one place.
 */

import { evaluateAutomation } from './automation';
import { groupsOf, membersOf } from './groups';
import { deleteRange, insertTime } from './ops';
import { partOf, pulledTo } from './rounds';
import { STRIPS } from './strips';
import { linesOf, type Trail } from './turns';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack, AutomationPoint, Location, Source } from './types';
import type { Verb } from './verbs';

/** One time round the loop, as it was heard. Its ticks count from where the loop begins. */
export interface HeardRound {
    /** The song at its end. */
    song: Arrangement;
    /** Which tracks and clips were silent, from when on: the first from its beginning. */
    silent: ReadonlyArray<{ at: number; who: ReadonlySet<string> }>;
    /** Where hands had levels and dials (`node.port`), and what each was before. */
    dials: ReadonlyMap<string, { before: number; points: readonly AutomationPoint[] }>;
}

type Mint = (prefix: string) => string;
type Loop = Location & { endTick: number };

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;
/** The tracks of the song itself: a finished song beside it, to compare with, stays as it is. */
const ownOf = (tracks: readonly ArrangementTrack[]) => tracks.filter((track) => !track.aside);

/** What is not heard: a track that is muted, in a group that is, or beside one that is soloed, and a clip that is muted. */
export function silentIn(song: Pick<Arrangement, 'tracks'>): ReadonlySet<string> {
    const tracks = ownOf(song.tracks);
    const muted = new Set(tracks.filter((track) => track.mute).map(idOf));
    const soloed = tracks.filter((track) => track.solo).map(idOf);
    const alone = new Set(soloed.flatMap((id) => [id, ...groupsOf(tracks, id), ...membersOf(tracks, id).map(idOf)]));
    const silent = tracks.map(idOf).filter((id) => muted.has(id) || (muted.size > 0 && groupsOf(tracks, id).some((group) => muted.has(group))) || (soloed.length > 0 && !alone.has(id)));
    return new Set([...silent, ...tracks.flatMap(({ clips }) => clips.flatMap(({ id, mute }) => (mute && id ? [id] : [])))]);
}

/** Where in a round of `long` ticks none of `ids` is silent. */
function heardIn({ silent }: HeardRound, ids: readonly string[], long: number): Array<[from: number, to: number]> {
    const heard: Array<[number, number]> = [];
    silent.forEach(({ at, who }, i) => {
        const to = Math.min(long, silent[i + 1]?.at ?? long);
        if (ids.some((id) => who.has(id)) || to <= at) return;
        const last = heard.at(-1);
        if (last?.[1] === at) last[1] = to;
        else heard.push([at, to]);
    });
    return heard;
}

/** What a thing says, whatever the order it says it in. */
const wordsOf = (thing: object) => JSON.stringify(Object.entries(thing).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));

const written = new WeakMap<ArrangementNote[], string>();
/** What a source plays, whatever its notes are called. A sound is never changed: another is another source. */
function playedBy(source: Source): string {
    if (source.kind === 'audio') return source.id;
    let words = written.get(source.notes);
    if (words === undefined) {
        words = source.notes.map(({ id: _, ...note }) => wordsOf(note)).sort().join('\n');
        written.set(source.notes, words);
    }
    return [words, ...STRIPS.map((strip) => JSON.stringify(source[strip]))].join('\n');
}

/** The sources the rounds play: the song's own where it still plays the same, and else, as it was then, one more. */
class Sources {
    readonly added: Verb[] = [];
    private readonly known = new Map<string, Map<string, string>>();
    private readonly now: Readonly<Record<string, Source>>;
    private readonly mint: Mint;

    constructor(now: Readonly<Record<string, Source>>, mint: Mint) {
        this.now = now;
        this.mint = mint;
    }

    idFor(source: Source): string {
        const now = this.now[source.id];
        const words = playedBy(source);
        if (now && (now === source || playedBy(now) === words)) return source.id;
        const versions = this.known.get(source.id) ?? new Map<string, string>();
        this.known.set(source.id, versions);
        let id = versions.get(words);
        if (id === undefined) {
            id = now || versions.size ? this.mint(`src:${source.kind}`) : source.id;
            versions.set(words, id);
            const again = id !== source.id && source.kind === 'midi' ? { notes: source.notes.map((note) => ({ ...note, id: this.mint('note') })) } : {};
            this.added.push({ kind: 'addSource', source: { ...source, ...again, id } });
        }
        return id;
    }
}

/** Whether a part of a round fills it and goes on into the next as if it had been pulled there. */
const goesOn = (clip: ArrangementClip, long: number): boolean => clip.lengthTick === long && !clip.into && long % (clip.round ?? long) === 0 && !clip.fadeIn && !clip.fadeOut && !clip.envelope;

/** The clips of a track in all the rounds, from `start` on. */
function laid(id: string, rounds: readonly HeardRound[], loop: Loop, sources: Sources, mint: Mint): ArrangementClip[] {
    const long = loop.endTick - loop.startTick;
    const clips: ArrangementClip[] = [];
    /** What the round before left open, by what it plays. */
    let open = new Map<string, { clip: ArrangementClip; song: Arrangement }>();
    rounds.forEach((round, i) => {
        const next: typeof open = new Map();
        const starts = loop.startTick + i * long;
        const track = round.song.tracks.find((item) => idOf(item) === id);
        for (const { mute, ...clip } of track?.clips ?? []) {
            const heard = heardIn(round, [id, clip.id ?? id], long);
            // One that was muted all along is not lost: it is there, and muted.
            const still = !heard.length && mute === true;
            for (const [from, to] of still ? heardIn(round, [id], long) : heard) {
                const source = round.song.sources?.[clip.sourceId];
                const begins = Math.max(clip.startTick, loop.startTick + from);
                const ends = Math.min(clip.startTick + clip.lengthTick, loop.startTick + to);
                if (!source || ends <= begins) continue;
                const part = partOf(round.song, clip, begins, ends);
                const { id: _, startTick: _at, ...plays } = { ...part, ...(still && { mute }), sourceId: sources.idFor(source) };
                const words = wordsOf(plays);
                const before = goesOn(part, long) ? open.get(words) : undefined;
                if (before) {
                    Object.assign(before.clip, pulledTo(before.song, { ...before.clip, sourceId: clip.sourceId }, starts + long), { sourceId: before.clip.sourceId });
                    next.set(words, before);
                    continue;
                }
                const made: ArrangementClip = { ...plays, id: mint('clip'), startTick: starts + begins - loop.startTick };
                clips.push(made);
                if (goesOn(part, long)) next.set(words, { clip: made, song: round.song });
            }
        }
        open = next;
    });
    return clips;
}

/** The lines a track has already, with each round's part of them after the other. */
function drawnOn(track: ArrangementTrack, rounds: readonly HeardRound[], loop: Loop): Verb[] {
    const long = loop.endTick - loop.startTick;
    const by = (rounds.length - 1) * long;
    return (track.automation ?? []).flatMap((lane): Verb[] => {
        if (!lane.id || !lane.points.length) return [];
        const then = rounds.map(({ song }) => song.tracks.flatMap((item) => item.automation ?? []).find((item) => item.id === lane.id && item.points.length) ?? lane);
        const behind = lane.points.filter(({ tick }) => tick >= loop.endTick).map(({ tick, value }) => ({ tick: tick + by, value }));
        const ahead = lane.points.filter(({ tick }) => tick < loop.startTick);
        const inside = then.flatMap(({ points, interp }, i): AutomationPoint[] => {
            const at = (tick: number) => ({ tick: tick + i * long, value: evaluateAutomation(points, tick, interp)! });
            const own = points.filter(({ tick }) => tick > loop.startTick && tick < loop.endTick).map(({ tick }) => at(tick));
            const ends = [at(loop.startTick), ...own, ...(interp === 'Linear' && own.at(-1)?.tick !== loop.endTick - 1 + i * long ? [at(loop.endTick - 1)] : [])];
            return own.length || ends[0]!.value !== ends.at(-1)!.value || i === 0 ? ends : [ends[0]!];
        });
        // One value all along needs no points for it.
        const same = inside.every(({ value }) => value === inside[0]!.value);
        const points = [...ahead, ...(same && inside[0]!.value === (ahead.at(-1) ?? behind[0])?.value ? [] : same ? [inside[0]!, inside.at(-1)!] : inside), ...behind];
        const toTick = Math.max(lane.points.at(-1)!.tick, points.at(-1)!.tick);
        return [{ kind: 'setAutomationRange', laneId: lane.id, fromTick: 0, toTick, points }];
    });
}

/** What hands turned that has no line yet, along all the rounds. */
function trailsOf(rounds: readonly HeardRound[], loop: Loop): Trail[] {
    const long = loop.endTick - loop.startTick;
    const trails = new Map<string, { ref: string; before: number; points: AutomationPoint[] }>();
    rounds.forEach(({ dials }, i) => {
        for (const [ref, { before, points }] of dials) {
            const trail = trails.get(ref) ?? { ref, before, points: [{ tick: loop.startTick, value: before }] };
            trails.set(ref, trail);
            trail.points.push(...points.map(({ tick, value }) => ({ tick: loop.startTick + i * long + tick, value })));
        }
    });
    return [...trails.values()];
}

/** Which tracks are switched on or off when the gaps say it: the ones that were heard are on, the others stay silent. */
function switched(arrangement: Arrangement, rounds: readonly HeardRound[]): Verb[] {
    const all = ownOf(arrangement.tracks).map(idOf);
    const states = rounds.flatMap(({ silent }) => silent.map(({ who }) => all.filter((id) => who.has(id)).join('\n')));
    if (new Set(states).size < 2) return [];
    const heard = new Set(rounds.flatMap(({ silent }) => silent.flatMap(({ who }) => all.filter((id) => !who.has(id)))));
    for (const id of [...heard]) for (const group of groupsOf(arrangement.tracks, id)) heard.add(group);
    return ownOf(arrangement.tracks).flatMap((track): Verb[] => {
        const trackId = idOf(track);
        const mute = !heard.has(trackId);
        return [
            ...(track.solo ? [{ kind: 'setTrackSolo', trackId, solo: false } as const] : []),
            ...((track.mute ?? false) === mute ? [] : [{ kind: 'setTrackMute', trackId, mute } as const]),
        ];
    });
}

/** The edit that puts `rounds` in the song in place of its loop: nothing for fewer than two. */
export function unrolled(arrangement: Arrangement, loop: Loop, rounds: readonly HeardRound[], mint: Mint): Verb[] {
    if (rounds.length < 2) return [];
    const long = loop.endTick - loop.startTick;
    const by = (rounds.length - 1) * long;
    const ids = ownOf(arrangement.tracks).map(idOf);
    const sources = new Sources(arrangement.sources ?? {}, mint);
    const clips = ids.flatMap((trackId) => laid(trackId, rounds, loop, sources, mint).map((clip): Verb => ({ kind: 'addClip', trackId, clip })));
    // The lines are laid whole, further down.
    const bare = { ...arrangement, tracks: arrangement.tracks.map((track) => ({ ...track, automation: [] })) };
    return [
        ...deleteRange(bare, loop.startTick, loop.endTick, ids, mint).verbs,
        ...insertTime(arrangement, loop.endTick, by, ids).verbs,
        ...sources.added,
        ...clips,
        ...arrangement.tracks.flatMap((track) => drawnOn(track, rounds, loop)),
        ...linesOf(arrangement, trailsOf(rounds, loop), mint),
        ...switched(arrangement, rounds),
        { kind: 'setLoopRange', location: { ...loop, endTick: loop.endTick + by } },
    ];
}
