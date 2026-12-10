/**
 * The door of the engine in a page, with a stand-in engine: what it passes
 * through, what it tells every client, what it refuses.
 */

import { describe, expect, it } from 'vitest';
import { TOLD_HZ, WATCH_HZ, WebHub, type Engine, type WebSound } from '../webDoor';

/** An engine that answers from a table and remembers what it was asked. */
function engine(answers: Record<string, string | (() => string)>): Engine & { asked: string[] } {
    const asked: string[] = [];
    return {
        asked,
        say(text) {
            asked.push(text);
            const answer = answers[text] ?? answers[text.split(' ')[0]!];
            if (answer === undefined) return `why not in the table: ${text}\nrefused`;
            return typeof answer === 'function' ? answer() : answer;
        },
    };
}

const SOUND: WebSound = { rate: 48000, running: true, latencyMs: 12.3, played: 4800 };

/** A client of a hub: what it heard, line by line. */
function client(hub: WebHub, word = 'w') {
    const heard: string[] = [];
    let closed = false;
    const door = hub.connect(
        (text) => heard.push(...text.split('\n')),
        () => (closed = true),
    );
    door.hear(`hello oj 1 ${word}`);
    return { heard, door, closed: () => closed, say: (line: string) => door.hear(line) };
}

describe('WebHub', () => {
    it('greets a client with the word and turns away one without it', () => {
        const hub = new WebHub(engine({}), 'w', () => SOUND);
        const good = client(hub);
        expect(good.heard).toEqual(['ok oj 1']);
        const bad = client(hub, 'guess');
        expect(bad.heard).toEqual(['refused']);
        expect(bad.closed()).toBe(true);
    });

    it('tells every client an op the engine took, and answers the asker with its undo', () => {
        const hub = new WebHub(engine({ set: 'undo set osc.level 0.4\nstamped x\nok' }), 'w', () => SOUND);
        const a = client(hub);
        const b = client(hub);
        a.say('set osc.level 0');
        expect(a.heard.slice(1)).toEqual(['op set osc.level 0', 'undo set osc.level 0.4', 'ok']);
        expect(b.heard.slice(1)).toEqual(['op set osc.level 0']);
    });

    it('tells a layout op as a layout line, and what a swap dropped as ops of their own', () => {
        const hub = new WebHub(
            engine({ 'layout node osc place x=1 y=2': 'undo del osc\nok', 'kind osc audio.sine': 'undo kind osc audio.saw\nop unset osc.cutoff\nok' }),
            'w',
            () => SOUND,
        );
        const a = client(hub);
        a.say('layout node osc place x=1 y=2');
        a.say('kind osc audio.sine');
        expect(a.heard.slice(1)).toEqual([
            'layout node osc place x=1 y=2',
            'undo del osc',
            'ok',
            'op kind osc audio.sine',
            'op unset osc.cutoff',
            'undo kind osc audio.saw',
            'ok',
        ]);
    });

    it('tells no one of an op the engine refused', () => {
        const hub = new WebHub(engine({ del: 'why no node x\nrefused' }), 'w', () => SOUND);
        const a = client(hub);
        const b = client(hub);
        a.say('del x');
        expect(a.heard.slice(1)).toEqual(['why no node x', 'refused']);
        expect(b.heard.slice(1)).toEqual([]);
    });

    it('marks every kind as shipped: a page holds only the kinds that came with it', () => {
        const hub = new WebHub(engine({ kinds: 'kind {"id":"audio.out","dir":null,"in":[],"out":[]}\nok' }), 'w', () => SOUND);
        const a = client(hub);
        a.say('kinds');
        expect(a.heard.slice(1)).toEqual(['kind {"id":"audio.out","dir":null,"in":[],"out":[],"shipped":true}', 'ok']);
    });

    it('refuses what it does not do, with a reason, and asks the engine nothing', () => {
        const fake = engine({});
        const hub = new WebHub(fake, 'w', () => SOUND);
        const a = client(hub);
        for (const line of ['song', 'devices', 'render 1 out.wav', 'sync', 'audio device "USB"', 'patch extra']) a.say(line);
        const refused = a.heard.filter((l) => l === 'refused');
        expect(refused).toHaveLength(6);
        expect(a.heard.filter((l) => l.startsWith('why ')).length).toBe(6);
        expect(fake.asked).toEqual([]);
    });

    it('says the page’s sound for audio, held while the page has not started it', () => {
        let sound = { ...SOUND, running: false };
        const hub = new WebHub(engine({}), 'w', () => sound);
        const a = client(hub);
        a.say('audio');
        expect(a.heard[1]).toMatch(/^audio device="This browser" rate=48000 .*latency_ms=12.3 played=4800 .*muted=yes$/);
        sound = SOUND;
        a.say('audio');
        expect(a.heard[3]).toMatch(/^audio device="This browser" .*muted=no$/);
    });

    it('mutes and unmutes the page, telling everyone', () => {
        const hub = new WebHub(engine({}), 'w', () => SOUND);
        const a = client(hub);
        const b = client(hub);
        a.say('audio mute');
        expect(hub.muted).toBe(true);
        expect(a.heard.slice(1)).toEqual(['audio muted', 'ok']);
        expect(b.heard.slice(1)).toEqual(['audio muted']);
        a.say('audio');
        expect(a.heard.at(-2)).toMatch(/muted=yes$/);
        a.say('audio unmute');
        expect(hub.muted).toBe(false);
        expect(b.heard.at(-1)).toBe('audio unmuted');
    });

    it('reads watched outputs again as time passes and tells only a change', () => {
        let value = '0.5';
        const hub = new WebHub(engine({ 'watch lfo.value': () => `value lfo.value ${value}\nok` }), 'w', () => SOUND);
        const a = client(hub);
        a.say('watch lfo.value');
        expect(a.heard.slice(1)).toEqual(['value lfo.value 0.5', 'ok']);
        hub.tick(48000 / WATCH_HZ, 48000);
        expect(a.heard).toHaveLength(3);
        value = '0.75';
        hub.tick(48000 / WATCH_HZ, 48000);
        expect(a.heard.at(-1)).toBe('value lfo.value 0.75');
        a.say('unwatch lfo.value');
        value = '1';
        hub.tick(48000 / WATCH_HZ, 48000);
        expect(a.heard.at(-1)).toBe('ok');
    });

    it('passes on what the running patch said', () => {
        const hub = new WebHub(engine({ told: 'print p hello\nfailed node x was silenced\nok' }), 'w', () => SOUND);
        const a = client(hub);
        hub.tick(48000 / TOLD_HZ, 48000);
        expect(a.heard.slice(1)).toEqual(['print p hello', 'failed node x was silenced']);
    });

    it('lets a client go on bye, and tells it nothing after', () => {
        const hub = new WebHub(engine({ set: 'undo unset a.b\nok' }), 'w', () => SOUND);
        const a = client(hub);
        const b = client(hub);
        a.say('bye');
        expect(a.closed()).toBe(true);
        b.say('set a.b 1');
        expect(a.heard).toEqual(['ok oj 1']);
    });
});
