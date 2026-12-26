import { describe, expect, it } from 'vitest';
import { docFromLines } from '../../core/protocol';
import { stepsFromVersions } from '../fromVersions';
import { Recipe, readNotes, writeNotes, type Note } from '../recipe';
import { differs, emptyState, fork, insideLines, linesOf, take, withLoose, type State } from '../state';

const stateOf = (...lines: string[]): State => {
    const state = emptyState();
    for (const line of lines) take(state, line);
    return state;
};
const same = (a: State, b: State) => expect([...differs(a, b, true), ...differs(b, a, true)]).toEqual([]);

const BASE = ['node osc audio.sine freq=220', 'node lp audio.lowpass cutoff=800', 'node out audio.out', 'wire osc.audio -> lp.audio', 'wire lp.audio -> out.audio', 'layout node osc place x=0 y=0'];
const recipe = (...steps: string[][]) => {
    const made = new Recipe();
    made.add({ k: 'base', t: 0, lines: BASE });
    steps.forEach((lines, n) => made.add({ k: 'step', id: n + 1, t: n + 1, says: `step ${n + 1}`, lines }));
    return made;
};
const value = (state: State, id: string, port: string) => state.patch.nodes.get(id)?.sets.get(port);

describe('the steps of a project', () => {
    it('apply again on top of an earlier one that changed', () => {
        const steps = recipe(['set lp.cutoff 500'], ['node verb audio.reverb mix=0.3', 'unwire out.audio', 'wire lp.audio -> verb.audio', 'wire verb.audio -> out.audio'], ['set osc.freq 330']);
        // Back at the first step, another value there.
        steps.add({ k: 'at', id: 1 });
        expect(value(steps.now(), 'lp', 'cutoff')).toBe('500');
        expect(steps.now().patch.nodes.has('verb')).toBe(false);
        steps.add({ k: 'step', id: 4, t: 9, says: 'cutoff', lines: ['set lp.cutoff 900'], after: 1 });
        expect(steps.steps.map((step) => step.id)).toEqual([1, 4, 2, 3]);
        expect(steps.at).toBe(4);
        // And forward again: all that came later is there, on the new value.
        steps.add({ k: 'at', id: null });
        const now = steps.now();
        expect(value(now, 'lp', 'cutoff')).toBe('900');
        expect(value(now, 'osc', 'freq')).toBe('330');
        expect(now.patch.wires.get('out.audio')).toBe('verb.audio');
    });

    it('leave out one that is off, and what was about it rests', () => {
        const steps = recipe(['node verb audio.reverb'], ['set verb.mix 0.7'], ['set lp.cutoff 300']);
        steps.add({ k: 'off', ids: [1] });
        expect(steps.now().patch.nodes.has('verb')).toBe(false);
        expect([1, 2, 3].map((id) => steps.rests(id))).toEqual([false, true, false]);
        expect(value(steps.now(), 'lp', 'cutoff')).toBe('300');
        steps.add({ k: 'on', ids: [1] });
        expect(value(steps.now(), 'verb', 'mix')).toBe('0.7');
    });

    it('bring back what was deleted, with what was done since', () => {
        const steps = recipe(['del lp', 'wire osc.audio -> out.audio'], ['set osc.freq 110']);
        steps.add({ k: 'off', ids: [1] });
        const now = steps.now();
        expect(now.patch.nodes.has('lp')).toBe(true);
        expect(now.patch.wires.get('out.audio')).toBe('lp.audio');
        expect(value(now, 'osc', 'freq')).toBe('110');
    });

    it('move notes on from where an earlier step leaves them', () => {
        const note = (key: number) => stateOf('song node m midi', `song node n note of="m" at=0 len=960 key=${key}`);
        const lines = differs(note(60), note(72));
        expect(lines).toEqual(['song move n.key 60 72']);
        const steps = recipe(['song node m midi', 'song node n note of="m" at=0 len=960 key=60'], lines);
        expect(steps.now().song.nodes.get('n')?.sets.get('key')).toBe('72');
        steps.add({ k: 'step', id: 9, t: 9, says: 'key', lines: ['song set n.key 62'], after: 1 });
        steps.add({ k: 'at', id: null });
        expect(steps.now().song.nodes.get('n')?.sets.get('key')).toBe('74');
    });

    it('let go of what hangs on a track that is not there', () => {
        const steps = recipe(['song node t track name="A"'], ['song node m midi', 'song node c clip track="t" source="m" at=0 len=960']);
        steps.add({ k: 'off', ids: [1] });
        expect([...steps.now().song.nodes.keys()]).toEqual(['m']);
    });

    it('know which later step says the same anew', () => {
        const steps = recipe(['set lp.cutoff 500'], ['set osc.freq 1'], ['set lp.cutoff 700']);
        expect(steps.saidAgain(1, 'set lp.cutoff 500')?.id).toBe(3);
        expect(steps.saidAgain(2, 'set osc.freq 1')).toBeUndefined();
    });

    it('come back from their file whole, however long, and past a line cut short', () => {
        const notes: Note[] = [
            { k: 'base', t: 0, lines: BASE },
            { k: 'kind', kind: 'group.1', lines: ['inside group.1 node a audio.sine', 'inside group.1 out audio stream audio <- a.audio'] },
            { k: 'step', id: 1, t: 1, says: 'Many', lines: Array.from({ length: 5000 }, (_, n) => `song node n${n} mark at=${n} type="mark"`) },
            { k: 'step', id: 2, t: 2, says: 'In the group', lines: ['inside group.1 set a.freq 3', 'inside group.1 remove out audio'] },
            { k: 'edit', id: 2, lines: ['inside group.1 set a.freq 4'] },
            { k: 'name', id: 2, name: 'Chorus' },
        ];
        const lines = writeNotes(notes, 1);
        expect(Math.max(...lines.map((line) => line.length))).toBeLessThan(64_000);
        lines.splice(1, 0, '{"k":"step","id":7,');
        const [read, whole] = [new Recipe(), new Recipe()];
        for (const note of readNotes(lines).notes) read.add(note);
        for (const note of notes) whole.add(note);
        same(read.now(), whole.now());
        expect(read.now().song.nodes.size).toBe(5000);
        expect(read.now().insides.get('group.1')?.patch.nodes.get('a')?.sets.get('freq')).toBe('4');
        expect(read.steps[1]!.name).toBe('Chorus');
    });

    it('give way to one that has in it what they did, and keep their places', () => {
        const steps = recipe(['set lp.cutoff 500'], ['set osc.freq 330'], ['set lp.cutoff 600']);
        const whole: Note = { k: 'step', id: 4, t: 4, says: 'All of it', lines: ['set lp.cutoff 600', 'set lp.q 2'], for: [1, 3] };
        for (const note of readNotes(writeNotes([whole, { k: 'off', ids: [4] }], 1)).notes) steps.add(note);
        expect(steps.steps.filter((step) => !step.quiet).map(({ id }) => id)).toEqual([2, 4]);
        expect([value(steps.now(), 'lp', 'cutoff'), value(steps.now(), 'osc', 'freq')]).toEqual(['800', '330']);
    });

    it('fit in the lines the engine keeps, whatever they are written in, with every name of a sound whole', () => {
        const blob = `blob:${'0a'.repeat(32)}`;
        const words = `"${'さくら\\n'.repeat(9000)}${Array.from({ length: 400 }, (_, n) => `${'x'.repeat(n)}${blob}`).join(' ')}"`;
        const notes: Note[] = [{ k: 'base', t: 0, lines: [`node l text.lyrics words=${words}`, 'node a audio.sine'] }, { k: 'step', id: 1, t: 1, says: 'くり返し', lines: ['set a.freq 9', `set l.words ${words}`, 'set a.freq 10'] }];
        const lines = writeNotes(notes, 7);
        expect(Math.max(...lines.map((line) => new TextEncoder().encode(line).length))).toBeLessThan(64 << 10);
        expect(lines.join('\n').split(blob).length).toBe(801);
        expect(readNotes(lines)).toEqual({ notes, next: 7 + lines.length });
        // A line there twice is one, and one of a note that has not all its parts is none.
        expect(readNotes(lines.flatMap((line) => [line, line])).notes).toEqual(notes);
        expect(readNotes([...lines, ...lines]).notes).toEqual(notes);
        for (const gone of [0, 1, 2]) expect(readNotes(lines.filter((_, n) => n !== gone)).notes).toEqual([notes[1]!]);
        expect(readNotes(lines.slice(0, -1)).notes).toEqual([notes[0]!]);
    });

    it('never end in a part of another one whose beginning is lost', () => {
        const long = (id: number): Note => ({ k: 'step', id, t: id, says: '', lines: [`set a.x "${'x'.repeat(40_000)}"`, `set a.y "${`${id}`.repeat(40_000)}"`] });
        const [first, second] = [writeNotes([long(1)], 1), writeNotes([long(2)], 3)];
        expect([first.length, second.length]).toEqual([2, 2]);
        expect(readNotes([first[0]!, second[0]!.slice(0, 900), second[1]!]).notes).toEqual([]);
    });

    it('stand where they stood when what was written last is there a second time', () => {
        const lines = writeNotes([{ k: 'base', t: 0, lines: BASE }, { k: 'step', id: 1, t: 1, says: '', lines: ['set osc.freq 1'] }, { k: 'step', id: 2, t: 2, says: '', lines: ['set osc.freq 2'] }], 1);
        const last = writeNotes([{ k: 'at', id: 1 }, { k: 'step', id: 3, t: 3, says: '', lines: ['set osc.freq 3'], after: 1 }], 4);
        const read = new Recipe();
        for (const note of readNotes([...lines, ...last, ...last]).notes) read.add(note);
        expect(read.at).toBe(3);
    });

    it('begin at the first note that says what the project was', () => {
        const steps = new Recipe();
        steps.add({ k: 'step', id: 1, t: 1, says: '', lines: ['set osc.freq 1'] });
        steps.add({ k: 'base', t: 0, lines: BASE });
        steps.add({ k: 'step', id: 1, t: 1, says: '', lines: ['set osc.freq 2'] });
        steps.add({ k: 'base', t: 0, lines: [] });
        expect(steps.steps).toHaveLength(1);
        expect(value(steps.now(), 'osc', 'freq')).toBe('2');
    });

    it('say which names they ever gave, at every level, whatever became of them', () => {
        const steps = recipe(['node a audio.gain'], ['node b audio.gain', 'song node c.split clip'], ['node box group.1', 'inside group.1 node d audio.gain', 'layout node b place x=1 y=1']);
        steps.add({ k: 'step', id: 4, t: 4, says: '', lines: ['del osc'] });
        steps.add({ k: 'off', ids: [1] });
        steps.add({ k: 'at', id: 1 });
        expect([...steps.names]).toEqual(expect.arrayContaining(['osc', 'a', 'b', 'c.split', 'box', 'group.1', 'group.1/d']));
        expect(steps.names.has('d')).toBe(false);
        steps.clear();
        expect(steps.names.size).toBe(0);
    });

    it('say what the project holds while undo goes back through them', () => {
        const steps = recipe(['set osc.freq 1'], ['set osc.freq 2'], ['set lp.cutoff 5'], ['set osc.freq 3']);
        // The third the app did by itself: it stays.
        expect(steps.undoing([1, 2, 4]).map((state) => [value(state, 'osc', 'freq'), value(state, 'lp', 'cutoff')])).toEqual([['1', '5'], ['2', '5'], ['3', '5']]);
        steps.add({ k: 'at', id: 2 });
        expect(steps.undoing([1, 2]).map((state) => value(state, 'lp', 'cutoff'))).toEqual(['800', '800']);
    });

    it('leave alone what hangs loose in the project as it is', () => {
        const is = stateOf('song node t track', 'song node m midi', 'song node c clip track="t" source="m"', 'song node lost clip track="gone" source="m"');
        const steps = new Recipe();
        steps.add({ k: 'base', t: 0, lines: linesOf(is) });
        expect(steps.now().song.nodes.has('lost')).toBe(false);
        expect(differs(is, withLoose(steps.now(), is))).toEqual([]);
        // What the steps take the track from goes all the same.
        steps.add({ k: 'step', id: 1, t: 1, says: '', lines: ['song del t'] });
        expect(differs(is, withLoose(steps.now(), is))).toEqual(['song del t', 'song del c']);
    });

    it('are near a moment that is kept, and few are, however long the line is', () => {
        const steps = recipe();
        for (let n = 1; n <= 20_000; n++) steps.add({ k: 'step', id: n, t: n, says: '', lines: [`set osc.freq ${n}`] });
        for (const n of [20_000, 1, 777, 19_999]) expect(value(steps.after(n), 'osc', 'freq')).toBe(`${n}`);
        expect((steps as unknown as { strand: { kept: Map<number, State> } }).strand.kept.size).toBeLessThanOrEqual(16);
    });

    it('are there from any moment on while the line grows', () => {
        const steps = recipe();
        for (let n = 1; n <= 5000; n++) {
            steps.add({ k: 'step', id: n, t: n, says: '', lines: [`set osc.freq ${n}`] });
            if (n % 500 === 24 || n % 1024 < 2) for (const at of [64, 65, 128, 192, n]) if (at <= n) expect(value(steps.after(at), 'osc', 'freq')).toBe(`${at}`);
        }
    });
});

/** A small sequence of numbers that is the same every time. */
const dice = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

describe('the difference between two states', () => {
    it('leads from any one to any other, also through many steps and back', () => {
        const roll = dice(7);
        const pick = <T>(from: readonly T[]) => from[Math.floor(roll() * from.length)]!;
        const ids = ['a', 'b', 'c', 'd', 'e'];
        const change = (state: State): State => {
            const next = fork(state);
            for (let n = 0; n < 4; n++) {
                const [id, other] = [pick(ids), pick(ids)];
                take(next, pick([
                    `node ${id} ${pick(['x.one', 'x.two'])} v=${Math.floor(roll() * 9)}`, `del ${id}`, `set ${id}.v ${Math.floor(roll() * 9)}`, `unset ${id}.v`, `kind ${id} x.three`,
                    `wire ${id}.out -> ${other}.in`, `unwire ${id}.in`, `layout node ${id} place x=${Math.floor(roll() * 99)} y=0`, `layout del ${id}`, `layout set ${id}.x ${Math.floor(roll() * 99)}`,
                    `song node ${id} mark at=${Math.floor(roll() * 99)}`, `song set ${id}.at ${Math.floor(roll() * 99)}`, `song del ${id}`,
                    `inside g.1 node ${id} x.one`, `inside g.1 del ${id}`, `inside g.1 in p${id} value number default=1 -> ${id}.v`, `inside g.1 remove in p${id}`,
                ]));
            }
            return next;
        };
        const states = [stateOf('node a x.one')];
        states[0]!.insides.set('g.1', { patch: docFromLines([]), layout: docFromLines([]), ports: new Map() });
        const steps = new Recipe();
        steps.add({ k: 'base', t: 0, lines: linesOf(states[0]!) });
        steps.add({ k: 'kind', kind: 'g.1', lines: insideLines('g.1', states[0]!.insides.get('g.1')!) });
        for (let n = 1; n < 400; n++) {
            states.push(change(states[n - 1]!));
            steps.add({ k: 'step', id: n, t: n, says: '', lines: differs(states[n - 1]!, states[n]!) });
        }
        for (const n of [399, 1, 200, 64, 65, 0, 128, 333]) same(steps.after(n), states[n]!);
        for (let n = 0; n < 200; n++) {
            const [from, to] = [pick(states), pick(states)];
            for (const asked of [true, false]) {
                const there = fork(from);
                for (const line of differs(from, to, asked)) take(there, line);
                same(there, to);
            }
        }
    });
});

describe('the versions kept before there were steps', () => {
    it('are steps under their names, and lead to the project as it was last', () => {
        const patch = (cutoff: number) => `node lp audio.lowpass cutoff=${cutoff}\n`;
        const text = JSON.stringify({ v: 1, versions: [
            { id: 'a', time: 1, why: 'open', summary: 'New', more: 0, name: 'First', patch: patch(1), layout: '', at: 0 },
            { id: 'x', time: 1.5, why: 'edit', summary: 'Broken', more: 0, patch: 'node lp', layout: '', at: 0 },
            { id: 'b', time: 2, why: 'edit', summary: 'Added Group', more: 0, name: 'Loud', patch: `${patch(2)}node g group.1\n`, layout: 'node lp place x=1 y=2\n', own: 'group.1\ngroup.1 node a audio.sine\ngroup.1 layout node a place x=0 y=0\n', at: 0 },
            { id: 'c', time: 3, why: 'edit', summary: 'Edited', more: 0, patch: patch(3), layout: '', song: 'node t track name="A"\n', at: 0 },
        ] });
        const steps = new Recipe();
        for (const note of readNotes(stepsFromVersions(text)).notes) steps.add(note);
        expect(steps.steps.map(({ says, name, t }) => [says, name, t])).toEqual([['Added Group', 'Loud', 2], ['Edited', undefined, 3]]);
        same(steps.now(), { ...stateOf(patch(3).trim(), 'song node t track name="A"'), insides: steps.now().insides });
        expect(steps.startName).toBe('First');
        expect(steps.after(1).insides.get('group.1')?.patch.nodes.has('a')).toBe(true);
        expect(stepsFromVersions('nonsense')).toEqual([]);
    });

    it('keep every name, also of two that are alike, past one that cannot be read', () => {
        const version = (time: number, name?: string) => ({ time, summary: 'Edited', ...(name ? { name } : {}), patch: 'node a audio.sine\n', layout: '' });
        const steps = new Recipe();
        for (const note of readNotes(stepsFromVersions(JSON.stringify({ v: 1, versions: [version(1), null, 7, version(2, 'Before'), version(3), version(4, 'After')] }))).notes) steps.add(note);
        expect(steps.steps.map(({ name, t }) => [name, t])).toEqual([['Before', 2], ['After', 4]]);
        expect(steps.startName).toBeUndefined();
    });
});
