import { afterEach, expect, it } from 'vitest';
import { canTry, leaveTrial, triesKey, tryKind, useTrial } from '../trial';
import type { Kind } from '../protocol';

const engine = (ok = true) => {
    const said: string[] = [];
    return { said, request: async (line: string) => { said.push(line); return { ok, lines: [] } as never; } };
};
afterEach(() => leaveTrial(engine()));

it('puts what is looked at under the keys, once, and gives them back', async () => {
    const one = engine();
    await tryKind(one, 'instrument.trumpet');
    await tryKind(one, 'instrument.trumpet');
    expect(useTrial.getState().kind).toBe('instrument.trumpet');
    await tryKind(one, 'instrument.drums');
    leaveTrial(one);
    leaveTrial(one);
    expect(useTrial.getState().kind).toBeNull();
    expect(one.said.map((line) => line.split(' ').filter((word) => !word.startsWith('level=')).slice(0, 3).join(' ')))
        .toEqual([expect.stringMatching(/^trial instrument\.trumpet/), expect.stringMatching(/^trial instrument\.drums pads/), 'trial off']);
});

it('says nothing is under the keys when it was left before it was ready, and where the engine knows no trial', async () => {
    const one = engine();
    const coming = tryKind(one, 'instrument.trumpet');
    leaveTrial(one);
    await coming;
    expect(useTrial.getState().kind).toBeNull();
    expect(one.said.at(-1)).toBe('trial off');
    await tryKind(engine(false), 'instrument.flute');
    expect(useTrial.getState().kind).toBeNull();
});

it('takes the keys, and the pads for a kit alone', async () => {
    const struck = (channel: number, raw = 100) => triesKey({ what: 'note', number: 60, channel, value: raw / 127, raw });
    expect(struck(1)).toBe(false);
    await tryKind(engine(), 'instrument.trumpet');
    expect([struck(1), struck(1, 0), struck(10)]).toEqual([true, false, false]);
    await tryKind(engine(), 'instrument.drums');
    expect(struck(10)).toBe(true);
});

it('is for what makes a sound of its own from keys', () => {
    const port = (name: string, type: string) => ({ name, type, flow: name === 'notes' ? 'event' : 'stream' });
    const kind = (id: string, more = {}) => ({ id, in: [port('notes', 'note')], out: [port('audio', 'audio')], ...more }) as unknown as Kind;
    expect(canTry(kind('instrument.trumpet'))).toBe(true);
    expect(canTry(kind('audio.sampler'))).toBe(false);
    expect(canTry(kind('clap.surge', { plugin: { instrument: true } }))).toBe(false);
    expect(canTry(undefined)).toBe(false);
});
