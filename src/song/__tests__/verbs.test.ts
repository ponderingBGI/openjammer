import { describe, expect, it } from 'vitest';
import { normalizeArrangement } from '../normalize';
import { applyVerb, applyVerbs, type Verb } from '../verbs';
import { deleteRange, slipClips, splitRange, trimClip } from '../ops';
import type { Arrangement } from '../types';

const arr: Arrangement = normalizeArrangement({
    name: 'verbs', tempoBpm: 100, ppq: 960, idCounter: 3,
    sources: {
        'src:midi:m0': { id: 'src:midi:m0', kind: 'midi', name: 'Keys', lengthTick: 3840, notes: [
            { id: 'n0', tick: 0, durTick: 480, pitch: 60, vel: 90 },
            { id: 'n1', tick: 480, durTick: 480, pitch: 64, vel: 80 },
        ] },
        'src:midi:m1': { id: 'src:midi:m1', kind: 'midi', name: 'Unused', lengthTick: 960, notes: [] },
    },
    locations: [{ id: 'section', name: 'A', kind: 'section', startTick: 0 }, { id: 'loop', name: 'Loop', kind: 'loop', startTick: 0, endTick: 1920 }],
    graph: { nodes: [{ ref: 'keys', type: 'keys' }, { ref: 'bass', type: 'keys' }, { ref: 'spk', type: 'speaker' }], connections: [{ from: 'keys', to: 'spk' }, { from: 'bass', to: 'spk' }] },
    tracks: [
        { id: 'keys-track', ref: 'keys', name: 'Keys', clips: [{ id: 'clip', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 1920 }], automation: [{ id: 'lane', ref: 'keys', param: 1, points: [{ tick: 0, value: 200 }, { tick: 1920, value: 800 }] }] },
        { id: 'bass-track', ref: 'bass', name: 'Bass', clips: [] },
    ],
});

const cases: Verb[] = [
    { kind: 'compound', verbs: [{ kind: 'setTempo', tempoBpm: 110 }, { kind: 'setTrackMute', trackId: 'keys-track', mute: true }] },
    { kind: 'addSource', source: { id: 'src:audio:abcdef', kind: 'audio', name: 'take', assetId: 'abcdef', frames: 10, sampleRate: 48000, channels: 1 } },
    { kind: 'removeSource', sourceId: 'src:midi:m1' },
    { kind: 'addTrack', index: 1, track: { id: 'new-track', ref: 'bass', clips: [] } },
    { kind: 'removeTrack', trackId: 'bass-track' },
    { kind: 'moveTrack', trackId: 'keys-track', index: 1 },
    { kind: 'setTrackMute', trackId: 'keys-track', mute: true },
    { kind: 'setTrackName', trackId: 'keys-track', name: 'Renamed' },
    { kind: 'setTrackColor', trackId: 'keys-track', color: 'authored-track-color' },
    { kind: 'addClip', trackId: 'bass-track', clip: { id: 'new-clip', sourceId: 'src:midi:m0', startTick: 2400, lengthTick: 480 } },
    { kind: 'removeClip', clipId: 'clip' },
    { kind: 'moveClip', clipId: 'clip', startTick: 2400, trackId: 'bass-track' },
    { kind: 'setClipWindow', clipId: 'clip', startTick: 120, sourceStart: 120, lengthTick: 1200 },
    { kind: 'trimClipStart', clipId: 'clip', startTick: 240 },
    { kind: 'trimClipEnd', clipId: 'clip', endTick: 1200 },
    { kind: 'slipClip', clipId: 'clip', sourceStart: 240 },
    { kind: 'splitClip', clipId: 'clip', atTick: 960, left: { id: 'left', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 960 }, right: { id: 'right', sourceId: 'src:midi:m0', startTick: 960, lengthTick: 960 } },
    { kind: 'setClipGain', clipId: 'clip', gain: 0.5 },
    { kind: 'setClipEnvelope', clipId: 'clip', envelope: [{ tick: 0, gain: 0.5 }, { tick: 960, gain: 1 }] },
    { kind: 'setClipFade', clipId: 'clip', edge: 'in', fade: { lengthTick: 120, shape: 'constantPower' } },
    { kind: 'setClipFades', clipId: 'clip', fadeIn: { lengthTick: 120 }, fadeOut: { lengthTick: 240 } },
    { kind: 'setClipMute', clipId: 'clip', mute: true },
    { kind: 'setClipLayerIndex', clipId: 'clip', layerIndex: 2 },
    { kind: 'setClipSource', clipId: 'clip', sourceId: 'src:midi:m1', lengthTick: 480 },
    { kind: 'duplicateClip', clipId: 'clip', startTick: 2400, fork: false, clip: { id: 'copy', sourceId: 'src:midi:m0', startTick: 2400, lengthTick: 1920 } },
    { kind: 'addNote', sourceId: 'src:midi:m0', index: 2, note: { id: 'new-note', tick: 960, durTick: 240, pitch: 67 } },
    { kind: 'removeNote', noteId: 'n0' },
    { kind: 'editNote', noteId: 'n0', patch: { pitch: 72, vel: 100 } },
    { kind: 'addLocation', index: 1, location: { id: 'mark', name: 'Hit', kind: 'mark', startTick: 960 } },
    { kind: 'removeLocation', locationId: 'section' },
    { kind: 'moveLocation', locationId: 'section', startTick: 480 },
    { kind: 'setLocationName', locationId: 'section', name: 'Verse' },
    { kind: 'setLocationLocked', locationId: 'section', locked: true },
    { kind: 'setLoopRange', location: { id: 'loop', name: 'Loop 2', kind: 'loop', startTick: 240, endTick: 1440 } },
    { kind: 'setPunchRange', location: { id: 'punch', name: 'Punch', kind: 'punch', startTick: 240, endTick: 480 } },
    { kind: 'rippleTracks', atTick: 0, deltaTick: 240, trackIds: ['keys-track'], includeLocations: false },
    { kind: 'insertTime', atTick: 960, durationTick: 240, trackIds: ['keys-track'], moveLocations: false },
    { kind: 'insertTime', atTick: 0, durationTick: 240, trackIds: ['keys-track', 'bass-track'], moveLocations: true },
    { kind: 'removeTime', atTick: 480, durationTick: 240, trackIds: ['keys-track'], moveLocations: false },
    { kind: 'removeTime', atTick: 0, durationTick: 2400, trackIds: ['keys-track', 'bass-track'], moveLocations: true },
    { kind: 'stretchClip', clipId: 'clip', timeRatio: 2, pitchRatio: 1, anchor: 'start', newSource: { id: 'src:audio:cafe', kind: 'audio', name: 'render', assetId: 'cafe', frames: 100, sampleRate: 48000, channels: 1, derivedFrom: { of: 'src:midi:m0', timeRatio: 2, pitchRatio: 1 } }, newClip: { id: 'stretched', sourceId: 'src:audio:cafe', startTick: 0, lengthTick: 3840 } },
    { kind: 'bounceClips', trackId: 'keys-track', fromTick: 0, toTick: 1920, newSource: { id: 'src:audio:beef', kind: 'audio', name: 'bounce', assetId: 'beef', frames: 100, sampleRate: 48000, channels: 1 }, newClip: { id: 'bounce', sourceId: 'src:audio:beef', startTick: 0, lengthTick: 1920 } },
    { kind: 'setTempo', tempoBpm: 140 },
    { kind: 'addAutomationLane', trackId: 'bass-track', index: 0, lane: { id: 'new-lane', ref: 'bass', param: 0, points: [] } },
    { kind: 'removeAutomationLane', laneId: 'lane' },
    { kind: 'setAutomationPoint', laneId: 'lane', point: { tick: 960, value: 500 } },
    { kind: 'removeAutomationPoint', laneId: 'lane', tick: 1920 },
];

describe('v2 verbs', () => {
    it.each(cases.map((verb) => [verb.kind, verb] as const))('%s has an exact structural inverse', (_kind, verb) => {
        const { next, inverse } = applyVerb(arr, verb);
        expect(next).not.toEqual(arr);
        expect(applyVerb(next, inverse).next).toEqual(arr);
    });

    it('is fail-closed for missing ids, referenced source removal, and duplicate loop', () => {
        expect(() => applyVerb(arr, { kind: 'removeClip', clipId: 'ghost' })).toThrow(/no clip/);
        expect(() => applyVerb(arr, { kind: 'removeSource', sourceId: 'src:midi:m0' })).toThrow(/still referenced/);
        expect(() => applyVerb(arr, { kind: 'addLocation', index: 0, location: { id: 'loop2', name: 'x', kind: 'loop', startTick: 0, endTick: 10 } })).toThrow(/only one loop/);
    });

    it('ripple fails closed when a contraction would overlap a stationary clip', () => {
        const fixture = applyVerb(arr, { kind: 'addClip', trackId: 'keys-track', clip: { id: 'later', sourceId: 'src:midi:m0', startTick: 2400, lengthTick: 480 } }).next;
        expect(() => applyVerb(fixture, { kind: 'rippleTracks', atTick: 2000, deltaTick: -600, trackIds: ['keys-track'], includeLocations: false })).toThrow(/overlap/);
    });

    it('splitClip and removeTime restore through compound inverses', () => {
        for (const verb of [cases.find((item) => item.kind === 'splitClip')!, cases.find((item) => item.kind === 'removeTime')!]) {
            const result = applyVerb(arr, verb);
            expect(result.inverse.kind).toBe('compound');
            expect(applyVerb(result.next, result.inverse).next).toEqual(arr);
        }
    });

    it('applyVerbs reverses a batch in reverse order', () => {
        const result = applyVerbs(arr, [{ kind: 'setTempo', tempoBpm: 90 }, { kind: 'setTrackMute', trackId: 'keys-track', mute: true }]);
        expect(applyVerbs(result.next, result.inverse).next).toEqual(arr);
    });
});

describe('the window of an audio clip in its sound', () => {
    // 120 BPM: 960 ticks are half a second, 24000 frames of a 48 kHz sound.
    const sound: Arrangement = normalizeArrangement({
        name: 'sound', tempoBpm: 120, ppq: 960,
        sources: {
            'src:audio:ab': { id: 'src:audio:ab', kind: 'audio', name: 'take', assetId: 'ab', frames: 192000, sampleRate: 48000, channels: 1 },
            'src:midi:m0': { id: 'src:midi:m0', kind: 'midi', name: 'Keys', lengthTick: 7680, notes: [] },
        },
        graph: { nodes: [{ ref: 'keys', type: 'keys' }], connections: [] },
        tracks: [
            { id: 'a', ref: 'keys', clips: [{ id: 'take', sourceId: 'src:audio:ab', startTick: 0, lengthTick: 3840, sourceStart: 1000 }] },
            { id: 'm', ref: 'keys', clips: [{ id: 'riff', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 3840 }] },
        ],
    });
    const clip = (arr: Arrangement, id: string) => arr.tracks.flatMap((track) => track.clips).find((item) => item.id === id)!;
    const edited = (verbs: Verb[]) => applyVerbs(sound, verbs).next;

    it('moves by the sound\'s frames when a split, a trim or a cut moves its start', () => {
        const split = edited([{ kind: 'splitClip', clipId: 'take', atTick: 960, left: { id: 'l', sourceId: 'src:audio:ab', startTick: 0, lengthTick: 960 }, right: { id: 'r', sourceId: 'src:audio:ab', startTick: 960, lengthTick: 2880 } }]);
        expect(clip(split, 'r').sourceStart).toBe(25000);
        expect(clip(edited([{ kind: 'trimClipStart', clipId: 'take', startTick: 960 }]), 'take').sourceStart).toBe(25000);
        const cut = edited([{ kind: 'removeTime', atTick: 960, durationTick: 960, trackIds: ['a'], moveLocations: false }]);
        expect(cut.tracks[0]!.clips.map((item) => item.sourceStart)).toEqual([1000, 49000]);
        const inserted = edited([{ kind: 'insertTime', atTick: 960, durationTick: 960, trackIds: ['a'], moveLocations: false }]);
        expect(inserted.tracks[0]!.clips.map((item) => item.sourceStart)).toEqual([1000, 25000]);
    });

    it('moves by ticks for a MIDI clip', () => {
        const split = edited([{ kind: 'splitClip', clipId: 'riff', atTick: 960, left: { id: 'l', sourceId: 'src:midi:m0', startTick: 0, lengthTick: 960 }, right: { id: 'r', sourceId: 'src:midi:m0', startTick: 960, lengthTick: 2880 } }]);
        expect(clip(split, 'r').sourceStart).toBe(960);
    });

    it('moves by the sound\'s frames when the arrangement tools slip, trim or cut it', () => {
        let n = 0;
        const mint = (prefix: string) => `${prefix}-${++n}`;
        const window = (verbs: Verb[]) => verbs.map((verb) => (verb.kind === 'setClipWindow' ? verb.sourceStart : verb.kind === 'addClip' ? verb.clip.sourceStart : undefined)).filter((value) => value !== undefined);
        expect(window(slipClips(sound, ['take'], 960).verbs)).toEqual([25000]);
        expect(window(trimClip(sound, ['take'], 'start', 960).verbs)).toEqual([25000]);
        expect(window(deleteRange(sound, 960, 1920, ['a'], mint).verbs)).toEqual([1000, 49000]);
        expect(window(splitRange(sound, 960, 1920, ['a'], mint).verbs)).toEqual([1000, 25000, 49000]);
    });
});

describe('batched applyVerbs invariants', () => {
    const base: Arrangement = {
        name: 'batch',
        tempoBpm: 120,
        ppq: 960,
        graph: { nodes: [], connections: [] },
        sources: {
            s0: {
                id: 's0',
                kind: 'midi',
                name: 'notes',
                lengthTick: 3840,
                notes: [
                    { id: 'n0', tick: 0, durTick: 480, pitch: 60, vel: 90 },
                    { id: 'n1', tick: 480, durTick: 480, pitch: 64, vel: 95 },
                    { id: 'n2', tick: 960, durTick: 480, pitch: 67, vel: 100 },
                ],
            },
        },
        tracks: [
            { id: 't0', ref: 't0', clips: [{ id: 'c0', sourceId: 's0', startTick: 0, lengthTick: 1920 }] },
            { id: 't1', ref: 't1', clips: [] },
        ],
    };

    it('stays fail-closed and leaves input completely untouched when a later verb in a batch throws', () => {
        const snapshot = JSON.stringify(base);
        expect(() => applyVerbs(base, [
            { kind: 'setTrackGain', trackId: 't0', gainDb: -6 },
            { kind: 'editNote', noteId: 'n1', patch: { vel: 120 } },
            { kind: 'addNote', sourceId: 's0', index: 3, note: { id: 'n3', tick: 1440, durTick: 240, pitch: 72, vel: 80 } },
            { kind: 'moveClip', clipId: 'c0', startTick: 960, trackId: 't1' },
            { kind: 'editNote', noteId: 'missing-note', patch: { vel: 50 } },
        ])).toThrow('no note "missing-note"');
        expect(JSON.stringify(base)).toBe(snapshot);
    });

    it('round-trips mixed note/clip/source/group batches without corrupting inverse snapshots or group caches', () => {
        const verbs: Verb[] = [
            { kind: 'editNote', noteId: 'n0', patch: { pitch: 62, vel: 110 } },
            { kind: 'addNote', sourceId: 's0', index: 3, note: { id: 'n3', tick: 1440, durTick: 240, pitch: 72, vel: 80 } },
            { kind: 'addNote', sourceId: 's0', index: 1, note: { id: 'n_mid', tick: 240, durTick: 120, pitch: 61, vel: 70 } },
            { kind: 'removeNote', noteId: 'n3' },
            { kind: 'removeNote', noteId: 'n1' },
            { kind: 'moveClip', clipId: 'c0', startTick: 960, trackId: 't1' },
            { kind: 'setClipMute', clipId: 'c0', mute: true },
            { kind: 'setTrackInto', trackId: 't0', into: 't1' },
        ];
        const { next, inverse } = applyVerbs(base, verbs);
        expect(next).not.toBe(base);
        expect(next.tracks[0]!.into).toBe('t1');
        // Cycle check inside a batch must see the freshly updated `into` link.
        expect(() => applyVerbs(base, [
            { kind: 'setTrackInto', trackId: 't0', into: 't1' },
            { kind: 'setTrackInto', trackId: 't1', into: 't0' },
        ])).toThrow('cannot go into itself');
        const undone = applyVerbs(next, inverse).next;
        expect(undone).toEqual(base);
    });
});

