import { afterEach, describe, expect, it, vi } from 'vitest';
import { _resetAsksForTests, useAskStore } from '../../../store/askStore';
import { RATE } from '../ear';
import type { Take } from '../talkback';
import { aloud, talkInTurns, type WordedLine } from '../turns';

const AT = 48_000;
const tone = (seconds: number, level: number) => Float32Array.from({ length: Math.round(seconds * AT) }, (_, i) => (i % 100 < 50 ? level : -level));

afterEach(_resetAsksForTests);

function room(spoken: string[] = [], phase: 'working' | 'hearing' = 'working') {
    const heard: string[] = [];
    const takes: Take[] = [];
    const read: string[] = [];
    const line: WordedLine = {
        rate: AT,
        onUp: () => heard.push('up'),
        onVoice: () => heard.at(-1) !== 'voice' && heard.push('voice'),
        onHush: () => heard.push('hush'),
        signal: (what) => heard.push(what),
        onEnd: () => {},
        press: () => {},
        hangUp: () => {},
        onWords: (who, words) => {
            read.push(`${who}: ${words}`);
            // As in the app: what is read is kept where the asks are.
            useAskStore.setState(({ asks }) => ({ asks: [...asks] }));
        },
    };
    const call = talkInTurns(
        line,
        (take) => {
            takes.push(take);
            const id = takes.length;
            useAskStore.setState({ asks: [{ id, phase, words: 'x', text: '', touched: [], changed: false } as never] });
            return id;
        },
        { ears: () => null, ready: async () => true, speak: async (words) => (spoken.push(words), { sound: new Float32Array(4410).fill(0.2), rate: 44_100 }) },
    );
    /** In pieces, as they come from the engine. */
    const hear = (sound: Float32Array) => {
        for (let at = 0; at < sound.length; at += 2880) call.hear(sound.subarray(at, at + 2880), AT);
    };
    const settle = (change: object) => useAskStore.setState(({ asks }) => ({ asks: asks.map((ask) => ({ ...ask, ...change })) }));
    return { heard, takes, call, hear, settle, spoken, read };
}

describe('talking in turns', () => {
    it('shows the words of a command by its name, which is done before anybody works on it', async () => {
        const { takes, hear, settle, read } = room([], 'hearing');
        hear(tone(0.5, 0.2));
        hear(tone(1, 0));
        await vi.waitFor(() => expect(takes).toHaveLength(1));
        settle({ phase: 'done', words: 'add reverb', text: 'Add Reverb' });
        await vi.waitFor(() => expect(read.at(-1)).toBe('it: Add Reverb'));
        expect(read.at(-2)).toBe('they: add reverb');
    });

    it('takes what was said once they pause, and says the answer aloud', async () => {
        const { heard, takes, hear, settle, spoken, read } = room();
        hear(tone(1, 0.001));
        hear(tone(1.2, 0.1));
        expect(takes).toHaveLength(0);
        // Between two words is no pause.
        hear(tone(0.4, 0.001));
        hear(tone(0.5, 0.1));
        expect(takes).toHaveLength(0);
        hear(tone(1, 0.001));
        expect(takes).toHaveLength(1);
        // All of it, with a little from before and the pause after.
        expect(takes[0]!.sound.length / RATE).toBeGreaterThan(2.8);
        expect(takes[0]!.sound.length / RATE).toBeLessThan(3.3);
        settle({ phase: 'done', text: 'Darker now.' });
        await vi.waitFor(() => expect(heard.at(-1)).toBe('voice'));
        expect(spoken).toEqual(['Darker now.']);
        expect(heard).toEqual(['up', 'hush', 'heard', 'voice']);
        expect(read).toEqual(['they: …', 'they: x', 'it: Darker now.']);
    });

    it('tells once what was heard, however often the asks change meanwhile', async () => {
        const { hear, settle, read, heard } = room();
        useAskStore.setState({ asks: [] });
        hear(tone(1, 0.1));
        hear(tone(1, 0.001));
        settle({ phase: 'hearing' });
        settle({ phase: 'working', words: 'make it darker' });
        settle({ doing: 'edit' });
        expect(read.filter((one) => one.startsWith('they: ') && !one.endsWith('…'))).toHaveLength(1);
        expect(heard.filter((one) => one === 'heard')).toHaveLength(1);
    });

    it('does not answer over somebody who speaks again', async () => {
        const { heard, hear, settle, spoken } = room();
        hear(tone(1, 0.1));
        hear(tone(1, 0.001));
        hear(tone(0.5, 0.1));
        settle({ phase: 'done', text: 'Darker now.' });
        await vi.waitFor(() => expect(heard.at(-1)).toBe('done'));
        expect(spoken).toEqual([]);
    });

    it('hears nobody in a room that hums, and nobody after it ended', () => {
        const { takes, call, hear } = room();
        hear(tone(0.08, 0.2));
        for (let i = 0; i < 4; i++) hear(tone(1, 0.009));
        expect(takes).toHaveLength(0);
        call.stop();
        hear(tone(1, 0.1));
        hear(tone(1, 0.001));
        expect(takes).toHaveLength(0);
    });

    it('says no more of a long answer than its first sentences', () => {
        expect(aloud('Done.\nIt is darker.')).toBe('Done. It is darker.');
        expect(aloud(`The filter is at 300 Hz now, which is a lot darker. ${'and so on '.repeat(60)}`)).toBe('The filter is at 300 Hz now, which is a lot darker.');
    });
});
