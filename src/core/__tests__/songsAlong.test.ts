import { describe, expect, it } from 'vitest';
import { Following, goneOn, goneRound, lastHeard, playedTo, wentOn, type Stretch } from '../songsAlong';

/** 120 BPM: two beats a second, the first downbeat half a second in. */
const GRID = { bpm: 120, first: 0.5 };

/** Both places as they are said 30 times a second, the song's `late` seconds after the transport's. */
function plays(following: Following, { beat, seconds, long, late = 0.03 }: { beat: number; seconds: number; long: number; late?: number }) {
    for (let at = 0; at <= long; at += 1 / 30) following.hear(beat + at * 2, Math.max(0, seconds + at - late));
}
function follow() {
    const told: Stretch[] = [];
    return { told, following: new Following(GRID, (stretch) => told.push(stretch)) };
}

describe('a song that is played along with the timeline', () => {
    it('lies beat on beat, from the beat it came in on to where it stopped, however late its words come', () => {
        const { told, following } = follow();
        // Its first downbeat on bar 3, for ten seconds.
        plays(following, { beat: 8, seconds: 0.5, long: 10 });
        following.end(true);
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ from: 8, at: 0.5, goesOn: true });
        expect(told[0]!.to).toBeCloseTo(28, 0);
    });

    it('begins with its file where that begins before a beat, and never before the timeline', () => {
        const { told, following } = follow();
        plays(following, { beat: 7, seconds: 0, long: 5 });
        following.end();
        expect(told[0]).toMatchObject({ from: 7, at: 0 });
        const early = follow();
        early.following.hear(0, 0.4);
        plays(early.following, { beat: 0, seconds: 0.5, long: 5 });
        early.following.end();
        expect(early.told[0]!.from).toBeGreaterThanOrEqual(0);
    });

    it('is another part after a jump of either, and one word from before is none', () => {
        const { told, following } = follow();
        plays(following, { beat: 8, seconds: 0.5, long: 4 });
        // The hand goes to another place in the song: sixteen beats on.
        plays(following, { beat: 16, seconds: 12.5, long: 4 });
        following.hear(24, 0.5);
        plays(following, { beat: 24, seconds: 16.5, long: 2 });
        following.end();
        expect(told.map(({ from, at }) => ({ from, at }))).toEqual([{ from: 8, at: 0.5 }, { from: 16, at: 12.5 }]);
        expect(told[1]!.to).toBeCloseTo(28, 0);
    });

    it('has every round of a loop, each up to the next, however late its words come', () => {
        for (const late of [0, 0.01, 0.02, 0.03, 0.06]) {
            const { told, following } = follow();
            // Eight beats that go round: four seconds from the first downbeat on.
            for (let at = 0; at <= 20; at += 1 / 30) following.hear(8 + at * 2, 0.5 + ((Math.max(0, at - late)) % 4));
            following.end();
            const rounds = lastHeard(told.map((one) => ({ ...one, node: 'deck' }))).reverse();
            expect(rounds.map(({ from }) => from)).toEqual([8, 16, 24, 32, 40]);
            expect(rounds.slice(0, 4).map(({ to }) => to)).toEqual([16, 24, 32, 40]);
        }
    });

    it('is there with what was played to it, and not with what was played to another song at the same bars later', () => {
        const { told, following } = follow();
        plays(following, { beat: 0, seconds: 0.5, long: 10 });
        following.end(true);
        const [song] = told;
        expect(playedTo(song!, song!.since, song!.until)).toBe(true);
        // A note just before the first word of the song, and one that began before its end and is held on.
        expect(playedTo(song!, song!.since - 400, song!.since - 200)).toBe(true);
        expect(playedTo(song!, song!.until - 10, song!.until + 9000)).toBe(true);
        expect(playedTo(song!, song!.until + 4000, song!.until + 6000)).toBe(false);
    });

    it('is nothing when it was only touched', () => {
        const { told, following } = follow();
        plays(following, { beat: 8, seconds: 0.5, long: 0.3 });
        following.end();
        expect(told).toEqual([]);
    });

    it('is kept once where a loop brought it back to the same place', () => {
        const rounds = [0, 1, 2].map((round) => ({ node: 'deck', from: 0, to: 16, at: round * 8, goesOn: false }));
        const other = { node: 'other', from: 4, to: 8, at: 0, goesOn: false };
        expect(lastHeard([...rounds, other])).toEqual([other, rounds[2]]);
    });

    it('is one part where a busy page heard its words late, with the fade and the level it has now', () => {
        const part = { bpm: 120, leaves: null as number | null, heard: 1, came: 0, gain: 1 };
        const one = { ...part, from: 8, to: 34.5, at: 0.5, since: 0, until: 13_250, came: 32 };
        const next = { ...part, from: 38, to: 60, at: 15.5, since: 15_000, until: 26_000, came: 38, gain: 0.5 };
        expect(goneOn(one, next)).toEqual({ ...next, from: 8, at: 0.5, since: 0 });
        expect(goneOn({ ...one, leaves: 30 }, { ...next, leaves: 30 })).toMatchObject({ from: 8, to: 60, leaves: 30 });
        // Another part of the song, a longer rest, another tempo.
        expect(goneOn(one, { ...next, at: 16 })).toBeNull();
        expect(goneOn(one, { ...next, from: 40, at: 16.5 })).toBeNull();
        expect(goneOn(one, { ...next, bpm: 60 })).toBeNull();
        // A cut on a Decks took it away and brought it back on the beat.
        expect(goneOn(one, { ...next, heard: 2 })).toBeNull();
        expect(goneOn({ ...one, leaves: 30 }, next)).toBeNull();
        // The timeline went round: the same place again, or the beats after it a round later.
        expect(goneOn(one, { ...one, since: 13_300, until: 26_000 })).toBeNull();
        expect(goneOn(one, { ...next, since: 31_000 })).toBeNull();
    });

    it('goes on past a Stop that came just after late words had ended it', () => {
        const { told, following } = follow();
        plays(following, { beat: 0, seconds: 0.5, long: 4 });
        // The page stood still: the song's words are half a second behind for a moment.
        plays(following, { beat: 8, seconds: 4.5, long: 0.2, late: 0.5 });
        following.end(true);
        expect(told.map(({ goesOn }) => goesOn)).toEqual([false]);
        const one = { heard: 3, leaves: null, until: 5000 };
        expect(wentOn(one, 3, 5300)).toBe(true);
        // It was cut or stopped before, its row left, or that was a while ago.
        expect(wentOn(one, 4, 5300)).toBe(false);
        expect(wentOn({ ...one, leaves: 8 }, 3, 5300)).toBe(false);
        expect(wentOn(one, 3, 9500)).toBe(false);
    });

    it('is one clip that goes round where a loop played, also one that came in half way', () => {
        const heard = { bpm: 120, goesOn: false, leaves: null };
        // Four bars from the first downbeat on, and the first time only the last of them.
        const parts = [{ from: 8, to: 12, at: 6.5 }, { from: 12, to: 28, at: 0.5 }, { from: 28, to: 44, at: 0.5 }, { from: 44, to: 50, at: 0.5 }].map((part) => ({ ...heard, ...part }));
        const [first, ...more] = parts;
        const all = more.reduce((one, next) => goneRound(one, next)!, first!);
        expect(all).toMatchObject({ from: 8, to: 50, at: 0.5, round: 16, into: 12 });
        // It stopped in the middle of a round: what comes now is no round of it.
        expect(goneRound(all, { ...heard, from: 50, to: 60, at: 0.5 })).toBeNull();
        // Further on in the song, after a rest, or in another tempo it is another part.
        expect(goneRound(parts[0]!, { ...heard, from: 12, to: 20, at: 20.5 })).toBeNull();
        expect(goneRound(parts[1]!, { ...heard, from: 30, to: 40, at: 0.5 })).toBeNull();
        expect(goneRound(parts[1]!, { ...parts[2]!, bpm: 60 })).toBeNull();
    });
});
