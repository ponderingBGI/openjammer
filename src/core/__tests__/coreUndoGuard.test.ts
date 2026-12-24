/**
 * The undo guard's notes (`coreUndoGuard.ts`): what an edit's lines are
 * noted as, line by line, and what another page's change between two
 * answers does to an undo. The documents here are built by hand; the
 * guard on a served patch is covered through `coreGraph`.
 */

import { describe, expect, it } from 'vitest';
import { changedSince, expects, noteTaken, type GuardModel } from '../coreUndoGuard';
import { docFromLines, type CoreDoc } from '../protocol';

/** A document whose nodes count how often all of them are gone through. */
function counted(doc: CoreDoc): { doc: CoreDoc; walks: () => number } {
    let walks = 0;
    class Counting<K, V> extends Map<K, V> {
        override [Symbol.iterator]() {
            walks++;
            return super[Symbol.iterator]();
        }
        override entries() {
            walks++;
            return super.entries();
        }
        override values() {
            walks++;
            return super.values();
        }
    }
    const nodes = new Counting(doc.nodes);
    return { doc: { ...doc, nodes } as CoreDoc, walks: () => walks };
}

function model(patch: CoreDoc, song?: CoreDoc): GuardModel {
    return {
        patch,
        layout: docFromLines([]),
        ...(song ? { song } : {}),
        insides: new Map(),
        kinds: new Map(),
        told: () => ({ total: 0, others: 0 }),
        readUpTo: () => ({ total: 0, others: 0 }),
    };
}

describe('noting what an edit leaves', () => {
    it('says whether a step still expects what an input held', () => {
        const patch = docFromLines(['node synth plugin state=blob:one']);
        const value = new Map<string, string>();
        noteTaken(model(patch), value, 'set synth.state blob:one', []);
        const whole = new Map<string, string>();
        noteTaken(model(patch), whole, 'node synth plugin state=blob:one', []);
        for (const noted of [value, whole]) {
            expect(expects(noted, 'set synth.state blob:three', 'blob:one')).toBe(true);
            expect(expects(noted, 'set synth.state blob:three', 'blob:two')).toBe(false);
            expect(expects(noted, 'set synth.state blob:three', undefined)).toBe(false);
            // It says nothing of another node.
            expect(expects(noted, 'set drums.state blob:three', 'blob:two')).toBe(true);
        }
    });

    it('noting each of many song nodes does not go through the whole song for each', () => {
        const count = 200;
        const lines: string[] = [];
        const song = counted(docFromLines([]));
        const noted = new Map<string, string>();
        for (let i = 0; i < count; i++) {
            const line = `node n${i} note of="riff" at=${i * 10} len=10 key=60 vel=100`;
            lines.push(line);
            // The engine has taken it: the song holds it now.
            song.doc.nodes.set(`n${i}`, docFromLines([line]).nodes.get(`n${i}`)!);
            noteTaken(model(docFromLines([]), song.doc), noted, `song ${line}`, [`song del n${i}`]);
        }
        expect(noted.size).toBe(count);
        // Read node by node: never the whole song once per note.
        expect(song.walks()).toBeLessThan(count);
        expect(changedSince(model(docFromLines([]), song.doc), noted)).toBeNull();
    });

    it('a node noted earlier and changed by another page before a later line is still seen as changed', () => {
        const song = docFromLines(['node a note at=0 key=60', 'node b note at=10 key=62']);
        const noted = new Map<string, string>();
        noteTaken(model(docFromLines([]), docFromLines(['node a note at=0 key=60'])), noted, 'song node a note at=0 key=60', ['song del a']);
        // Another page moves a's key; then this page's next line, b, is answered.
        song.nodes.get('a')!.sets.set('key', '64');
        noteTaken(model(docFromLines([]), song), noted, 'song node b note at=10 key=62', ['song del b']);
        expect(changedSince(model(docFromLines([]), song), noted)?.thing).toContain('a');
    });

    it('a wire taken from a node noted earlier changes what that node is noted as', () => {
        const before = docFromLines(['node osc audio.sine', 'node out audio.out', 'wire osc.audio -> out.audio']);
        const noted = new Map<string, string>();
        noteTaken(model(before), noted, 'node osc audio.sine', ['del osc']);
        const after = docFromLines(['node osc audio.sine', 'node out audio.out']);
        noteTaken(model(after), noted, 'unwire out.audio', ['wire osc.audio -> out.audio']);
        // This page took the wire away itself: undo may go ahead.
        expect(changedSince(model(after), noted)).toBeNull();
    });
});
