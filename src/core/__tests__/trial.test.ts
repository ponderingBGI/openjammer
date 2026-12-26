import { afterEach, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import { patchAfter } from '../joins';
import { docFromLines, type Kind } from '../protocol';
import { canTry, heardOn, isEffect, leaveTrial, triesKey, tryKind, useTrial } from '../trial';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const engine = (ok = true) => {
    const said: string[] = [];
    return { said, kinds: KINDS, request: async (line: string) => { said.push(line); return { ok, lines: [] } as never; } };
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

it('has a plugin play one of its own sounds, and then another', async () => {
    const one = engine();
    await tryKind(one, 'clap.surge', { sound: { file: '/a b/Deep.fxp', key: '' } });
    await tryKind(one, 'clap.surge', { sound: { file: '/a b/Dark.fxp', key: '2' } });
    expect(one.said.map((line) => line.replace(/level=\S+ /, ''))).toEqual(['trial clap.surge sound "/a b/Deep.fxp" ""', 'trial clap.surge sound "/a b/Dark.fxp" "2"']);
    expect(useTrial.getState().kind).toBe('clap.surge /a b/Dark.fxp 2');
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
    expect(canTry(kind('clap.surge', { plugin: { instrument: true, installed: true } }))).toBe(true);
    expect(canTry(kind('clap.vital', { plugin: { instrument: true, installed: false } }))).toBe(false);
    expect(canTry(undefined)).toBe(false);
});

const model = (...lines: string[]) => ({ kinds: KINDS, patch: patchAfter(docFromLines([]), lines), layout: docFromLines([]) });

it('hears an effect on what the keys play, as it is set, or on the instrument that is chosen', async () => {
    const song = model('node keys keys.in', 'node lane timeline.track', 'node bass audio.voice decay=0.2', 'node lead audio.pluck', 'node room audio.reverb', 'wire keys.notes -> lane.input', 'wire lane.notes -> bass.notes', 'wire bass.audio -> room.audio');
    expect(heardOn(song, undefined)).toEqual({ kind: 'audio.voice', sets: ['decay=0.2'] });
    expect(heardOn(song, 'room').kind).toBe('audio.voice');
    expect(heardOn(song, 'lead').kind).toBe('audio.pluck');
    expect(heardOn(model('node a audio.voice', 'node b audio.pluck'), undefined).kind).toBe('audio.pluck');
    expect(heardOn(model(), undefined).kind).toBe('instrument.electric-piano');
    const one = engine();
    await tryKind(one, 'audio.reverb', { on: heardOn(song, undefined) });
    expect(one.said[0]).toMatch(/^trial audio\.voice level=\S+ decay=0\.2 through audio\.reverb$/);
    expect(useTrial.getState()).toEqual({ kind: 'audio.reverb', pads: false });
});

it('knows an effect from what makes a sound and from what does something else', () => {
    expect(['audio.reverb', 'audio.delay', 'audio.voice', 'audio.in', 'note.arp', 'audio.out'].filter((id) => isEffect(KINDS.get(id)))).toEqual(['audio.reverb', 'audio.delay']);
});
