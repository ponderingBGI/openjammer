/** A track's level stands behind its effects: cables put on and pulled off, and where its mix is then. */

import { describe, expect, it } from 'vitest';
import { backstage, throughCables } from '../backstage';
import { stripLines } from '../coreMixer';
import { faderLines } from '../faderLast';
import { patchAfter } from '../joins';
import { closedLines } from '../passes';
import { playsAtOnce } from '../playsAtOnce';
import { deleteLines } from '../projection';
import { docFromLines, emptyDoc, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const kinds = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
/** A synth on a track, and a second sound at the same speaker, so that the track's mix stands on its own sound. */
const DRY = docFromLines([
    'node out audio.out', 'node t timeline.track', 'node s audio.poly', 'node p audio.pan', 'node g audio.gain', 'node m audio.mix', 'node other audio.poly',
    'wire t.notes -> s.notes', 'wire s.audio -> p.audio', 'wire p.audio -> g.audio', 'wire t.pan -> p.pan', 'wire t.level -> g.gain',
    'wire g.audio -> m.a', 'wire other.audio -> m.b', 'wire m.audio -> out.audio',
]);
const edit = (patch: CoreDoc, ...lines: string[]) => patchAfter(patch, [...lines, ...faderLines(patch, kinds, lines)]);
/** The sound from the synth on, each node with those it goes to. */
function way(patch: CoreDoc, from = 's'): string {
    const next = [...patch.wires].filter(([to, by]) => by.startsWith(`${from}.`) && /\.(audio|a|b)$/.test(to) && by.endsWith('.audio')).map(([to]) => to.split('.')[0]!);
    return next.length > 1 ? `${from} [${next.map((id) => way(patch, id)).sort().join(' | ')}]` : next.length ? `${from} ${way(patch, next[0])}` : from;
}
/** An effect on the cable that ends in `to`. */
const put = (patch: CoreDoc, id: string, to: string, kind = 'audio.reverb') => edit(patch, `node ${id} ${kind}`, `unwire ${to}`, `wire ${patch.wires.get(to)} -> ${id}.audio`, `wire ${id}.audio -> ${to}`);
const without = (patch: CoreDoc, ...ids: string[]) => {
    const lines = deleteLines({ patch, layout: emptyDoc(), kinds } as never, ids);
    return edit(patch, ...lines, ...closedLines({ patch, kinds }, new Set(ids)));
};
/** The cables of sound a person sees. */
const seen = (patch: CoreDoc) => {
    const hidden = backstage(patch);
    const open = [...patch.wires].filter(([to, from]) => ![to, from].some((ref) => hidden.has(ref.split('.')[0]!))).map(([to, from]) => ({ from, to }));
    return [...open, ...throughCables(patch, hidden)].filter(({ to }) => to.endsWith('.audio')).map(({ from, to }) => `${from} > ${to}`).sort();
};

describe('the level of a track', () => {
    const wet = put(DRY, 'rev', 'm.a');
    const both = put(wet, 'drive', 'm.a', 'audio.distortion');

    it('stands behind each effect that is put on its sound', () => {
        expect(way(DRY)).toBe('s p g m out');
        expect(way(wet)).toBe('s rev p g m out');
        expect(way(both)).toBe('s rev drive p g m out');
        expect(way(put(both, 'first', 'rev.audio'))).toBe('s first rev drive p g m out');
    });

    it('is not seen on the canvas, whose cables run through the effects', () => {
        expect(seen(both)).toEqual(['drive.audio > out.audio', 'other.audio > out.audio', 'rev.audio > drive.audio', 's.audio > rev.audio']);
    });

    it('is still there when an effect is taken off, and goes with the instrument and all behind it', () => {
        expect(way(without(both, 'drive'))).toBe('s rev p g m out');
        expect(way(without(both, 'rev'))).toBe('s drive p g m out');
        expect(way(without(both, 'rev', 'drive'))).toBe('s p g m out');
        const gone = without(both, 's', 'rev', 'drive');
        expect([gone.nodes.has('p'), gone.nodes.has('g')]).toEqual([false, false]);
        // The instrument alone: its effects are left with the level of the lane, for the next one.
        expect(way(without(both, 's'), 'rev')).toBe('rev drive p g m out');
    });

    it('turns both ways where its sound parts, and moves back there', () => {
        const echo = edit(both, 'node echo audio.delay', 'node m2 audio.mix', 'unwire out.audio', 'wire m.audio -> m2.a', 'wire echo.audio -> m2.b', 'wire m2.audio -> out.audio', 'wire s.audio -> echo.audio');
        expect(way(echo)).toBe('s p g [echo m2 out | rev drive m m2 out]');
        expect(way(edit(echo, 'unwire echo.audio'))).toBe('s rev drive p g m m2 out');
    });

    it('waits before an effect that leads nowhere yet, and is not asked for twice', () => {
        const half = edit(DRY, 'node rev audio.reverb', 'unwire m.a', 'wire g.audio -> rev.audio');
        expect(way(half)).toBe('s p g rev');
        expect(way(edit(half, 'wire rev.audio -> m.a'))).toBe('s rev p g m out');
        expect(stripLines(both, 't', new Set(), kinds).lines).toEqual([]);
    });

    it('stays as it was in a patch whose effects nobody touched', () => {
        const old = patchAfter(DRY, ['node rev audio.reverb', 'unwire m.a', 'wire g.audio -> rev.audio', 'wire rev.audio -> m.a']);
        expect(way(edit(old, 'node x audio.poly', 'wire x.audio -> x.nothing'))).toBe('s p g rev m out');
        expect(faderLines(old, kinds, ['set rev.mix 0.5'])).toEqual([]);
    });

    it('stays behind an effect that is added to the lane, which comes after those that are there', () => {
        const added = (patch: CoreDoc, kind: string) => edit(patch, ...playsAtOnce({ patch, layout: emptyDoc(), kinds } as never, new Set(), kind, new Map(), 't')!);
        expect(way(added(added(DRY, 'audio.reverb'), 'audio.delay'))).toMatch(/^s \S*reverb\S* \S*delay\S* p g m out$/);
        // Alone at its speaker, whose own level is the track's.
        const alone = docFromLines(['node out audio.out', 'node t timeline.track', 'node s audio.poly', 'node p audio.pan', 'wire t.notes -> s.notes', 'wire s.audio -> p.audio', 'wire p.audio -> out.audio', 'wire t.pan -> p.pan', 'wire t.gain -> out.volume', 'wire t.muted -> out.mute']);
        expect(way(added(added(alone, 'audio.reverb'), 'audio.delay'))).toMatch(/^s \S*reverb\S* \S*delay\S* p out$/);
    });
});
