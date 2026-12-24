/** What was just played, as the assistant reads it with an ask, and as a `played` line puts it into the song. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { docFromLines } from '../../../core/protocol';
import { CORE_KIND_KEY } from '../../../core/projection';
import type { GraphNode } from '../../../engine/types';
import { useInk } from '../../../song/ink';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { askText } from '../loop';
import { printPlayed, takePlayed } from '../played';

const patch = docFromLines(['node keys keys.in', 'node synth audio.poly', 'node drums instrument.drums']);
const binding = { session: { patch }, model: () => ({ patch }) } as unknown as CoreGraphBinding;
const node = (id: string, kind: string): [string, GraphNode] => [id, { id, type: 'core-kind', category: 'instruments', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind, name: id }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode];

let now = 0;
/** At 120 beats a minute, as the page has it before anybody set a tempo. */
const PER_MS = (960 * 120) / 60_000;
const play = (on: string, strokes: [ms: number, pitch: number, vel?: number, long?: number][]) => {
    const zero = now;
    for (const [ms, pitch, vel = 100, long = 100] of strokes) {
        useInk.getState().press('keys', pitch, vel, zero + ms, { tick: 0, rolling: false, ticksPerMs: PER_MS }, on);
        useInk.getState().release('keys', pitch, zero + ms + long);
        now = zero + ms + long;
    }
};

beforeEach(() => {
    now += 100_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    useArrangementStore.getState().setArrangement(null);
    useArrangementStore.setState({ playheadTick: 0, isPlaying: false, isRecording: false, loopEnabled: false });
    useEditingContextStore.getState().clearSelection('arrangement');
    useHistoryStore.getState().clear();
    useInk.setState({ phrases: [], looked: {} });
    useGraphStore.setState({ nodes: new Map([node('keys', 'keys.in'), node('synth', 'audio.poly'), node('drums', 'instrument.drums')]), connections: new Map() });
});
afterEach(() => {
    vi.restoreAllMocks();
    useArrangementStore.getState().setArrangement(null);
    useInk.setState({ phrases: [], looked: {} });
});

/** A bar of kick and snare at 90 beats a minute. */
const BEAT: [number, number][] = [[0, 36], [667, 38], [1333, 36], [1667, 36], [2000, 38]];

describe('what was just played', () => {
    it('is told with its tempo, in the lines that write music', () => {
        play('drums', BEAT);
        expect(printPlayed(binding, now).split('\n')).toEqual(['# about 90 bpm, 1 bar', expect.stringMatching(/^notes drums 1 kick/), expect.stringMatching(/^notes drums 1\.2 snare/)]);
        expect(askText({ patch: '', before: [], ask: { words: 'add a bass to that' }, played: printPlayed(binding, now) })).toContain('`played loop` loops it too');
    });

    it('is nothing when nobody played, or it is in the song already', async () => {
        expect(printPlayed(binding, now)).toBe('');
        expect(await takePlayed(now, false)).toContain('nothing');
        play('synth', [[0, 60], [500, 64]]);
        expect(await takePlayed(now, false)).toBeNull();
        expect(printPlayed(binding, now)).toBe('');
        expect(useArrangementStore.getState().arrangement!.tracks.map(({ ref, clips }) => [ref, clips.length])).toEqual([['synth', 1]]);
    });

    it('is what they had played when they asked, whatever they play while it is worked on', async () => {
        play('drums', BEAT);
        const asked = now;
        now += 6000;
        play('drums', [[0, 49], [300, 49]]);
        expect(printPlayed(binding, asked)).not.toContain('crash');
        expect(await takePlayed(asked, true)).toBeNull();
        const { arrangement, loopEnabled } = useArrangementStore.getState();
        expect(arrangement!.tempoBpm).toBe(90);
        expect(loopEnabled).toBe(true);
        const pitches = Object.values(arrangement!.sources!).flatMap((source) => (source.kind === 'midi' ? source.notes.map(({ pitch }) => pitch) : []));
        expect(pitches.sort()).toEqual([36, 36, 36, 38, 38]);
    });
});
