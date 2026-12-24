/**
 * Automation on the core, without an engine: a lane of the arrangement as the
 * song's `automation` node and back, the parameters a track's lane can move
 * on the patch, and why a lane is not heard.
 */

import { afterEach, describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import { docFromLines, type Kind, type KindPort } from '../protocol';
import { coreTrackParams, laneRef, laneRefsToFollow, laneSets, laneTarget, laneTrouble, readPoints, writePoints } from '../coreAutomation';
import { arrangementFromSong, hiddenNodes, keepHidden, songFromArrangement } from '../coreSong';
import { normalizeArrangement } from '../../song/normalize';
import { addressableTrackParams, descriptorForLane, setTrackParamSource } from '../../song/automation';
import type { Arrangement, AutomationLane } from '../../song/types';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

const PATCH = docFromLines([
    'node clock ctl.transport bpm=120 autoplay=0',
    'node lead timeline.track',
    'node lead-voice audio.poly',
    'node lead-lp audio.lowpass cutoff=800',
    'node lead-out audio.out',
    'node lfo audio.saw',
    'node other audio.lowpass',
    'wire clock.beat -> lead.clock',
    'wire lead.notes -> lead-voice.notes',
    'wire lead-voice.audio -> lead-lp.audio',
    'wire lead-lp.audio -> lead-out.audio',
    'wire lfo.audio -> lead-out.volume',
]);

const SONG: Arrangement = normalizeArrangement({
    name: 'Sweep',
    tempoBpm: 120,
    ppq: 960,
    timeSignature: [4, 4],
    graph: { nodes: [], connections: [] },
    tracks: [{
        id: 'lead',
        name: 'Lead',
        ref: 'lead',
        clips: [],
        automation: [
            { id: 'cut', ref: 'lead-lp.cutoff', param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 960, value: 8000 }, { tick: 0, value: 100 }] },
            { id: 'vol', ref: 'lead:output:gain', param: 0, state: 'Off', interp: 'Discrete', points: [{ tick: 0, value: -12 }] },
            { id: 'pan', ref: 'lead:output:pan', param: 0, state: 'Write', points: [{ tick: 480, value: -0.5 }] },
        ],
    }],
});

const lanesOf = (arr: Arrangement) => arr.tracks[0]!.automation ?? [];

describe('a lane as the song holds it', () => {
    it('names its target as the song does: the track\'s gain or pan, or a node\'s input', () => {
        expect(laneTarget({ ref: 'lead:output:gain', param: 0 })).toBe('gain');
        expect(laneTarget({ ref: 'lead:output:pan', param: 0 })).toBe('pan');
        expect(laneTarget({ ref: 'lead-lp.cutoff', param: 0 })).toBe('lead-lp.cutoff');
        expect(laneTarget({ ref: 'synth:node', param: 3 })).toBeNull();
        expect(laneTarget({ ref: 'no port', param: 0 })).toBeNull();
        expect(laneRef('gain', { id: 'lead', ref: 'lead' })).toBe('lead:output:gain');
        expect(laneRef('lead-lp.cutoff', { id: 'lead', ref: 'lead' })).toBe('lead-lp.cutoff');
    });

    it('writes its points in the order of their ticks, whole ticks, and reads them back', () => {
        const text = writePoints([{ tick: 960.4, value: 0.25 }, { tick: 0, value: -12 }, { tick: 480, value: Number.NaN }]);
        expect(text).toBe('0:-12 960:0.25');
        expect(readPoints(text)).toEqual([{ tick: 0, value: -12 }, { tick: 960, value: 0.25 }]);
    });

    it('reads every number the engine takes, and no lane at all from points the engine would refuse', () => {
        // The forms of a Rust float: an exponent, a sign, a point at either end.
        expect(readPoints('0:1e+3 960:2E3')).toEqual([{ tick: 0, value: 1000 }, { tick: 960, value: 2000 }]);
        expect(readPoints('+960:-.5 0.0:5. 9.6e2:1e-3')).toEqual([{ tick: 0, value: 5 }, { tick: 960, value: -0.5 }, { tick: 960, value: 0.001 }]);
        expect(readPoints('  0:1\t960:2\n')).toEqual([{ tick: 0, value: 1 }, { tick: 960, value: 2 }]);
        expect(readPoints('')).toEqual([]);
        // What the engine refuses: then the page has no lane to show, not a shorter one.
        for (const bad of ['960:1 x', '0:abc', '0.5:1', '-960:1', '16777217:1', '0:1e39', '0:inf', '0:NaN', '0:1_000', '0:0x10', ':1', '0:']) {
            expect(readPoints(bad), bad).toBeNull();
        }
        expect(readPoints('16777216:1')).toEqual([{ tick: 16_777_216, value: 1 }]);
        // A tick of -0 is the tick 0, in the order written: the last one on it holds.
        const zero = readPoints('0:1 -0:2')!;
        expect(zero).toEqual([{ tick: 0, value: 1 }, { tick: 0, value: 2 }]);
        expect(zero.every((p) => Object.is(p.tick, 0))).toBe(true);
    });

    it('plays the states the old app kept for writing as it kept them: Write as Off, Touch and Latch as Play', () => {
        const sets = (lane: Partial<AutomationLane>) => Object.fromEntries(laneSets({ id: 'l', ref: 'lead:output:gain', param: 0, points: [], ...lane }, 'lead')!);
        expect(sets({ state: 'Off' }).state).toBe('"Off"');
        expect(sets({ state: 'Write' }).state).toBe('"Off"');
        expect(sets({ state: 'Touch' }).state).toBeNull();
        expect(sets({ state: 'Latch' }).state).toBeNull();
        expect(sets({ state: 'Play', interp: 'Linear' })).toEqual({ track: '"lead"', target: '"gain"', state: null, interp: '"Linear"', points: '""' });
        expect(sets({ interp: 'Bezier' as never }).interp).toBeNull();
        expect(laneSets({ id: 'l', ref: 'synth:node', param: 2, points: [] }, 'lead')).toBeNull();
    });
});

describe('the lanes of a song read back', () => {
    it('come back as they were drawn, each one an automation node of its track', () => {
        const song = songFromArrangement(SONG);
        const nodes = [...song.nodes.entries()].filter(([, n]) => n.kind === 'automation');
        expect(nodes.map(([id, n]) => [id, Object.fromEntries(n.sets)])).toEqual([
            ['cut', { track: '"lead"', target: '"lead-lp.cutoff"', interp: '"Linear"', points: '"0:100 960:8000"' }],
            ['vol', { track: '"lead"', target: '"gain"', state: '"Off"', points: '"0:-12"' }],
            ['pan', { track: '"lead"', target: '"pan"', state: '"Off"', points: '"480:-0.5"' }],
        ]);
        const back = arrangementFromSong(song, { patch: PATCH });
        expect(lanesOf(back)).toEqual([
            { id: 'cut', ref: 'lead-lp.cutoff', param: 0, interp: 'Linear', points: [{ tick: 0, value: 100 }, { tick: 960, value: 8000 }] },
            // The track's ref is its instrument, and a lane of its gain or pan is addressed by it.
            { id: 'pan', ref: 'lead-voice:output:pan', param: 0, state: 'Off', points: [{ tick: 480, value: -0.5 }] },
            { id: 'vol', ref: 'lead-voice:output:gain', param: 0, state: 'Off', points: [{ tick: 0, value: -12 }] },
        ]);
        expect(back.tracks[0]!.ref).toBe('lead-voice');
        expect(songFromArrangement(back).nodes.get('cut')).toEqual(song.nodes.get('cut'));
    });

    it('keeps a lane of a track that is gone, or with no target, as the page found it', () => {
        const song = songFromArrangement(SONG);
        song.nodes.set('lost', { kind: 'automation', sets: new Map([['track', '"nobody"'], ['target', '"gain"'], ['points', '"0:0"']]) });
        song.nodes.set('aimless', { kind: 'automation', sets: new Map([['track', '"lead"'], ['points', '"0:0"']]) });
        expect([...hiddenNodes(song).keys()].sort()).toEqual(['aimless', 'lost']);
        expect(lanesOf(arrangementFromSong(song, { patch: PATCH })).map((l) => l.id)).toEqual(['cut', 'pan', 'vol']);
        const edited = keepHidden(songFromArrangement(SONG), song);
        expect(edited.nodes.get('lost')).toEqual(song.nodes.get('lost'));
        expect(edited.nodes.get('aimless')).toEqual(song.nodes.get('aimless'));
    });

    it('keeps a lane whose points it cannot read as the song has it, through an edit of another track', () => {
        const song = songFromArrangement(SONG);
        const odd = { kind: 'automation', sets: new Map([['track', '"lead"'], ['target', '"lead-lp.cutoff"'], ['points', '"0:100 960:oops"']]) };
        song.nodes.set('odd', odd);
        // Engine-written exponents are read whole.
        song.nodes.get('cut')!.sets.set('points', '"0:1e+2 960:8e+3"');
        expect(hiddenNodes(song).has('odd')).toBe(true);
        const shown = arrangementFromSong(song, { patch: PATCH });
        expect(lanesOf(shown).map((l) => l.id)).toEqual(['cut', 'pan', 'vol']);
        expect(lanesOf(shown)[0]!.points).toEqual([{ tick: 0, value: 100 }, { tick: 960, value: 8000 }]);
        // An edit elsewhere (a track's name) writes the song again: the odd lane is as it was.
        const edited = keepHidden(songFromArrangement({ ...shown, tracks: shown.tracks.map((t) => ({ ...t, name: 'Renamed' })) }), song);
        expect(edited.nodes.get('odd')).toEqual(odd);
        expect(edited.nodes.get('cut')!.sets.get('points')).toBe('"0:100 960:8000"');
    });

    it('moves the address of a lane of the track\'s gain with the track\'s ref', () => {
        const arr = { ...SONG, tracks: [{ ...SONG.tracks[0]!, ref: 'lead-voice' }] };
        expect([...laneRefsToFollow(arr)]).toEqual([['vol', 'lead-voice:output:gain'], ['pan', 'lead-voice:output:pan']]);
        expect(laneRefsToFollow(SONG).size).toBe(0);
    });
});

describe('what a lane can move on the core', () => {
    afterEach(() => setTrackParamSource(null));

    it('is the track\'s gain and pan, then each unwired number input its sound reaches, in the order of the wires', () => {
        const params = coreTrackParams(PATCH, KINDS, { ...SONG.tracks[0]!, automation: [] });
        expect(params.slice(0, 2).map((p) => p.ref)).toEqual(['lead:output:gain', 'lead:output:pan']);
        const inputs = params.slice(2).map((p) => p.ref);
        expect(inputs).toContain('lead-voice.level');
        expect(inputs).toContain('lead-lp.cutoff');
        expect(inputs).toContain('lead-out.mute');
        // Wired: the wire wins, so it is not offered. Not reached: another track's.
        expect(inputs).not.toContain('lead-out.volume');
        expect(inputs).not.toContain('other.cutoff');
        expect(inputs.indexOf('lead-voice.level')).toBeLessThan(inputs.indexOf('lead-lp.cutoff'));
        const cutoff = params.find((p) => p.ref === 'lead-lp.cutoff')!;
        expect(cutoff).toMatchObject({ id: 0, min: 20, max: 20000, default: 1000, label: { group: 'lead-lp (audio.lowpass)' } });
        expect(cutoff.status).toBeUndefined();
    });

    it('leaves out a strip\'s inputs on a shared bus, which the track\'s mix drives: a lane of its gain or pan moves them', () => {
        const bus = docFromLines([
            'node lead timeline.track',
            'node lead-voice audio.poly',
            'node lead-pan audio.pan',
            'node lead-gain audio.gain',
            'node bus audio.mix',
            'node out audio.out',
            'wire lead.notes -> lead-voice.notes',
            'wire lead-voice.audio -> lead-pan.audio',
            'wire lead-pan.audio -> lead-gain.audio',
            'wire lead.pan -> lead-pan.pan',
            'wire lead.level -> lead-gain.gain',
            'wire lead-gain.audio -> bus.a',
            'wire bus.audio -> out.audio',
        ]);
        const refs = coreTrackParams(bus, KINDS, { ...SONG.tracks[0]!, automation: [] }).map((p) => p.ref);
        expect(refs.slice(0, 2)).toEqual(['lead:output:gain', 'lead:output:pan']);
        expect(refs).not.toContain('lead-gain.gain');
        expect(refs).not.toContain('lead-pan.pan');
        expect(refs).toContain('lead-voice.level');
        expect(laneTrouble(bus, KINDS, 'lead-gain.gain')).toBe('Wired: the wire wins, so this lane is not heard');
    });

    it('offers an input a device\'s knob turns: a hand has it while it moves, the lane the rest of the time', () => {
        const patch = docFromLines([
            'node lead timeline.track', 'node lp audio.lowpass', 'node out audio.out', 'node box midi.in map="k1=74:20..20000x"',
            'wire lead.audio -> lp.audio', 'wire lp.audio -> out.audio', 'wire box.k1 -> lp.cutoff', 'wire box.wheel -> out.volume',
        ]);
        const refs = coreTrackParams(patch, KINDS, { ...SONG.tracks[0]!, automation: [] }).map((p) => p.ref);
        expect(refs).toContain('lp.cutoff');
        expect(laneTrouble(patch, KINDS, 'lp.cutoff')).toBeNull();
        // The wheel has no place of its own to rest: it wins as any other wire.
        expect(refs).not.toContain('out.volume');
        expect(laneTrouble(patch, KINDS, 'out.volume')).toMatch(/^Wired/);
    });

    it('offers what turns its dials by a cable: a slow wave\'s rate, a fader between two moods, and what turns those', () => {
        const patch = docFromLines([
            'node clock ctl.transport', 'node lead timeline.track', 'node lp audio.lowpass', 'node out audio.out', 'node far audio.lowpass',
            'node morph ctl.morph', 'node wave ctl.lfo', 'node slower ctl.lfo', 'node span ctl.scale', 'node round ctl.cycle', 'node other ctl.lfo',
            'wire lead.audio -> lp.audio', 'wire lp.audio -> out.audio', 'wire morph.v1 -> lp.cutoff', 'wire wave.value -> span.value', 'wire span.value -> out.volume',
            'wire slower.value -> wave.rate', 'wire round.value -> span.high', 'wire clock.bpm -> round.beats', 'wire other.value -> far.cutoff',
        ]);
        const refs = coreTrackParams(patch, KINDS, { ...SONG.tracks[0]!, automation: [] }).map((p) => p.ref);
        // The two ends of each dial it turns are the fader's own.
        expect(refs.filter((ref) => ref.startsWith('morph.'))).toEqual(['morph.at', 'morph.glide']);
        // The rate of the wave has a cable; that of the one behind it has none.
        expect(refs).toContain('slower.rate');
        expect(refs).not.toContain('wave.rate');
        expect(refs).toContain('round.shape');
        // No end is said for the two it goes between, the transport has the song's tempo, and the last one turns nothing that is heard here.
        expect(refs.filter((ref) => /^(span|clock|other)\./.test(ref))).toEqual([]);
        expect(refs).not.toContain('round.low');
        expect(laneTrouble(patch, KINDS, 'morph.at')).toBeNull();
    });

    it('offers the dial something swings and the rate of the wave behind it, not the unseen node between them', () => {
        const patch = docFromLines([
            'node lead timeline.track', 'node lp audio.lowpass', 'node out audio.out', 'node wave ctl.lfo', 'node swing ctl.sway rest=0.5 depth=0.3',
            'wire lead.audio -> lp.audio', 'wire lp.audio -> out.audio', 'wire wave.value -> swing.by', 'wire swing.move -> lp.cutoff',
        ]);
        const refs = coreTrackParams(patch, KINDS, { ...SONG.tracks[0]!, automation: [] }).map((p) => p.ref);
        expect(refs).toEqual(expect.arrayContaining(['lp.cutoff', 'wave.rate']));
        expect(refs.filter((ref) => ref.startsWith('swing.'))).toEqual([]);
    });

    it('offers what light holds on every track, for it sounds on none', () => {
        const patch = docFromLines(['node lead timeline.track', 'node out audio.out', 'node show light.show', 'node lamps light.out', 'wire lead.audio -> out.audio', 'wire show.picture -> lamps.picture']);
        const params = coreTrackParams(patch, KINDS, { ...SONG.tracks[0]!, automation: [] });
        expect(params.map((p) => p.ref)).toEqual(expect.arrayContaining(['show.look', 'show.hue', 'show.singer', 'lamps.level']));
        // Those that follow the clock are no dials.
        expect(params.map((p) => p.ref)).not.toContain('show.position');
        expect(params.find((p) => p.ref === 'show.look')?.choices).toContain('chase');
    });

    it('leaves a dial that swings to the fader it is held by, and shares it with a knob of a device', () => {
        const held = (by: string, from: string) => docFromLines([
            'node lead timeline.track', 'node lp audio.lowpass', 'node out audio.out', 'node wave ctl.lfo', 'node swing ctl.sway rest=0.5 depth=0.3', `node ${by}`,
            'wire lead.audio -> lp.audio', 'wire lp.audio -> out.audio', 'wire wave.value -> swing.by', `wire ${from} -> swing.at`, 'wire swing.move -> lp.cutoff',
        ]);
        const refs = (patch: ReturnType<typeof held>) => coreTrackParams(patch, KINDS, { ...SONG.tracks[0]!, automation: [] }).map((p) => p.ref);
        const fader = held('morph ctl.morph', 'morph.v1');
        expect(refs(fader)).not.toContain('lp.cutoff');
        expect(refs(fader)).toContain('morph.at');
        expect(laneTrouble(fader, KINDS, 'lp.cutoff')).toMatch(/^Wired/);
        const knob = held('box midi.in', 'box.k1');
        expect(refs(knob)).toContain('lp.cutoff');
        expect(laneTrouble(knob, KINDS, 'lp.cutoff')).toBeNull();
    });

    it('offers the dials of a recorded instrument\'s card, not what its keyboard brings along', () => {
        const patch = docFromLines([
            'node lead timeline.track',
            'node piano instrument.piano',
            'node out audio.out',
            'wire lead.notes -> piano.notes',
            'wire piano.audio -> out.audio',
        ]);
        const params = coreTrackParams(patch, KINDS, { ...SONG.tracks[0]!, automation: [] });
        const dials = params.map((p) => p.ref).filter((ref) => ref.startsWith('piano.'));
        expect(dials).toEqual(['piano.touch', 'piano.tone', 'piano.attack', 'piano.release', 'piano.room', 'piano.level']);
        expect(params.find((p) => p.ref === 'piano.level')).toMatchObject({ id: 0, min: 0, max: 4, default: 1 });
        expect(laneTrouble(patch, KINDS, 'piano.level')).toBeNull();
    });

    it('offers the dials of a group\'s card, and hears a lane of any number of it that has no wire', () => {
        const number = (name: string, inside: string[]): KindPort => ({ name, flow: 'value', type: 'number', min: 0, max: 20000, default: 1000, inside });
        const kinds = new Map(KINDS);
        kinds.set('group.1', { id: 'group.1', dir: null, patch: true, in: [number('cut', ['lp.cutoff']), number('bend', ['voice.bend']), number('level', ['voice.level'])], out: [{ name: 'audio', flow: 'stream', type: 'audio', inside: ['lp.audio'] }] });
        // A group in a group, its dial the one inside.
        kinds.set('group.2', { id: 'group.2', dir: null, patch: true, in: [{ name: 'notes', flow: 'event', type: 'note', inside: ['in.notes'] }, number('dark', ['in.cut']), number('loud', ['in.level'])], out: [{ name: 'audio', flow: 'stream', type: 'audio', inside: ['in.audio'] }] });
        const layout = docFromLines([]);
        const insides = new Map([
            ['group.1', { patch: docFromLines(['node voice audio.poly', 'node lp audio.lowpass', 'wire voice.audio -> lp.audio']), layout }],
            ['group.2', { patch: docFromLines(['node in group.1']), layout }],
        ]);
        const lines = [
            'node lead timeline.track',
            'node g group.2',
            'node lead-out audio.out',
            'wire lead.notes -> g.notes',
            'wire g.audio -> lead-out.audio',
        ];
        const patch = docFromLines(lines);
        const track = { ...SONG.tracks[0]!, automation: [] };
        const offered = (doc: typeof patch) => coreTrackParams(doc, kinds, track, undefined, insides).map((p) => p.ref).filter((ref) => ref.startsWith('g.'));
        expect(offered(patch)).toEqual(['g.dark', 'g.loud']);
        expect(laneTrouble(patch, kinds, 'g.dark')).toBeNull();
        // One whose card would not show a dial still plays; one that is wired does not, and is not offered.
        const wired = docFromLines([...lines, 'node lfo audio.saw', 'wire lfo.audio -> g.dark']);
        expect(offered(wired)).toEqual(['g.loud']);
        expect(laneTrouble(wired, kinds, 'g.dark')).toBe('Wired: the wire wins, so this lane is not heard');
        expect(laneTrouble(patch, kinds, 'g.notes')).toBe('Unusable: this lane moves only a number value input');
        // Its inside not read yet: its numbers, until it is.
        expect(coreTrackParams(patch, kinds, track).map((p) => p.ref)).toContain('g.loud');
    });

    it('lists a lane\'s target the track\'s sound does not reach, with why it is not heard', () => {
        const track = { ...SONG.tracks[0]!, automation: [
            { id: 'a', ref: 'other.cutoff', param: 0, points: [] },
            { id: 'b', ref: 'lead-out.volume', param: 0, points: [] },
            { id: 'c', ref: 'gone.cutoff', param: 0, points: [] },
        ] };
        const params = coreTrackParams(PATCH, KINDS, track);
        expect(params.find((p) => p.ref === 'other.cutoff')?.status).toBeUndefined();
        expect(params.find((p) => p.ref === 'lead-out.volume')?.status).toBe('Wired: the wire wins, so this lane is not heard');
        expect(params.find((p) => p.ref === 'gone.cutoff')?.status).toBe('Gone: its node is not in the patch');
        expect(laneTrouble(PATCH, KINDS, 'lead-lp.audio')).toBe('Unusable: this lane moves only a number value input');
        expect(laneTrouble(PATCH, KINDS, 'gain')).toBeNull();
        // The pill says the word before the colon: one word each.
        for (const target of ['lead-out.volume', 'gone.cutoff', 'lead-lp.audio', 'no port']) {
            const trouble = laneTrouble(PATCH, KINDS, target)!;
            expect(trouble.split(':')[0], target).toMatch(/^\w+$/);
        }
    });

    it('is what the lanes, the verbs and the agent read while the core supplies it', () => {
        const arr = SONG;
        const before = addressableTrackParams(arr, arr.tracks[0]!);
        expect(before.some((p) => p.ref === 'lead-lp.cutoff')).toBe(false);
        setTrackParamSource((_arr, track) => coreTrackParams(PATCH, KINDS, track));
        expect(addressableTrackParams(arr, arr.tracks[0]!).some((p) => p.ref === 'lead-lp.cutoff')).toBe(true);
        expect(descriptorForLane(arr, lanesOf(arr)[0]!)).toMatchObject({ ref: 'lead-lp.cutoff', min: 20, max: 20000 });
        expect(descriptorForLane(arr, lanesOf(arr)[1]!)).toMatchObject({ ref: 'lead:output:gain', unit: 'dB' });
        setTrackParamSource(null);
        expect(addressableTrackParams(arr, arr.tracks[0]!)).toEqual(before);
    });
});
