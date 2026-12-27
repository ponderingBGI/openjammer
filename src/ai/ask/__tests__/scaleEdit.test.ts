import { describe, expect, it } from 'vitest';
import type { Arrangement, ArrangementTrack } from '../../../song/types';
import { heardOf, roundsOf } from '../../../song/rounds';
import { arrangementLengthTicks, barOf, barToTick, meterAt, timebase } from '../../../song/time';
import { sectionSpans } from '../../../song/sections';
import { heldOf } from '../chosen';
import { whatIsWrong, type Played, type Written } from '../wrong';
import { planMusic, splitMusic, type Players } from '../music';

/** Naive O(total_notes^2) reference implementation of whatIsWrong for exact equivalence verification. */
function referenceWhatIsWrong(before: Arrangement, after: Arrangement, written: readonly Written[], played: Played): string[] {
    const tb = timebase(after);
    const signOf = (track: ArrangementTrack, tick: number, end: number, pitch: number) => `${track.id ?? track.ref} ${tick} ${end} ${pitch}`;
    const extract = (song: Arrangement, prior?: ReadonlySet<string>) => {
        const out: Array<{ track: ArrangementTrack; tick: number; end: number; pitch: number; fresh: boolean }> = [];
        for (const track of song.tracks) {
            for (const clip of track.clips) {
                if (!clip.id || clip.mute) continue;
                const source = song.sources?.[clip.sourceId];
                if (source?.kind !== 'midi') continue;
                const rounds = roundsOf(clip);
                for (const note of source.notes) {
                    for (const h of heardOf(note, clip, rounds)) {
                        if (h.tick !== note.tick + h.shift) continue;
                        out.push({
                            track,
                            tick: h.tick,
                            end: h.endTick,
                            pitch: note.pitch,
                            fresh: prior ? !prior.has(signOf(track, h.tick, h.endTick, note.pitch)) : false,
                        });
                    }
                }
            }
        }
        return out;
    };
    const beforeSigns = new Set(extract(before).map((n) => signOf(n.track, n.tick, n.end, n.pitch)));
    const notes = extract(after, beforeSigns);
    const fresh = notes.filter((n) => n.fresh);
    const short = (value: number) => String(Math.round(value * 100) / 100);
    const inBars = (bars: readonly number[]) => (bars.length === 1 ? `Bar ${bars[0]}` : `Bars ${bars.slice(0, 4).join(', ')}${bars.length > 4 ? ` and ${bars.length - 4} more` : ''}`);
    const spans = sectionSpans(after.locations ?? [], arrangementLengthTicks(after));
    const runOn = written.flatMap(({ track, start, end }) => {
        const here = spans.find(({ fromTick, toTick }) => start >= fromTick && start < toTick);
        const next = here && spans.find(({ fromTick }) => fromTick === here.toTick);
        if (!next || end <= next.fromTick || end >= next.fromTick + meterAt(tb, next.fromTick).ticksPerBar) return [];
        const beats = (end - next.fromTick) / meterAt(tb, next.fromTick).ticksPerBeat;
        return beats < 0.1 ? [] : [`${track} runs on into ${next.location.name}, ${short(beats)} ${short(beats) === '1' ? 'beat' : 'beats'} of bar ${barOf(tb, next.fromTick)}.`];
    });
    const outReach = (() => {
        const past = new Map<string, Set<number>>();
        for (const { track, pitch } of fresh) {
            const has = played.reach(track);
            if (!has || (pitch >= has.low && pitch <= has.high)) continue;
            const what = `in ${played.called(track)}: the ${has.name} goes from ${played.keyName(has.low)} to ${played.keyName(has.high)}.`;
            past.set(what, (past.get(what) ?? new Set()).add(pitch));
        }
        return [...past].map(([what, keys]) => `${[...keys].slice(0, 4).map(played.keyName).join(', ')} ${what}`);
    })();
    const rubs = (() => {
        const found = new Map<string, { bars: number[]; ticks: number }>();
        const RUBS = new Set([1, 13]);
        let sounding: typeof notes = [];
        for (const note of notes.filter(({ track }) => played.pitched(track)).sort((a, b) => a.tick - b.tick)) {
            sounding = sounding.filter(({ end }) => end > note.tick);
            for (const other of sounding) {
                const ticks = Math.min(note.end, other.end) - note.tick;
                if (other.track === note.track || !(note.fresh || other.fresh) || !RUBS.has(Math.abs(note.pitch - other.pitch)) || ticks < meterAt(tb, note.tick).ticksPerBeat * 0.9) continue;
                const [one, two] = note.fresh ? [note, other] : [other, note];
                const what = `${played.keyName(one.pitch)} in ${played.called(one.track)} against ${played.keyName(two.pitch)} in ${played.called(two.track)}`;
                const those = found.get(what) ?? { bars: [], ticks: 0 };
                const bar = barOf(tb, note.tick);
                if (!those.bars.includes(bar)) those.bars.push(bar);
                found.set(what, { bars: those.bars, ticks: Math.max(those.ticks, ticks) });
            }
            sounding.push(note);
        }
        return [...found].map(([what, { bars, ticks }]) => {
            const beats = short(Math.round((ticks / meterAt(tb, barToTick(tb, bars[0]!)).ticksPerBeat) * 4) / 4);
            return `${inBars(bars)}: ${what} for ${bars.length > 1 ? 'up to ' : ''}${beats} ${beats === '1' ? 'beat' : 'beats'}.`;
        });
    })();
    const said = [...runOn, ...(fresh.length ? [...outReach, ...rubs] : [])];
    return said.length > 6 ? [...said.slice(0, 6), `And ${said.length - 6} more like these.`] : said;
}

function makeLargeSong(numTracks: number, bars = 8): Arrangement {
    const ppq = 960;
    const barTicks = ppq * 4;
    const sources: NonNullable<Arrangement['sources']> = {};
    const tracks: ArrangementTrack[] = [];
    for (let t = 0; t < numTracks; t++) {
        const srcId = `src:midi:t${t}`;
        const notes = [];
        for (let b = 0; b < bars; b++) {
            notes.push(
                { id: `n-${t}-${b}-0`, tick: b * barTicks, durTick: ppq * 2, pitch: 48 + (t % 24), vel: 96 },
                { id: `n-${t}-${b}-1`, tick: b * barTicks + ppq * 2, durTick: ppq * 2, pitch: 55 + (t % 12), vel: 88 },
            );
        }
        sources[srcId] = { id: srcId, kind: 'midi', name: `Track ${t}`, notes, lengthTick: bars * barTicks };
        tracks.push({
            id: `track-${t}`,
            ref: `inst_${t}`,
            name: `Inst ${t}`,
            clips: [{ id: `clip_${t}`, sourceId: srcId, startTick: 0, lengthTick: bars * barTicks }],
        });
    }
    return {
        name: 'Scale Test Song',
        tempoBpm: 120,
        ppq,
        timeSignature: [4, 4],
        key: 'C major',
        graph: { nodes: [], connections: [] },
        tracks,
        sources,
        locations: [
            { id: 's1', name: 'Intro', kind: 'section', startTick: 0 },
            { id: 's2', name: 'Verse', kind: 'section', startTick: 4 * barTicks },
        ],
    };
}

const basicPlayed: Played = {
    pitched: (track) => track.ref !== 'drums',
    reach: (track) => (track.ref === 'inst_0' ? { name: 'cello', low: 36, high: 72 } : undefined),
    keyName: (k) => `k${k}`,
    called: (t) => t.id ?? t.ref,
};

describe('agent edit & validation scaling', () => {
    it('whatIsWrong matches naive reference across rubs, loops, clip splits, and out-of-reach notes', () => {
        const ppq = 960;
        const bar = ppq * 4;
        const before: Arrangement = {
            name: 'Ref',
            tempoBpm: 120,
            ppq,
            timeSignature: [4, 4],
            graph: { nodes: [], connections: [] },
            sources: {
                sLead: {
                    id: 'sLead',
                    kind: 'midi',
                    name: 'Lead',
                    lengthTick: bar * 2,
                    notes: [{ id: 'l1', tick: 0, durTick: ppq * 2, pitch: 60, vel: 96 }],
                },
                sPad: {
                    id: 'sPad',
                    kind: 'midi',
                    name: 'Pad',
                    lengthTick: bar,
                    notes: [
                        { id: 'p1', tick: 0, durTick: ppq * 4, pitch: 61, vel: 80 },
                        { id: 'p2', tick: 0, durTick: ppq * 4, pitch: 73, vel: 80 },
                    ],
                },
                sBass: {
                    id: 'sBass',
                    kind: 'midi',
                    name: 'Bass',
                    lengthTick: bar * 2,
                    notes: [{ id: 'b1', tick: bar, durTick: ppq * 2, pitch: 47, vel: 96 }],
                },
                sDrums: {
                    id: 'sDrums',
                    kind: 'midi',
                    name: 'Drums',
                    lengthTick: bar * 2,
                    notes: [{ id: 'd1', tick: 0, durTick: ppq * 2, pitch: 61, vel: 100 }],
                },
            },
            tracks: [
                { id: 'lead', ref: 'inst_0', clips: [{ id: 'cLead', sourceId: 'sLead', startTick: 0, lengthTick: bar * 2 }] },
                { id: 'pad', ref: 'pad', clips: [{ id: 'cPad', sourceId: 'sPad', startTick: 0, lengthTick: bar * 2, round: bar }] },
                { id: 'bass', ref: 'bass', clips: [{ id: 'cBass', sourceId: 'sBass', startTick: 0, lengthTick: bar * 2 }] },
                { id: 'beat', ref: 'drums', clips: [{ id: 'cDrums', sourceId: 'sDrums', startTick: 0, lengthTick: bar * 2 }] },
            ],
        };

        // Add notes on lead (rubbing with looped pad at +1 and +13, with bass at -13, and out-of-reach key 80)
        // while keeping existing l1 split into another clip (must NOT be treated as fresh!).
        const after: Arrangement = {
            ...before,
            sources: {
                ...before.sources,
                sLeadA: {
                    id: 'sLeadA',
                    kind: 'midi',
                    name: 'Lead A',
                    lengthTick: bar,
                    notes: [
                        { id: 'l1-copy', tick: 0, durTick: ppq * 2, pitch: 60, vel: 96 }, // same sign as before -> not fresh
                        { id: 'l2', tick: ppq * 2, durTick: ppq * 2, pitch: 60, vel: 96 }, // fresh: rubs pad (61, 73)
                    ],
                },
                sLeadB: {
                    id: 'sLeadB',
                    kind: 'midi',
                    name: 'Lead B',
                    lengthTick: bar,
                    notes: [
                        { id: 'l3', tick: 0, durTick: ppq * 2, pitch: 60, vel: 96 }, // fresh in bar 2: rubs looped pad (61, 73) and bass (47)
                        { id: 'l4', tick: ppq * 2, durTick: ppq, pitch: 80, vel: 96 }, // fresh out of reach (> 72)
                    ],
                },
            },
            tracks: [
                {
                    id: 'lead',
                    ref: 'inst_0',
                    clips: [
                        { id: 'cLeadA', sourceId: 'sLeadA', startTick: 0, lengthTick: bar },
                        { id: 'cLeadB', sourceId: 'sLeadB', startTick: bar, lengthTick: bar },
                    ],
                },
                ...before.tracks.slice(1),
            ],
        };

        const written: Written[] = [{ track: 'lead', start: 0, end: bar * 2 }];
        expect(whatIsWrong(before, after, written, basicPlayed)).toEqual(referenceWhatIsWrong(before, after, written, basicPlayed));
    });

    it('heldOf skips unrelated tracks and clips while preserving early-note and noteId semantics', () => {
        const song = makeLargeSong(100, 4);
        const ppq = song.ppq!;
        // Add an early pickup note just before bar 2 on track-0
        const src0 = song.sources!['src:midi:t0']!;
        if (src0.kind === 'midi') {
            src0.notes.push({
                id: 'early-pickup',
                tick: ppq * 4 - ppq / 16,
                durTick: ppq,
                pitch: 64,
                vel: 96,
            });
        }

        const byClip = heldOf(song, { clipIds: ['clip_50'] }, true);
        expect(byClip).toHaveLength(1);
        expect(byClip[0]!.track.id).toBe('track-50');
        expect(byClip[0]!.notes).toHaveLength(8);

        // Bar 2 range on track-0 must pick up the early pickup note crossing bar 2 line
        const bar2 = heldOf(song, { range: { trackIds: ['track-0'], fromTick: ppq * 4, toTick: ppq * 8 } }, true);
        expect(bar2).toHaveLength(1);
        expect(bar2[0]!.notes.some(({ note }) => note.id === 'early-pickup')).toBe(true);

        const byNote = heldOf(song, { noteIds: ['early-pickup', 'n-99-0-0'] }, true);
        expect(byNote.map((h) => h.track.id)).toEqual(['track-0', 'track-99']);
    });

    it('caps track list in missing-track errors on large songs and plans edits accurately', () => {
        const song = makeLargeSong(250, 4);
        const players: Players = {
            kindOf: () => 'audio.poly',
            reach: () => undefined,
            whyNot: () => null,
            instruments: () => song.tracks.map((t) => t.ref),
            taken: () => false,
            whyNoLane: () => null,
            shared: () => ({ voice: 'audio.reverb' }),
            reaches: () => true,
        };

        const bad = splitMusic('notes nonexistent 1 C4:1', song);
        expect('refused' in bad).toBe(false);
        const refused = planMusic(song, ('ops' in bad ? bad.ops : []), players, (p) => p);
        expect('refused' in refused).toBe(true);
        if ('refused' in refused) {
            expect(refused.refused).toContain('and 238 more');
            expect(refused.refused.length).toBeLessThan(350);
        }

        const good = splitMusic('notes track-0 5 C4:1 E4:1 G4:1 B4:1', song);
        expect('ops' in good).toBe(true);
        let seq = 0;
        const planned = planMusic(song, ('ops' in good ? good.ops : []), players, (p) => `${p}-${++seq}`);
        expect('refused' in planned).toBe(false);
        if (!('refused' in planned)) {
            expect(planned.said[0]).toContain('track-0 in bar 5');
            expect(whatIsWrong(song, planned.after, [{ track: 'track-0', start: 4 * 3840, end: 5 * 3840 }], basicPlayed)).toEqual(
                referenceWhatIsWrong(song, planned.after, [{ track: 'track-0', start: 4 * 3840, end: 5 * 3840 }], basicPlayed),
            );
        }
    });

    it('preserves exact isCalled _ vs - and first-track-wins shared precedence in splitMusic and planMusic', () => {
        const song: Arrangement = {
            name: 'Precedence',
            tempoBpm: 120,
            ppq: 960,
            timeSignature: [4, 4],
            graph: { nodes: [], connections: [] },
            tracks: [
                { id: 'rev', ref: 'rev', name: 'My Room', shared: true, hears: [], clips: [] },
                { id: 'other', ref: 'other', name: 'my-room', clips: [] },
                { id: 'bass_line', ref: 'bass_line', name: 'foo-bar', clips: [] },
            ],
        };
        const players: Players = {
            kindOf: () => 'audio.poly',
            reach: () => undefined,
            whyNot: () => null,
            instruments: () => ['other', 'bass_line'],
            taken: () => false,
            whyNoLane: () => null,
            shared: () => ({ voice: 'audio.reverb' }),
            reaches: () => true,
        };

        // Shared track at index 0 matches "my-room" via sharedName("My Room"), beating later track at index 1 with name="my-room".
        const splitFirst = splitMusic('set my-room.gain -3', song);
        expect('ops' in splitFirst).toBe(true);
        const plannedFirst = planMusic(song, 'ops' in splitFirst ? splitFirst.ops : [], players, (p) => p);
        expect('refused' in plannedFirst).toBe(false);
        if (!('refused' in plannedFirst)) {
            expect(plannedFirst.verbs).toEqual([{ kind: 'setTrackGain', trackId: 'rev', gainDb: -3 }]);
        }

        // track.name="foo-bar" must NOT match query "foo_bar" (plain() only applies to songId(nameOf(track)), not track.name).
        const splitNoUnderscoreName = splitMusic('set foo_bar.gain -3', song);
        expect('ops' in splitNoUnderscoreName && splitNoUnderscoreName.ops).toHaveLength(0);

        // Shared track with id="rev", name="My Room" must NOT match case-variant "REV" (sharedName only compares track.name).
        const splitNoRevUpper = splitMusic('set REV.gain -3', song);
        expect('ops' in splitNoRevUpper && splitNoRevUpper.ops).toHaveLength(0);

        // Track with escaped songId "bass_5fline" must NOT match "bass-5fline".
        const splitNoDashEscaped = splitMusic('set bass-5fline.gain -3', song);
        expect('ops' in splitNoDashEscaped && splitNoDashEscaped.ops).toHaveLength(0);
    });

    it('keeps cross-alias wires targeting a tracked instrument and its track input together in planEdit', async () => {
        const { planEdit } = await import('../patchText');
        const kinds = new Map([
            ['ctl.keys', { id: 'ctl.keys', dir: '', in: [], out: [{ name: 'notes', flow: 'event' as const, type: 'note' }] }],
            ['timeline.track', { id: 'timeline.track', dir: '', in: [{ name: 'input', flow: 'event' as const, type: 'note' }], out: [{ name: 'notes', flow: 'event' as const, type: 'note' }] }],
            ['audio.poly', { id: 'audio.poly', dir: '', in: [{ name: 'notes', flow: 'event' as const, type: 'note' }], out: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }] }],
            ['note.mix', { id: 'note.mix', dir: '', in: [{ name: 'a', flow: 'event' as const, type: 'note' }, { name: 'b', flow: 'event' as const, type: 'note' }], out: [{ name: 'notes', flow: 'event' as const, type: 'note' }] }],
        ]);
        const nodes = new Map([
            ['k1', { kind: 'ctl.keys', sets: new Map<string, string>() }],
            ['k2', { kind: 'ctl.keys', sets: new Map<string, string>() }],
            ['t1', { kind: 'timeline.track', sets: new Map<string, string>() }],
            ['synth', { kind: 'audio.poly', sets: new Map<string, string>() }],
        ]);
        const wires = new Map([['synth.notes', 't1.notes']]);
        const model = {
            patch: { nodes, wires },
            kinds,
            layout: { nodes: new Map(), wires: new Map() },
            song: { nodes: new Map(), wires: new Map() },
        };
        const planned = planEdit(
            model as unknown as Parameters<typeof planEdit>[0],
            new Set(nodes.keys()),
            'wire k1.notes -> synth.notes\nwire k2.notes -> t1.input',
            { placeOf: () => undefined },
        );
        expect('refused' in planned).toBe(false);
        if (!('refused' in planned)) {
            const wireTargets = [...planned.after.wires.values()];
            expect(wireTargets).toContain('k1.notes');
            expect(wireTargets).toContain('k2.notes');
        }
    });

    it('refreshes wiresByTarget aliases when an earlier wire connects a timeline.track to an instrument', async () => {
        const { planEdit } = await import('../patchText');
        const kinds = new Map([
            ['keys.in', { id: 'keys.in', dir: '', in: [], out: [{ name: 'notes', flow: 'event' as const, type: 'note' }] }],
            ['timeline.track', { id: 'timeline.track', dir: '', in: [{ name: 'input', flow: 'event' as const, type: 'note' }], out: [{ name: 'notes', flow: 'event' as const, type: 'note' }] }],
            ['audio.poly', { id: 'audio.poly', dir: '', in: [{ name: 'notes', flow: 'event' as const, type: 'note' }], out: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }] }],
            ['note.mix', { id: 'note.mix', dir: '', in: [{ name: 'a', flow: 'event' as const, type: 'note' }, { name: 'b', flow: 'event' as const, type: 'note' }], out: [{ name: 'notes', flow: 'event' as const, type: 'note' }] }],
        ]);
        const model = {
            patch: {
                nodes: new Map([
                    ['k1', { kind: 'keys.in', sets: new Map() }],
                    ['k2', { kind: 'keys.in', sets: new Map() }],
                    ['t', { kind: 'timeline.track', sets: new Map() }],
                    ['synth', { kind: 'audio.poly', sets: new Map() }],
                ]),
                wires: new Map<string, string>(),
            },
            kinds,
            layout: { nodes: new Map(), wires: new Map() },
            song: { nodes: new Map(), wires: new Map() },
        };
        // First wire connects t.notes -> synth.notes, changing throughTrack(after, 'synth.notes') -> 't.input'.
        // Both subsequent wires to synth.notes must recognize each other as same-target edits and mix into t.input.
        const planned = planEdit(
            model as unknown as Parameters<typeof planEdit>[0],
            new Set(['k1', 'k2', 't', 'synth']),
            'wire t.notes -> synth.notes\nwire k1.notes -> synth.notes\nwire k2.notes -> synth.notes',
            { placeOf: () => undefined },
        );
        expect('refused' in planned).toBe(false);
        if (!('refused' in planned)) {
            const sources = [...planned.after.wires.values()];
            expect(sources).toContain('t.notes');
            expect(sources).toContain('k1.notes');
            expect(sources).toContain('k2.notes');
        }
    });

    it('plans insert-filter and set-only edits accurately and fast on a 401-node patch', async () => {
        const { planAll } = await import('../levels');
        const kinds = new Map([
            ['audio.poly', { id: 'audio.poly', dir: '', in: [{ name: 'notes', flow: 'event' as const, type: 'note' }], out: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }] }],
            ['audio.lowpass', { id: 'audio.lowpass', dir: '', in: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }, { name: 'cutoff', flow: 'value' as const, type: 'number', default: 1000, min: 20, max: 20000 }], out: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }] }],
            ['audio.gain', { id: 'audio.gain', dir: '', in: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }, { name: 'gain', flow: 'value' as const, type: 'number', default: 1, min: 0, max: 2 }], out: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }] }],
            ['audio.out', { id: 'audio.out', dir: '', in: [{ name: 'audio', flow: 'stream' as const, type: 'audio' }], out: [] }],
        ]);
        const nodes = new Map<string, { kind: string; sets: Map<string, string> }>();
        const wires = new Map<string, string>();
        const layoutNodes = new Map<string, { kind: string; sets: Map<string, string> }>();
        const pos = new Map<string, { x: number; y: number }>();
        nodes.set('out', { kind: 'audio.out', sets: new Map() });
        layoutNodes.set('out', { kind: 'place', sets: new Map([['x', '2000'], ['y', '0']]) });
        pos.set('out', { x: 2000, y: 0 });
        for (let i = 0; i < 200; i++) {
            nodes.set(`inst_${i}`, { kind: 'audio.poly', sets: new Map() });
            layoutNodes.set(`inst_${i}`, { kind: 'place', sets: new Map([['x', '0'], ['y', String(i * 160)]]) });
            pos.set(`inst_${i}`, { x: 0, y: i * 160 });
            nodes.set(`g_${i}`, { kind: 'audio.gain', sets: new Map() });
            layoutNodes.set(`g_${i}`, { kind: 'place', sets: new Map([['x', '320'], ['y', String(i * 160)]]) });
            pos.set(`g_${i}`, { x: 320, y: i * 160 });
            wires.set(`g_${i}.audio`, `inst_${i}.audio`);
        }
        const model = {
            patch: { nodes, wires },
            kinds,
            layout: { nodes: layoutNodes, wires: new Map() },
            song: { nodes: new Map(), wires: new Map() },
        };
        const place = () => ({ placeOf: (id: string) => pos.get(id) });

        // Insert a lowpass between inst_0 and g_0: should place lp, push g_0, and detect gaveWay on inst_0 -> g_0.
        const inserted = planAll(
            model as unknown as Parameters<typeof planAll>[0],
            new Map(),
            new Set(nodes.keys()),
            'node lp audio.lowpass cutoff=900\nwire inst_0.audio -> lp.audio\nwire lp.audio -> g_0.audio\nset g_0.gain 0.8',
            place,
        );
        expect('refused' in inserted).toBe(false);
        if (!('refused' in inserted)) {
            expect(inserted.added).toEqual(['lp']);
            expect(inserted.gaveWay).toEqual([{ from: 'inst_0.audio', to: 'g_0.audio' }]);
            expect(inserted.lines.some((l) => l.startsWith('layout node lp place '))).toBe(true);
            expect(inserted.lines.some((l) => l.startsWith('layout set g_0.x '))).toBe(true);
        }

        // Pure set-only edit should produce zero layout lines and zero gaveWay.
        const setOnly = planAll(
            model as unknown as Parameters<typeof planAll>[0],
            new Map(),
            new Set(nodes.keys()),
            'set g_0.gain 0.7\nset g_1.gain 0.6',
            place,
        );
        expect('refused' in setOnly).toBe(false);
        if (!('refused' in setOnly)) {
            expect(setOnly.lines).toEqual(['set g_0.gain 0.7', 'set g_1.gain 0.6']);
            expect(setOnly.gaveWay).toEqual([]);
        }
    });
});
