/** A track doubled, in the patch alone: a channel of its own, as on a mixing desk. */

import { describe, expect, it } from 'vitest';
import { instrumentLines, soundCardLines, takenOutLines } from '../coreSong';
import { effectsAlone } from '../effectsLike';
import { patchAfter } from '../joins';
import { docFromLines, splitRef, type CoreDoc, type Kind } from '../protocol';
import { sendLines, sendsOf } from '../sends';
import shipped from './fixtures/kinds';

const kinds = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const free = (base: string, patch: CoreDoc) => {
    let id = base;
    for (let n = 2; patch.nodes.has(id); n++) id = `${base}-${n}`;
    return id;
};
/** The mix of `track` on the sound `from`, into `to`. */
const strip = (track: string, from: string, to: string) => [
    `node ${track}-pan audio.pan`, `node ${track}-gain audio.gain glide=0.01`, `wire ${from} -> ${track}-pan.audio`, `wire ${track}-pan.audio -> ${track}-gain.audio`,
    `wire ${track}.pan -> ${track}-pan.pan`, `wire ${track}.level -> ${track}-gain.gain`, `wire ${track}-gain.audio -> ${to}`,
];
const BASS = [
    'node out audio.out', 'node bass timeline.track', 'node b audio.poly', 'wire bass.notes -> b.notes',
    'node filter audio.lowpass cutoff=300', 'node wave ctl.lfo rate=2', 'wire wave.value -> filter.cutoff', 'node dirt audio.distortion', 'wire b.audio -> filter.audio', 'wire filter.audio -> dirt.audio',
    ...strip('bass', 'dirt.audio', 'out.audio'), 'node more timeline.track',
];
const doubled = (patch: CoreDoc, layout: string[] = [], named?: ReadonlySet<string>, brings?: ReadonlySet<string>) => {
    const lines = instrumentLines(patch, docFromLines(layout), [{ node: 'more', name: 'Bass 2', voice: 'audio.poly attack=0.2', beside: { track: 'bass', instrument: 'b' }, brings }], kinds, named);
    return { lines, patch: patchAfter(patch, lines.filter((line) => !line.startsWith('layout '))) };
};
/** What the sound `from` passes on its way, as kinds. */
const way = (patch: CoreDoc, from: string): string[] => {
    const next = [...patch.wires].find(([, by]) => by === from)?.[0];
    if (!next) return [];
    const [node] = splitRef(next);
    const { kind } = patch.nodes.get(node)!;
    return [kind, ...way(patch, `${node}.${kind === 'ctl.lfo' ? 'value' : 'audio'}`)];
};

describe('a doubled track', () => {
    it('of one that is heard nowhere has nothing to be like', () => {
        expect(effectsAlone({ patch: docFromLines(['node b audio.poly']), kinds }, 'b.audio')).toEqual({ effects: [], to: [] });
    });

    it('goes through effects of its own, set and turned alike, and through its own fader alone', () => {
        const { patch } = doubled(docFromLines(BASS));
        expect(way(patch, 'bass-2.audio')).toEqual(['audio.lowpass', 'audio.distortion', 'audio.pan', 'audio.gain', 'audio.mix', 'audio.out']);
        expect(way(patch, 'b.audio')).toEqual(way(patch, 'bass-2.audio'));
        const filters = [...patch.nodes].filter(([, { kind }]) => kind === 'audio.lowpass').map(([id]) => id);
        expect(filters).toEqual(['filter', 'filter-2']);
        expect(patch.nodes.get('filter-2')!.sets.get('cutoff')).toBe('300');
        expect(patch.wires.get('filter-2.cutoff')).toBe('wave.value');
        expect(patch.wires.get('more-gain.gain')).toBe('more.level');
        expect(patch.wires.get('more-pan.audio')).toBe('dirt-2.audio');
    });

    it('has the cards of its effects on the canvas, called like the ones they are of', () => {
        const { lines } = doubled(docFromLines(BASS), ['node filter place x=0 y=0 text="Wah"']);
        for (const card of ['bass-2', 'filter-2', 'dirt-2']) expect(lines.some((line) => line.startsWith(`layout node ${card} place `)), card).toBe(true);
        expect(lines.find((line) => line.startsWith('layout node filter-2'))).toContain('text="Wah"');
    });

    it('lets as much of it go to an effect that tracks share, and never all of it', () => {
        const room = patchAfter(docFromLines(BASS), ['node room timeline.track']);
        const there = patchAfter(room, instrumentLines(room, docFromLines([]), [{ node: 'room', name: 'Reverb', voice: 'audio.reverb mix=1', hears: [] }], kinds).filter((line) => !line.startsWith('layout ')));
        const sent = patchAfter(there, sendLines({ patch: there, kinds }, 'bass', 'room', 0.4, free));
        const { patch } = doubled(sent);
        expect([...sendsOf(patch).get('room')!].map(([track, sends]) => [track, sends.map(({ amount }) => amount)])).toEqual([['bass', [0.4]], ['more', [0.4]]]);
        expect([...patch.nodes.values()].filter(({ kind }) => kind === 'audio.reverb')).toHaveLength(1);
    });

    it('is heard through an effect that others go through too, not through another one', () => {
        const patch = docFromLines([...BASS.slice(0, 4), 'node keys audio.poly', 'node mix audio.mix', 'node room audio.reverb', ...strip('bass', 'b.audio', 'mix.a'), 'wire keys.audio -> mix.b', 'wire mix.audio -> room.audio', 'wire room.audio -> out.audio', 'node more timeline.track']);
        const after = doubled(patch).patch;
        expect([...after.nodes.values()].filter(({ kind }) => kind === 'audio.reverb')).toHaveLength(1);
        expect(way(after, 'bass-2.audio').slice(-2)).toEqual(['audio.reverb', 'audio.out']);
    });

    it('has the effects of clips where the first has them, by the names its clips give them, and none where they bring none', () => {
        const none = doubled(docFromLines(BASS), [], new Set(['filter'])).patch;
        expect(way(none, 'bass-2.audio')).toEqual(['audio.distortion', 'audio.pan', 'audio.gain', 'audio.mix', 'audio.out']);
        const { patch } = doubled(docFromLines(BASS), [], new Set(['filter', 'filter_on_more']), new Set(['filter_on_more']));
        expect(patch.wires.get('filter_on_more.audio')).toBe('bass-2.audio');
        expect(way(patch, 'bass-2.audio')).toEqual(way(patch, 'b.audio'));
    });

    it('steps back for the same kick, which plays on', () => {
        const patch = docFromLines([
            'node out audio.out', 'node bass timeline.track', 'node b audio.poly', 'node kick audio.poly', 'node duck audio.duck', 'node mix audio.mix',
            'wire b.audio -> duck.audio', 'wire kick.audio -> duck.by', 'wire kick.audio -> mix.b', ...strip('bass', 'duck.audio', 'mix.a'), 'wire mix.audio -> out.audio', 'node more timeline.track',
        ]);
        const after = doubled(patch).patch;
        expect(after.wires.get('duck-2.by')).toBe('kick.audio');
        expect(after.wires.get('mix.b')).toBe('kick.audio');
        // The kick doubled is heard too, and is not only what the duck listens to.
        expect(effectsAlone({ patch, kinds }, 'kick.audio')).toEqual({ effects: [], to: ['out.audio'] });
    });

    it('goes everywhere the first is heard, and not into what only listens', () => {
        const patch = docFromLines([
            'node out audio.out', 'node bass timeline.track', 'node b audio.poly', 'node tuner audio.tuner', 'node echo audio.delay', 'node mix audio.mix',
            'wire bass-gain.audio -> tuner.audio', ...strip('bass', 'b.audio', 'mix.a'), 'wire bass-gain.audio -> echo.audio', 'wire echo.audio -> mix.b', 'wire mix.audio -> out.audio', 'node more timeline.track',
        ]);
        expect(effectsAlone({ patch, kinds }, 'b.audio')).toEqual({ effects: [], to: ['out.audio', 'echo.audio'] });
        const after = doubled(patch).patch;
        for (const id of ['bass-gain', 'more-gain']) expect(way(after, `${id}.audio`).length, id).toBeGreaterThan(0);
        expect([...after.wires].filter(([, from]) => from === 'more-gain.audio')).toHaveLength(2);
    });

    it('goes with its effects, and leaves the one it was made like as it was', () => {
        const was = docFromLines(BASS);
        const { patch } = doubled(was);
        const gone = patchAfter(patch, takenOutLines(patch, docFromLines([]), ['more'], ['more'], new Set(), { of: [], kinds, like: ['more'] }));
        const left = patchAfter(was, ['del more']);
        expect([...gone.nodes.keys()].sort()).toEqual([...left.nodes.keys()].sort());
        expect([...gone.wires].sort()).toEqual([...left.wires].sort());
    });

    it('leaves its effect to another that goes through it too', () => {
        const { patch } = doubled(docFromLines(BASS));
        const guest = patchAfter(patch, ['node guest audio.poly', 'node both audio.mix', 'unwire filter-2.audio', 'wire bass-2.audio -> both.a', 'wire guest.audio -> both.b', 'wire both.audio -> filter-2.audio']);
        const gone = patchAfter(guest, takenOutLines(guest, docFromLines([]), ['more'], ['more'], new Set(), { of: [], kinds, like: ['more'] }));
        expect(way(gone, 'guest.audio')).toContain('audio.out');
        expect(gone.nodes.has('bass-2')).toBe(false);
    });

    it('has a sound of its own where the track plays sounds', () => {
        const patch = docFromLines(['node out audio.out', 'node voice timeline.track', 'node room audio.reverb mix=0.2', 'wire voice.audio -> room.audio', ...strip('voice', 'room.audio', 'out.audio'), 'node more timeline.track']);
        const lines = soundCardLines(patch, docFromLines([]), [{ node: 'more', beside: 'voice' }], kinds);
        const after = patchAfter(patch, lines.filter((line) => !line.startsWith('layout ')));
        expect(way(after, 'more.audio')).toEqual(['audio.reverb', 'audio.pan', 'audio.gain', 'audio.mix', 'audio.out']);
        expect([...after.nodes.values()].filter(({ kind }) => kind === 'audio.reverb').map(({ sets }) => sets.get('mix'))).toEqual(['0.2', '0.2']);
    });
});

describe('the effects a sound goes through alone', () => {
    it('end before the master and before a looper', () => {
        for (const kind of ['audio.master', 'audio.looper']) {
            const patch = docFromLines(['node out audio.out', 'node b audio.poly', 'node room audio.reverb', `node last ${kind}`, 'wire b.audio -> room.audio', 'wire room.audio -> last.audio', 'wire last.audio -> out.audio']);
            expect(effectsAlone({ patch, kinds }, 'b.audio'), kind).toEqual({ effects: ['room'], to: ['last.audio'] });
        }
    });
});
