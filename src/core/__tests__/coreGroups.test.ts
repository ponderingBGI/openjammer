import { describe, expect, it } from 'vitest';
import type { CoreInside } from '../CoreSession';
import { projectAll } from '../coreGroups';
import { groupDialName, groupDials } from '../faceInputs';
import { emptyOverlay, restingSize } from '../projection';
import { docFromLines, type Kind, type KindPort } from '../protocol';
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

describe('the dials of a group', () => {
    const number = (name: string, ...inside: string[]) => ({ name, flow: 'value', type: 'number', inside });
    const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
    const inner = { id: 'group.1', patch: true, in: [number('dark', 'lp.cutoff'), number('echo', 'delay.mix'), number('bend', 'keys.bend'), { name: 'notes', flow: 'event', type: 'note', inside: ['keys.notes'] }], out: [] } as unknown as Kind;
    const outer = { id: 'group.2', patch: true, in: [number('tone', 'box.dark'), number('bend', 'box.bend')], out: [] } as unknown as Kind;
    for (const kind of [inner, outer]) kinds.set(kind.id, kind);
    const inside = (...lines: string[]): CoreInside => ({ patch: docFromLines(lines), layout: docFromLines([]) });
    const session = { kinds, insides: new Map([['group.1', inside('node lp audio.lowpass', 'node delay audio.delay', 'node keys audio.sampler')], ['group.2', inside('node box group.1')]]) };

    it('are its numbers that lead to a dial inside, and not what a keyboard brings along', () => {
        expect([...groupDials(inner, session, { bend: 'keys.bend' })]).toEqual(['dark', 'echo']);
        expect([...groupDials(inner, session, { bend: 'keys.bend', dark: 'lfo.value' })]).toEqual(['dark', 'echo']);
        expect([...groupDials(outer, session, { bend: 'keys.bend' })]).toEqual(['tone']);
    });

    it('have room on its card, also those a cable turns, but not what a keyboard brings along', () => {
        const height = (...wires: string[]) => {
            const patch = docFromLines(['node g group.1', 'node keys keys.in', 'node lfo ctl.lfo', ...wires]);
            const into = wires.map((wire) => wire.split('-> g.')[1]!);
            return restingSize({ kinds, patch, layout: docFromLines([]) }, 'group.1', 'g', { in: new Set(into), out: new Set(['audio']) }).height;
        };
        expect(height('wire lfo.value -> g.dark')).toBeGreaterThan(height());
        expect(height('wire keys.bend -> g.bend')).toBeLessThan(height());
    });

    it('are called by whose they are where the port is only a value', () => {
        const port = (name: string, lead: string) => ({ name, flow: 'value', type: 'number', inside: [lead] }) as KindPort;
        expect(groupDialName(port('drift_value', 'drift.value'))).toBe('drift');
        expect(groupDialName(port('value', 'slow_drift.value'))).toBe('slow drift');
        expect(groupDialName(port('speed', 'drift.value'))).toBe('speed');
        expect(groupDialName(port('lp_cutoff', 'lp.cutoff'))).toBe('lp_cutoff');
    });

    it('are none until the inside is read', () => {
        expect(groupDials(inner, { kinds, insides: new Map() }, {}).size).toBe(0);
    });
});
