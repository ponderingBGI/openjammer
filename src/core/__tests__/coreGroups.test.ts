import { describe, expect, it } from 'vitest';
import type { CoreInside } from '../CoreSession';
import { projectAll } from '../coreGroups';
import { emptyOverlay } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

/** A group kind whose one output, if any, comes from `from`. */
const group = (id: string, from?: string): Kind => ({ id, patch: true, in: [], out: from ? [{ name: 'audio', flow: 'stream', type: 'audio', inside: [from] }] : [] }) as unknown as Kind;

/** The name the card of a group shows, for what is in it; `null` as an inside is one not read yet. */
function nameOf(inside: string[] | null, from?: string, place = '', more: [Kind, string[]][] = []): unknown {
    const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
    const insides = new Map<string, CoreInside>();
    for (const [kind, lines] of [[group('group.1', from), inside], ...more] as [Kind, string[] | null][]) {
        kinds.set(kind.id, kind);
        if (lines) insides.set(kind.id, { patch: docFromLines(lines), layout: docFromLines([]) });
    }
    const model = { kinds, patch: docFromLines(['node g group.1']), layout: docFromLines([`node g place x=0 y=0${place}`]) };
    return projectAll(model, { insides, overlay: emptyOverlay, panels: new Map() }).nodes.get('g')?.data.displayName;
}

describe('the name of a group', () => {
    it('is what a person called it, else what makes sound in it', () => {
        expect(nameOf(['node keys keys.in', 'node synth audio.poly'], 'synth.audio')).toBe('Synth');
        expect(nameOf(['node keys keys.in', 'node synth audio.poly'], 'synth.audio', ' text="Lead"')).toBe('Lead');
        expect(nameOf(['node a audio.saw', 'node b audio.saw', 'node lp audio.lowpass'], 'lp.audio')).toBe('Saw');
        expect(nameOf(['node a audio.saw', 'node synth audio.poly'])).toBe('Saw + Synth');
        expect(nameOf(['node a audio.saw', 'node b audio.poly', 'node c audio.sampler'])).toBe('Saw + 2');
    });

    it('with no sound made in it is what it gives, or what is there', () => {
        expect(nameOf(['node lfo ctl.lfo', 'node lp audio.lowpass'], 'lp.audio')).toBe('Lowpass');
        expect(nameOf(['node keys keys.in'])).toBe('Keys');
        expect(nameOf(['node inner group.2'], undefined, '', [[group('group.2'), ['node synth audio.poly']]])).toBe('Synth');
    });

    it('is none for an empty one, and blank until the inside is read', () => {
        expect(nameOf([])).toBeUndefined();
        expect(nameOf(null)).toBe('');
    });
});
