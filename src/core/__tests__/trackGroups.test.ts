/** Where the sound of a group's tracks goes, in the patch alone: through the group's mix, once, and back again. */

import { describe, expect, it } from 'vitest';
import { afterStrip, backstage, isGroupNode, throughCables, trackHearing } from '../backstage';
import { patchAfter } from '../joins';
import { docFromLines, emptyDoc, type CoreDoc, type Kind } from '../protocol';
import { goesTo, groupLines, keptInGroups } from '../trackGroups';
import { takenOutLines } from '../coreSong';
import shipped from './fixtures/kinds';

const kinds = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const free = (base: string, patch: CoreDoc) => {
    let id = base;
    for (let n = 2; patch.nodes.has(id); n++) id = `${base}-${n}`;
    return id;
};
const strip = (track: string, from: string) => [
    `node ${track} timeline.track`, `node ${from} audio.poly`, `node ${track}-pan audio.pan`, `node ${track}-gain audio.gain glide=0.01`,
    `wire ${track}.notes -> ${from}.notes`, `wire ${from}.audio -> ${track}-pan.audio`, `wire ${track}-pan.audio -> ${track}-gain.audio`,
    `wire ${track}.pan -> ${track}-pan.pan`, `wire ${track}.level -> ${track}-gain.gain`,
];
/** Three tracks into one speaker. */
const BAND = docFromLines([
    'node out audio.out', ...strip('kick', 'k'), ...strip('snare', 's'), ...strip('bass', 'b'), 'node m1 audio.mix', 'node m2 audio.mix',
    'wire kick-gain.audio -> m1.a', 'wire snare-gain.audio -> m1.b', 'wire m1.audio -> m2.a', 'wire bass-gain.audio -> m2.b', 'wire m2.audio -> out.audio',
]);
const lead = (patch: CoreDoc, ...moves: { node: string; into?: string }[]) => patchAfter(patch, groupLines({ patch, layout: emptyDoc(), kinds }, moves, free));
const withNode = (patch: CoreDoc, id: string) => patchAfter(patch, [`node ${id} timeline.track`]);
/** The sound of these tracks, each with where it goes. */
const ways = (patch: CoreDoc, ...nodes: string[]) => nodes.map((node) => `${node} > ${goesTo({ patch, kinds }, node).join('+')}`);
/** The cables a person sees into the speaker. */
const seen = (patch: CoreDoc, to = 'out.audio') => throughCables(patch, backstage(patch)).filter((cable) => cable.to === to).map((cable) => cable.from).sort();

describe('a group in the patch', () => {
    const drums = lead(withNode(BAND, 'drums'), { node: 'kick', into: 'drums' }, { node: 'snare', into: 'drums' });

    it('takes its tracks in after their own mix, and goes where they went', () => {
        expect(ways(drums, 'kick', 'snare', 'drums', 'bass')).toEqual(['kick > drums.sound', 'snare > drums.sound', 'drums > out.audio', 'bass > out.audio']);
        expect([isGroupNode(drums, 'drums'), isGroupNode(drums, 'kick')]).toEqual([true, false]);
        // No joint is left over, and each sound is added up once.
        expect([...drums.nodes.values()].filter(({ kind }) => kind === 'audio.mix')).toHaveLength(2);
    });

    it('is not seen on the canvas: the cables are as they were', () => {
        expect(seen(BAND)).toEqual(['b.audio', 'k.audio', 's.audio']);
        expect(seen(drums)).toEqual(['b.audio', 'k.audio', 's.audio']);
        expect(backstage(drums).has('drums')).toBe(true);
        // A cable drawn from a track in it carries that track alone, and it is no microphone's.
        expect(afterStrip(drums, 'k.audio')).toBe('kick-gain.audio');
        expect(trackHearing(drums, 'kick-gain')).toBeNull();
    });

    it('asks for nothing when all is as the song says', () => {
        expect(groupLines({ patch: drums, layout: emptyDoc(), kinds }, [{ node: 'kick', into: 'drums' }, { node: 'bass' }], free)).toEqual([]);
    });

    it('lets one go to where it goes itself, and all when it is taken away', () => {
        const without = lead(drums, { node: 'snare' });
        expect(ways(without, 'kick', 'snare', 'drums')).toEqual(['kick > drums.sound', 'snare > out.audio', 'drums > out.audio']);
        const gone = patchAfter(drums, takenOutLines(drums, emptyDoc(), ['drums']));
        expect(ways(gone, 'kick', 'snare', 'bass')).toEqual(['kick > out.audio', 'snare > out.audio', 'bass > out.audio']);
        expect(groupLines({ patch: gone, layout: emptyDoc(), kinds }, [{ node: 'kick' }, { node: 'snare' }], free)).toEqual([]);
    });

    it('goes into another, and one is made inside it', () => {
        const all = lead(withNode(drums, 'all'), { node: 'drums', into: 'all' }, { node: 'bass', into: 'all' });
        expect(ways(all, 'kick', 'drums', 'bass', 'all')).toEqual(['kick > drums.sound', 'drums > all.sound', 'bass > all.sound', 'all > out.audio']);
        expect(seen(all)).toEqual(['b.audio', 'k.audio', 's.audio']);
        const inside = lead(withNode(all, 'low'), { node: 'kick', into: 'low' }, { node: 'bass', into: 'low' });
        expect(ways(inside, 'kick', 'bass', 'low')).toEqual(['kick > low.sound', 'bass > low.sound', 'low > drums.sound']);
    });

    it('goes into another that is made with it, also when that has nothing else in it', () => {
        const both = withNode(withNode(BAND, 'all'), 'drums');
        const all = lead(both, { node: 'drums', into: 'all' }, { node: 'kick', into: 'drums' }, { node: 'snare', into: 'drums' });
        expect(ways(all, 'kick', 'snare', 'drums', 'all', 'bass')).toEqual(['kick > drums.sound', 'snare > drums.sound', 'drums > all.sound', 'all > out.audio', 'bass > out.audio']);
        const three = lead(withNode(both, 'song'), { node: 'all', into: 'song' }, { node: 'bass', into: 'song' }, { node: 'drums', into: 'all' }, { node: 'kick', into: 'drums' }, { node: 'snare', into: 'drums' });
        expect(ways(three, 'kick', 'drums', 'all', 'bass', 'song')).toEqual(['kick > drums.sound', 'drums > all.sound', 'all > song.sound', 'bass > song.sound', 'song > out.audio']);
    });

    it('takes tracks that each had an output of their own, and keeps one of them', () => {
        const own = (track: string, voice: string) => [
            `node ${track} timeline.track`, `node ${voice} audio.poly`, `node ${track}-pan audio.pan`, `node ${track}-out audio.out`,
            `wire ${track}.notes -> ${voice}.notes`, `wire ${voice}.audio -> ${track}-pan.audio`, `wire ${track}-pan.audio -> ${track}-out.audio`,
            `wire ${track}.pan -> ${track}-pan.pan`, `wire ${track}.gain -> ${track}-out.volume`, `wire ${track}.muted -> ${track}-out.mute`,
        ];
        const two = lead(docFromLines(['node g timeline.track', ...own('a', 'x'), ...own('c', 'y')]), { node: 'a', into: 'g' }, { node: 'c', into: 'g' });
        expect(ways(two, 'a', 'c', 'g')).toEqual(['a > g.sound', 'c > g.sound', 'g > a-out.audio']);
        expect(two.nodes.has('c-out')).toBe(false);
        // The output is the group's now: the first track's level no longer turns it.
        expect(two.wires.has('a-out.volume')).toBe(false);
    });

    it('keeps the effect that stands on it', () => {
        const effect = patchAfter(drums, ['node rev audio.reverb', 'unwire drums-pan.audio', 'wire drums.audio -> rev.audio', 'wire rev.audio -> drums-pan.audio']);
        expect(seen(effect, 'rev.audio')).toEqual(['k.audio', 's.audio']);
        expect(seen(effect)).toEqual(['b.audio', 'rev.audio']);
        const more = lead(effect, { node: 'bass', into: 'drums' });
        expect(seen(more, 'rev.audio')).toEqual(['b.audio', 'k.audio', 's.audio']);
    });

    it('taken apart, leaves its effect on the tracks that were in it', () => {
        const effect = patchAfter(drums, ['node rev audio.reverb', 'unwire drums-pan.audio', 'wire drums.audio -> rev.audio', 'wire rev.audio -> drums-pan.audio']);
        const gone = patchAfter(effect, takenOutLines(effect, emptyDoc(), ['drums']));
        expect(seen(gone, 'rev.audio')).toEqual(['k.audio', 's.audio']);
        expect(seen(gone)).toEqual(['b.audio', 'rev.audio']);
        // One that leaves it goes on without the effect.
        const left = lead(effect, { node: 'snare' });
        expect(ways(left, 'kick', 'snare')).toEqual(['kick > drums.sound', 'snare > out.audio']);
        expect(seen(left, 'rev.audio')).toEqual(['k.audio']);
    });

    describe('of tracks whose levels stand before their effects', () => {
        /** What reaches the input `to`, all sounds added up: each source with the effects it passes. */
        const heard = (patch: CoreDoc, to = 'out.audio', way: string[] = []): string[] => {
            const from = patch.wires.get(to);
            if (!from) return [];
            const [id] = from.split('.') as [string];
            const kind = patch.nodes.get(id)!.kind;
            if (kind === 'audio.mix') return [...heard(patch, `${id}.a`, way), ...heard(patch, `${id}.b`, way)].sort();
            if (kind === 'audio.poly') return [[id, ...way].join(' ')];
            if (kind === 'timeline.track') return heard(patch, `${id}.sound`, way);
            return heard(patch, `${id}.audio`, kind === 'audio.reverb' || kind === 'audio.filter' ? [id, ...way] : way);
        };
        const LOFI = docFromLines([
            'node out audio.out', ...strip('piano', 'p'), ...strip('bass', 'b'), ...strip('drums', 'd'), 'node warm audio.filter', 'node room audio.reverb', 'node band audio.mix', 'node all audio.mix',
            'wire piano-gain.audio -> warm.audio', 'wire warm.audio -> room.audio', 'wire bass-gain.audio -> band.a', 'wire drums-gain.audio -> band.b',
            'wire room.audio -> all.a', 'wire band.audio -> all.b', 'wire all.audio -> out.audio',
        ]);
        const both = lead(withNode(LOFI, 'g'), { node: 'piano', into: 'g' }, { node: 'bass', into: 'g' });

        it('leaves each its own effects, so that it sounds as before', () => {
            expect(heard(LOFI)).toEqual(['b', 'd', 'p warm room']);
            expect(heard(both)).toEqual(['b', 'd', 'p warm room']);
            expect(heard(both, 'g.sound')).toEqual(['b', 'p warm room']);
            expect(groupLines({ patch: both, layout: emptyDoc(), kinds }, [{ node: 'piano', into: 'g' }, { node: 'bass', into: 'g' }], free)).toEqual([]);
        });

        it('gives them back when it is taken apart', () => {
            const apart = lead(both, { node: 'piano' }, { node: 'bass' });
            expect(heard(apart)).toEqual(['b', 'd', 'p warm room']);
            expect(heard(apart, 'g.sound')).toEqual([]);
        });

        it('is a group too when all in it have effects of their own', () => {
            const two = lead(withNode(docFromLines([
                'node out audio.out', ...strip('one', 'a'), ...strip('two', 'b'), 'node r1 audio.reverb', 'node r2 audio.filter', 'node m audio.mix',
                'wire one-gain.audio -> r1.audio', 'wire two-gain.audio -> r2.audio', 'wire r1.audio -> m.a', 'wire r2.audio -> m.b', 'wire m.audio -> out.audio',
            ]), 'g'), { node: 'one', into: 'g' }, { node: 'two', into: 'g' });
            expect(heard(two, 'g.sound')).toEqual(['a r1', 'b r2']);
            expect([isGroupNode(two, 'g'), backstage(two).has('g'), seen(two)]).toEqual([true, true, ['r1.audio', 'r2.audio']]);
            expect(heard(lead(two, { node: 'one' }, { node: 'two' }))).toEqual(['a r1', 'b r2']);
        });

        it('stands before an effect that all in it share, and so do they again', () => {
            const shared = docFromLines(['node out audio.out', ...strip('one', 'a'), ...strip('two', 'b'), 'node m audio.mix', 'node room audio.reverb', 'wire one-gain.audio -> m.a', 'wire two-gain.audio -> m.b', 'wire m.audio -> room.audio', 'wire room.audio -> out.audio']);
            const group = lead(withNode(shared, 'g'), { node: 'one', into: 'g' }, { node: 'two', into: 'g' });
            expect([heard(group), heard(group, 'g.sound')]).toEqual([['a room', 'b room'], ['a', 'b']]);
            expect(heard(lead(group, { node: 'one' }, { node: 'two' }))).toEqual(['a room', 'b room']);
        });
    });

    describe('and the cables of its tracks', () => {
        const song = docFromLines(['node drums track', 'node kick track into="drums"', 'node snare track into="drums"', 'node bass track']);
        /** The patch after an edit, with what follows it. */
        const edited = (patch: CoreDoc, ...lines: string[]) => patchAfter(patch, [...lines, ...keptInGroups({ patch, layout: emptyDoc(), kinds }, song, lines, free)]);

        it('drawn to where the group goes, go through the group, once', () => {
            const twice = edited(drums, 'node m3 audio.mix', 'unwire out.audio', `wire ${drums.wires.get('out.audio')} -> m3.a`, 'wire kick-gain.audio -> m3.b', 'wire m3.audio -> out.audio');
            expect(ways(twice, 'kick', 'snare', 'drums', 'bass')).toEqual(ways(drums, 'kick', 'snare', 'drums', 'bass'));
            expect(seen(twice)).toEqual(seen(drums));
        });

        it('stay as they are drawn to anywhere else, and where no cable changed', () => {
            expect(ways(edited(drums, 'node other audio.out', 'wire kick-gain.audio -> other.audio'), 'kick')[0]).toContain('other.audio');
            expect(keptInGroups({ patch: BAND, layout: emptyDoc(), kinds }, song, ['set kick-gain.gain 0.5'], free)).toEqual([]);
        });
    });
});
