import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fromCards } from '..';
import { FACES } from '../../../components/Nodes/faces';
import kinds from '../../__tests__/fixtures/kinds';
import { isNumberInput, KIND_NAMES } from '../../projection';
import { isSwitch } from '../../passes';
import type { Kind } from '../../protocol';

const names = (folder: string, end: string) => readdirSync(folder).filter((file) => /\..+\./.test(file) && file.endsWith(end)).map((file) => file.slice(0, -end.length)).sort();

describe('what the interface knows of a kind, a file each', () => {
    it('finds every card and every panel by its name', () => {
        expect(Object.keys(fromCards(() => true)).sort()).toEqual(names(join(import.meta.dirname, '..'), '.ts'));
        expect(Object.keys(FACES).sort()).toEqual(names(join(import.meta.dirname, '../../../components/Nodes/faces'), '.tsx'));
    });

    it('is about kinds that ship, and ports they have', () => {
        const cards = fromCards((card) => card);
        for (const [id, card] of Object.entries(cards)) {
            const kind = kinds.find((kind) => kind.id === id);
            expect(kind, id).toBeDefined();
            const ins = kind!.in.map(({ name }) => name);
            const outs = kind!.out.map(({ name }) => name);
            for (const port of [...card.panelDials ?? [], ...card.panelInputs ?? [], ...card.folded ?? [], ...card.pictured ?? [], ...Object.values(card.groups ?? {}).flat(), ...card.front ?? [], ...card.socketOnly ?? [], ...card.inputsWhenWired ?? [], ...(card.starts ?? []).map(([port]) => port), ...Object.values(card.ready ?? {}).flatMap(({ sets }) => Object.keys(sets))]) expect(ins, `${id}.${port}`).toContain(port);
            for (const port of [...card.panelOutputs ?? [], ...card.outputsWhenWired ?? []]) expect(outs, `${id}.${port}`).toContain(port);
        }
    });

    it('has every dial of a kind with groups in one of them, and those on the card too', () => {
        const grouped = Object.entries(fromCards((card) => card.groups && card));
        expect(grouped.length).toBeGreaterThan(0);
        for (const [id, card] of grouped) {
            const kind = kinds.find((kind) => kind.id === id)! as unknown as Kind;
            const inGroups = Object.values(card.groups!).flat();
            expect([...inGroups].sort(), id).toEqual(kind.in.filter((port) => isNumberInput(port) && !isSwitch(kind, port.name) && !card.panelInputs?.includes(port.name)).map(({ name }) => name).sort());
            for (const port of card.front!) expect(inGroups, `${id}.${port}`).toContain(port);
        }
    });

    it('gives no dial and no row to what follows the song by itself', () => {
        const card = fromCards((card) => card);
        const following = kinds.flatMap(({ id, in: ins }) => ins.filter(({ flow, from }) => flow !== 'event' && from?.startsWith('ctl.transport.')).map(({ name }) => ({ id, name })));
        expect(following.length).toBeGreaterThan(15);
        for (const { id, name } of following) expect([...card[id]?.socketOnly ?? [], ...card[id]?.panelInputs ?? [], ...card[id]?.folded ?? []], `${id}.${name}`).toContain(name);
    });

    it('gives a panel its room, and no two kinds one name', () => {
        expect(Object.keys(FACES).filter((id) => !(id in fromCards((card) => card.panel)))).toEqual([]);
        const all = Object.values(KIND_NAMES);
        expect(all.filter((name, at) => all.indexOf(name) !== at)).toEqual([]);
    });
});
