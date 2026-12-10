/**
 * Y1 — undo history on the core says what it will take back. A core entry's
 * verbs are the engine's own lines, and its inverse the lines that undo them,
 * so a deleted node is still named.
 */

import { describe, expect, it } from 'vitest';
import { describeHistoryEntry } from '../historyPhrase';
import type { HistoryEntry } from '../../store/historyStore';

const core = (label: string, done: string[], undo: string[] = []): HistoryEntry => ({
    verbs: [{ domain: 'core', verb: { lines: done } }],
    inverse: [{ domain: 'core', verb: { lines: undo } }],
    label,
    scope: 'graph',
});

const names: Record<string, string> = { osc: 'Oscillator', out: 'Speaker', gain: 'Gain' };
const lookup = (id: string) => names[id];
const say = (entry: HistoryEntry) => describeHistoryEntry(entry, lookup);

describe('history phrases on the core', () => {
    it('names an added node, wired or not', () => {
        expect(say(core('Add Oscillator', ['node osc audio.sine freq=440', 'layout node osc place x=1 y=2'], ['del osc']))).toEqual({ name: 'Add Oscillator', done: 'Added Oscillator' });
        expect(say(core('Add Delay', ['node d audio.delay', 'wire osc.audio -> d.audio'], ['del d'])).done).toBe('Added Delay, wired');
        // A kind added by its id is said by its last word.
        expect(say(core('Add audio.delay', ['node d audio.delay'], ['del d'])).name).toBe('Add Delay');
    });

    it('names a deleted node from the line that would bring it back', () => {
        expect(say(core('Delete', ['del verb'], ['node verb audio.reverb size=0.5']))).toEqual({ name: 'Delete Reverb', done: 'Deleted Reverb' });
        expect(say(core('Delete', ['del a', 'del b'], ['node a ctl.lfo', 'node b ctl.lfo'])).name).toBe('Delete 2 nodes');
    });

    it('names both ends of a cable, and counts cables taken away', () => {
        expect(say(core('Connect', ['wire osc.audio -> out.audio'], ['unwire out.audio']))).toEqual({ name: 'Connect Oscillator to Speaker', done: 'Connected Oscillator to Speaker' });
        expect(say(core('Disconnect', ['unwire out.audio', 'unwire gain.audio'])).done).toBe('Disconnected 2 cables');
    });

    it('names a value turned on one node', () => {
        expect(say(core('Set value', ['set gain.gain 0.5'], ['set gain.gain 0.25']))).toEqual({ name: 'Change Gain gain', done: 'Changed Gain gain' });
        expect(say(core('Edit patch', ['set osc.freq 220', 'set osc.freq 330'])).name).toBe('Change Oscillator freq');
    });

    it('names a move, inside a group too', () => {
        expect(say(core('Move', ['layout node osc place x=10 y=10'])).done).toBe('Moved Oscillator');
        expect(say(core('Move', ['inside synth layout node osc place x=1 y=1', 'inside synth layout node gain place x=1 y=1'])).done).toBe('Moved 2 nodes');
    });

    it('never names a node inside a group after a root node with the same local id', () => {
        // The patch's own `osc` is the Oscillator card; `osc` inside the group is another node.
        expect(say(core('Set value', ['inside synth set osc.freq 220'], ['inside synth set osc.freq 110']))).toEqual({ name: 'Change osc freq', done: 'Changed osc freq' });
        expect(say(core('Delete', ['inside synth del osc'], ['inside synth node osc audio.square']))).toEqual({ name: 'Delete Square', done: 'Deleted Square' });
        // The root edit keeps the card's name.
        expect(say(core('Set value', ['set osc.freq 220'], ['set osc.freq 110'])).done).toBe('Changed Oscillator freq');
    });

    it('keeps a label that says more than the lines, in both grammars', () => {
        expect(say(core('Group', ['group synth s', 'layout node s place x=0 y=0']))).toEqual({ name: 'Group', done: 'Grouped' });
        expect(say(core('Insert audio.delay', ['node d audio.delay', 'unwire out.audio', 'wire osc.audio -> d.audio']))).toEqual({ name: 'Insert Delay', done: 'Inserted Delay' });
        expect(say(core('Bind control', ['set keys.map "k1=cc 1"'])).done).toBe('Bound control');
        // Nothing the lines explain, and only a generic label: still a sentence.
        expect(say(core('Edit patch', ['node a ctl.lfo', 'del b'], []))).toEqual({ name: 'Edit patch', done: 'Edited the patch' });
    });
});
