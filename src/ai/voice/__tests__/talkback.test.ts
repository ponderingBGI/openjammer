/** What is said into a talkback, from the engine to the ask, with the engine played by a script. */

import { afterEach, expect, it, vi } from 'vitest';
import { _resetAsksForTests, useAskStore, type Ask } from '../../../store/askStore';
import { atRate, base64, language } from '../ear';
import { levelOf, useAccount } from '../../ask/account';
import { followOne, followThinking, type CallLine, type Take } from '../talkback';

afterEach(() => _resetAsksForTests());

/** An engine whose `said` is silence until somebody talks. */
function engine() {
    let frame = 0;
    let stream: number[] = [];
    let fetched = 0;
    let tell: (ref: string, value: string) => void = () => {};
    const fired: string[] = [];
    const poured: Array<[string, string | undefined]> = [];
    return {
        fired,
        poured,
        fetched: () => fetched,
        says: (samples: number[]) => (stream = [...stream, ...samples]),
        talking: (on: boolean) => tell('talk.talking', on ? '1' : '0'),
        calling: (on: boolean) => {
            tell('talk.calling', on ? '1' : '0');
            tell('talk.talking', on ? '1' : '0');
        },
        engine: {
            // Without a frame it is from now on, as the engine has it.
            tap: async (_: string, since = stream.length) => {
                fetched++;
                const samples = new Float32Array(stream.slice(since));
                frame = since;
                return { frame, rate: 48_000, channels: 1, samples };
            },
            on: ((_: string, listener: typeof tell) => ((tell = listener), () => {})) as never,
            pour: async (ref: string, sound?: string) => (poured.push([ref, sound]), { rate: 48_000, waits: 0 }),
            fire: async (ref: string) => (fired.push(ref), { ok: true, lines: [], reasons: [] }),
            values: new Map<string, string>(),
        },
    };
}
const voice = (seconds: number) => Array.from({ length: seconds * 48_000 }, (_, i) => 0.3 * Math.sin(i / 20) + 0.001);

it('hands over all that was said and none of the silence before, and says how it went', async () => {
    const from = engine();
    from.says(Array(20_000).fill(0) as number[]);
    const takes: Take[] = [];
    const live: number[] = [];
    const ears = () => ({ hear: (sound: Float32Array) => void live.push(sound.length), stop: async () => 'louder' });
    const ask = (phase: Ask['phase']) => useAskStore.setState({ asks: [{ id: 7, phase, words: '', text: '', touched: [], changed: false }] });
    const stop = followOne('talk', from.engine, (take) => {
        ask('hearing');
        takes.push(take);
        return 7;
    }, ears);
    await new Promise((resolve) => setTimeout(resolve, 5));
    from.talking(true);
    from.says(voice(0.5));
    await new Promise((resolve) => setTimeout(resolve, 80));
    from.says(voice(0.5));
    from.talking(false);
    await vi.waitFor(() => expect(takes).toHaveLength(1));
    expect(takes[0]!.sound.length).toBe(16_000);
    expect(live.reduce((a, b) => a + b, 0)).toBe(48_000);
    expect(await takes[0]!.words).toBe('louder');
    expect(from.fired).toEqual([]);
    ask('working');
    ask('working');
    expect(from.fired).toEqual(['talk.heard']);
    ask('done');
    expect(from.fired).toEqual(['talk.heard', 'talk.done']);
    stop();
});

it('asks the engine for nothing while nobody talks: each time the sound waits for it', async () => {
    const from = engine();
    const stop = followOne('talk', from.engine, () => null);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(from.fetched()).toBe(0);
    from.talking(true);
    await vi.waitFor(() => expect(from.fetched()).toBeGreaterThan(1));
    from.talking(false);
    await vi.waitFor(() => expect(from.fired).toEqual(['talk.failed']));
    const then = from.fetched();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(from.fetched()).toBe(then);
    stop();
});

it('takes a press by mistake for nothing said', async () => {
    const from = engine();
    const onTake = vi.fn(() => null);
    const stop = followOne('talk', from.engine, onTake, () => null);
    from.talking(true);
    from.says(voice(0.1));
    await new Promise((resolve) => setTimeout(resolve, 80));
    from.talking(false);
    await vi.waitFor(() => expect(from.fired).toEqual(['talk.failed']));
    expect(onTake).not.toHaveBeenCalled();
    stop();
});

it('brings a sound to another rate as it is', () => {
    const slow = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 40));
    const down = atRate(slow, 48_000, 16_000);
    expect(down.length).toBe(160);
    expect(down[50]).toBeCloseTo(Math.sin(151 / 40), 2);
    const up = atRate(down, 16_000, 48_000);
    expect(up[150]).toBeCloseTo(slow[151]!, 1);
});

it('names the language of the person as Claude Code is told it', () => {
    expect([language('de-DE'), language('en-US'), language('fr')]).toEqual(['german', 'english', 'french']);
});

it('has the assistant hear all that is said in a call, and what it says is heard in the node', async () => {
    const from = engine();
    const takes: Take[] = [];
    const heard: number[] = [];
    let line: CallLine | undefined;
    let stopped = 0;
    const mutes: boolean[] = [];
    const stop = followOne('talk', from.engine, (take) => takes.push(take), () => null, (on) => {
        line = on;
        return { hear: (sound) => void heard.push(sound.length), stop: () => stopped++, lost: () => {}, mute: (on) => mutes.push(on) };
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    from.calling(true);
    await vi.waitFor(() => expect(line?.rate).toBe(48_000));
    line!.onUp();
    expect(from.fired).toEqual(['talk.heard']);
    from.says(voice(0.5));
    await vi.waitFor(() => expect(heard.reduce((a, b) => a + b, 0)).toBe(24_000));
    line!.onVoice('AAAAAA==');
    expect(from.poured.at(-1)).toEqual(['talk.voice', 'AAAAAA==']);

    // Pressed again it only does not hear them: it goes on, and is heard.
    from.calling(false);
    expect(mutes).toEqual([true]);
    const before = heard.length;
    from.says(voice(0.2));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect([stopped, heard.length]).toEqual([0, before]);
    line!.onVoice('AAAAAA==');
    expect(from.poured.at(-1)).toEqual(['talk.voice', 'AAAAAA==']);
    from.calling(true);
    from.says(voice(0.2));
    await vi.waitFor(() => expect(heard.length).toBeGreaterThan(before));

    line!.hangUp();
    expect(stopped).toBe(1);
    expect(from.fired.at(-1)).toBe('talk.ended');
    from.calling(false);
    await vi.waitFor(() => expect(from.poured.at(-1)).toEqual(['talk.voice', 'stop']));
    // What was said in it is no ask of its own.
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(takes).toEqual([]);

    // The other side ends the next one: the node hears of it.
    from.calling(true);
    await vi.waitFor(() => expect(from.poured.at(-1)).toEqual(['talk.voice', undefined]));
    await Promise.resolve();
    line!.onEnd();
    expect(from.fired.slice(-2)).toEqual(['talk.ended', 'talk.failed']);
    stop();
});

it('does not hear its own voice in a room without headphones', async () => {
    for (const aloud of [true, false]) {
        const from = engine();
        let most = 0;
        let pieces = 0;
        let line: CallLine;
        const stop = followOne('talk', from.engine, () => null, () => null, (given) => {
            line = given;
            return { hear: (sound) => void (sound.length && (pieces++, (most = Math.max(most, ...sound)))), stop: () => {}, lost: () => {}, mute: () => {} };
        }, () => aloud);
        await new Promise((resolve) => setTimeout(resolve, 5));
        from.calling(true);
        await vi.waitFor(() => expect(line).toBeDefined());
        line!.onVoice(base64(new Uint8Array(new Float32Array(24_000).fill(0.2).buffer)));
        from.says(voice(0.2));
        await vi.waitFor(() => expect(pieces).toBeGreaterThan(0));
        expect(most > 0.1).toBe(!aloud);
        // They speak: what it still had to say is dropped, and so it hears them.
        line!.onHush();
        from.says(voice(0.2));
        await vi.waitFor(() => expect(most).toBeGreaterThan(0.1));
        stop();
    }
});

it('thinks as long as a knob on it says, once that rests, and not as it stood before it was turned', async () => {
    let tell: (ref: string, value: string) => void = () => {};
    // Antigravity's one model has four levels.
    const account = { service: 'antigravity' as const, key: '', model: 'gemini-4-neon' };
    useAccount.setState({ account });
    const level = () => levelOf(useAccount.getState().account!);
    const rested = () => new Promise((resolve) => setTimeout(resolve, 280));
    const first = level();
    const stop = followThinking('talk', { on: ((_: string, listener: typeof tell) => ((tell = listener), () => {})) as never });
    tell('talk.thinks', '1');
    await rested();
    expect(level()).toBe(first);
    tell('talk.thinks', '0.7');
    tell('talk.thinks', '0.6');
    expect(level()).toBe(first);
    await rested();
    expect(level()).toBe('high');
    tell('other.thinks', '1');
    tell('talk.thinks', '0');
    await rested();
    expect(level()).toBe('low');
    stop();
    useAccount.setState({ account: null });
});
