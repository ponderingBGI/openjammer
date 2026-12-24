/**
 * The door of the engine in a page, with a stand-in engine: what it passes
 * through, what it tells every client, what it refuses.
 */

import { describe, expect, it } from 'vitest';
import { READ_ONLY, RECORDING, TOLD_HZ, WATCH_HZ, WebHub, snapshotOf, type Engine, type WebSound } from '../webDoor';
import type { Addon } from '../../protocol';
import type { BlobAnswer, BlobContext } from '../webBlobs';
import type { Stamped } from '../webLog';

/** An engine that answers from a table and remembers what it was asked. */
function engine(answers: Record<string, string | (() => string)>): Engine & { asked: string[] } {
    const asked: string[] = [];
    return {
        asked,
        say(text) {
            asked.push(text);
            const answer = answers[text] ?? answers[text.split(/\s/)[0]!];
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

    it("says how long ago a stretch a speaker played ended, in the engine's own frames", () => {
        const hub = new WebHub(engine({ time: 'time 144000 144000 48000\nok', made: 'ok' }), 'w', () => SOUND);
        const a = client(hub);
        const [hash, sound] = ['a'.repeat(64), { node: 'out', seconds: 4 }];
        hub.made({ ...sound, hash, past: { name: '2-bars', number: 1, until: 96_000, keep: 2 } });
        hub.made({ ...sound, hash, past: { name: 'phrase', number: 2, until: 120_000 } });
        hub.made({ node: 'rec', seconds: 1, hash });
        expect(a.heard.slice(1)).toEqual([`recorded out blob:${hash}:2-bars.wav 4.000 past=1 ended=1.000 keep=2`, `recorded out blob:${hash}:phrase.wav 4.000 past=2 ended=0.500`, `recorded rec blob:${hash}:rec.wav 1.000`]);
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

    it('refuses a request with a carriage return inside it, which the log could not keep, and takes one ending in one', () => {
        const kept: Stamped[] = [];
        const table = engine({ song: 'ok', set: 'undo set osc.level 0.4\nstamped 1@p set osc.level 0\nok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const a = client(hub);
        const b = client(hub);
        a.say('song node\rbass track');
        expect(a.heard.slice(1)).toEqual(['why a request is one line, with no carriage return inside it', 'refused']);
        expect(b.heard.slice(1)).toEqual([]);
        expect(table.asked).toEqual([]);
        expect(kept).toEqual([]);
        a.say('set osc.level 0\r');
        expect(kept).toEqual([{ patch: ['1@p set osc.level 0'], layout: [] }]);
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

    it('keeps which add-ons are on in the browser, as a served engine keeps them in its file', () => {
        const addon = (id: string, more: Partial<Addon>): Addon => ({ id, title: id, says: id, on: false, start: false, stays: false, desktop: false, kinds: [], plugins: [], surface: null, opens: [], needs: [], ...more });
        const all = [addon('core', { stays: true, on: true, kinds: ['audio.out'] }), addon('clap', { desktop: true }), addon('samples', { start: true, on: true }), addon('synths', {})];
        let kept = 'add from-a-newer-page\n';
        const kinds = 'kind {"id":"audio.out","dir":null,"in":[],"out":[]}\nkind {"id":"x.y","dir":null,"in":[],"out":[]}\nok';
        const hub = new WebHub(engine({ kinds }), 'w', () => SOUND, { addons: { all, get: () => kept, set: (text) => (kept = text) } });
        const a = client(hub);
        const b = client(hub);
        const ask = (line: string) => {
            const from = a.heard.length;
            a.say(line);
            return a.heard.slice(from);
        };
        const on = () =>
            ask('addons')
                .filter((l) => l.startsWith('addon '))
                .map((l) => JSON.parse(l.slice('addon '.length)) as Addon)
                .filter((x) => x.on)
                .map((x) => x.id);
        expect(on()).toEqual(['core', 'samples']);
        expect(ask('addons').slice(-3)).toEqual([`addon ${JSON.stringify(all[3])}`, 'always no', 'ok']);
        expect(ask('addon add synths')).toEqual(['addons changed', 'ok']);
        expect(ask('addon remove samples')).toEqual(['addons changed', 'ok']);
        expect(ask('addon always on')).toEqual(['addons changed', 'ok']);
        expect(on()).toEqual(['core', 'synths']);
        expect(ask('addons').slice(-2)).toEqual(['always yes', 'ok']);
        expect(kept).toBe('add from-a-newer-page\nadd synths\nremove samples\nalways\n');
        // What is so already is ok, and nobody hears of it.
        for (const same of ['addon add synths', 'addon remove clap', 'addon always on']) expect(ask(same)).toEqual(['ok']);
        expect(ask('addon add clap')).toEqual(['why this add-on needs the desktop app', 'refused']);
        for (const bad of ['addon add nope', 'addon remove core', 'addon add', 'addon', 'addon always maybe']) expect(ask(bad).at(-1)).toBe('refused');
        expect(b.heard.slice(1)).toEqual(['addons changed', 'addons changed', 'addons changed']);
        // Changed in another tab.
        hub.addonsChanged();
        expect(b.heard.at(-1)).toBe('addons changed');
        expect(ask('kinds')).toEqual(['kind {"id":"audio.out","dir":null,"in":[],"out":[],"shipped":true,"addon":"core"}', 'kind {"id":"x.y","dir":null,"in":[],"out":[],"shipped":true}', 'ok']);
    });

    it('plays notes and fires triggers, in a tab that only reads too', () => {
        const fake = engine({ 'note kit on 36 0.9': 'ok', 'fire loop.record': 'ok' });
        const hub = new WebHub(fake, 'w', () => SOUND);
        const a = client(hub);
        a.say('note kit on 36 0.9');
        a.say('fire loop.record');
        expect(fake.asked).toEqual(['note kit on 36 0.9', 'fire loop.record']);
        expect(a.heard.slice(1)).toEqual(['ok', 'ok']);
    });

    it('refuses what it does not do, with a reason, and asks the engine nothing', () => {
        const fake = engine({});
        const hub = new WebHub(fake, 'w', () => SOUND);
        const a = client(hub);
        for (const line of ['song load', 'devices extra', 'render 1 out.wav', 'sync', 'audio device "USB"', 'patch extra']) a.say(line);
        const refused = a.heard.filter((l) => l === 'refused');
        expect(refused).toHaveLength(6);
        expect(a.heard.filter((l) => l.startsWith('why ')).length).toBe(6);
        expect(fake.asked).toEqual([]);
    });

    it('answers pixels as a served engine does: the picture made smaller by leaving pixels out, in base64', () => {
        // A 7x4 picture whose every pixel says where it is: x, y, x+y, 255.
        const picture = (width: number, height: number) =>
            Uint8Array.from({ length: width * height * 4 }, (_, i) => {
                const at = Math.floor(i / 4);
                return [at % width, Math.floor(at / width), (at % width) + Math.floor(at / width), 255][i % 4]!;
            });
        let held = picture(7, 4);
        let size = '7x4';
        const fake = engine({ 'pixels gen.picture': () => `pixels gen.picture ${size}\nok`, 'pixels saw.audio': "why saw.audio has the type 'audio', not picture\nrefused" });
        const hub = new WebHub({ ...fake, pixels: () => held }, 'w', () => SOUND);
        const a = client(hub);
        const b64 = (pixels: number[][]) => Buffer.from(pixels.flat()).toString('base64');
        // Longest side 3: one pixel in every 3 (7 / 3 up), from the top left: x 0, 3, 6 and y 0, 3.
        a.say('pixels gen.picture 3');
        const three = [[0, 0, 0, 255], [3, 0, 3, 255], [6, 0, 6, 255], [0, 3, 3, 255], [3, 3, 6, 255], [6, 3, 9, 255]];
        expect(a.heard.slice(1)).toEqual([`pixels gen.picture 3x2 ${b64(three)}`, 'ok']);
        // No side: 256 at most, so the whole of it, as it is.
        a.heard.length = 1;
        a.say('pixels gen.picture');
        expect(a.heard.slice(1)).toEqual([`pixels gen.picture 7x4 ${Buffer.from(held).toString('base64')}`, 'ok']);
        // One whose length is no multiple of three, and a side of 1: its first pixel.
        a.heard.length = 1;
        held = picture(5, 1);
        size = '5x1';
        a.say('pixels gen.picture 1');
        expect(a.heard.slice(1)).toEqual([`pixels gen.picture 1x1 ${b64([[0, 0, 0, 255]])}`, 'ok']);
        a.heard.length = 1;
        a.say('pixels gen.picture 5');
        expect(a.heard.slice(1)).toEqual([`pixels gen.picture 5x1 ${Buffer.from(held).toString('base64')}`, 'ok']);
        // A picture never made: its size alone.
        a.heard.length = 1;
        held = new Uint8Array(0);
        size = '0x0';
        a.say('pixels gen.picture 16');
        expect(a.heard.slice(1)).toEqual(['pixels gen.picture 0x0', 'ok']);
        // What the engine refuses, and a side out of range, which it is not asked.
        a.heard.length = 1;
        a.say('pixels saw.audio');
        expect(a.heard.slice(1)).toEqual(["why saw.audio has the type 'audio', not picture", 'refused']);
        const asked = fake.asked.length;
        for (const side of ['0', '1025', 'big', '-3']) {
            a.heard.length = 1;
            a.say(`pixels gen.picture ${side}`);
            expect(a.heard.slice(1)).toEqual(['why the longest side is a number from 1 to 1024', 'refused']);
        }
        expect(fake.asked.length).toBe(asked);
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

    it('opens the page’s sound input aside, and says it as the desktop says one', async () => {
        const asked: string[] = [];
        const hub: WebHub = new WebHub(engine({}), 'w', () => SOUND, {
            aside: async (line) => {
                asked.push(line);
                if (line.includes('off')) return { text: 'why it is held\nrefused' };
                hub.inputIs({ device: 'My "best" mic', channels: 2, latencyMs: 9.8 }, [{ name: 'My "best" mic', isDefault: true }, { name: 'Line', isDefault: false }]);
                return { text: 'ok' };
            },
        });
        const a = client(hub);
        a.say('audio');
        expect(a.heard).toHaveLength(3);
        a.say('audio input default');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(a.heard.slice(3)).toEqual([
            'audio changed',
            expect.stringMatching(/^audio device="This browser"/),
            'input device="My \\"best\\" mic" rate=48000 channels=2 latency_ms=9.8 taken=4800 dropped=0',
            'ok',
        ]);
        a.say('devices');
        expect(a.heard.slice(7)).toEqual([
            'input "My \\"best\\" mic" default=yes current=yes channels=2 rate=48000 rates=48000',
            'input "Line" default=no current=no channels=0 rate=48000 rates=48000',
            'ok',
        ]);
        a.say('audio input off');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(a.heard.slice(10)).toEqual(['why it is held', 'refused']);
        expect(asked).toEqual(['audio input default', 'audio input off']);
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

    it('gives the stamps of each edit to be kept, and none of them to a client', () => {
        const kept: Stamped[] = [];
        let edited = 0;
        const hub = new WebHub(engine({ set: 'undo set osc.level 0.4\nstamped 1@p set osc.level 0\nok', layout: 'undo layout del osc\nlayout stamped 2@p node osc place x=1 y=2\nok' }), 'w', () => SOUND, {
            keep: (stamped) => kept.push(stamped),
            edited: () => edited++,
        });
        const a = client(hub);
        a.say('set osc.level 0');
        a.say('layout node osc place x=1 y=2');
        expect(a.heard.join('\n')).not.toMatch(/stamped/);
        expect(kept).toEqual([
            { patch: ['1@p set osc.level 0'], layout: [] },
            { patch: [], layout: ['2@p node osc place x=1 y=2'] },
        ]);
        expect(edited).toBe(2);
    });

    it('refuses every edit of a project open in another tab, and asks the engine nothing', () => {
        const table = engine({ set: 'undo set osc.level 0.4\nok', patch: 'is node osc audio.saw\nok' });
        const hub = new WebHub(table, 'w', () => SOUND, { readOnly: true });
        const a = client(hub);
        a.say('set osc.level 0');
        a.say('layout tidy');
        a.say('patch');
        expect(a.heard.slice(1)).toEqual([`why ${READ_ONLY}`, 'refused', `why ${READ_ONLY}`, 'refused', 'is node osc audio.saw', 'ok']);
        expect(table.asked).toEqual(['patch']);
        expect(hub.restore('node a audio.saw\n', '')).toBe(READ_ONLY);
    });

    it('lets the project be kept from before an edit that takes something away', () => {
        const order: string[] = [];
        const table = engine({ del: () => (order.push('del'), 'undo node osc audio.saw\nok'), set: () => (order.push('set'), 'ok') });
        const hub = new WebHub(table, 'w', () => SOUND, { before: () => order.push('before') });
        const a = client(hub);
        a.say('set osc.level 0');
        a.say('del osc');
        a.say('layout del osc');
        expect(order).toEqual(['set', 'before', 'del']);
    });

    it('lays out what has no place as an edit, told to everyone', () => {
        const kept: Stamped[] = [];
        const hub = new WebHub(engine({ 'layout tidy': 'layout node osc place x=0 y=0\nlayout stamped 1@p node osc place x=0 y=0\nok' }), 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const a = client(hub);
        const b = client(hub);
        a.say('layout tidy');
        expect(a.heard.slice(1)).toEqual(['layout node osc place x=0 y=0', 'ok']);
        expect(b.heard.slice(1)).toEqual(['layout node osc place x=0 y=0']);
        expect(kept).toEqual([{ patch: [], layout: ['1@p node osc place x=0 y=0'] }]);
    });

    it('goes back to a snapshot as an edit, and tells everyone to read the patch again', () => {
        const kept: Stamped[] = [];
        const table = engine({ load: 'stamped 1@p set osc.level 0.4\nok', layout: 'layout stamped 2@p node osc place x=0 y=0\nok', song: 'ok', record: 'record off\nok', takes: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const a = client(hub);
        expect(hub.restore('node osc audio.saw level=0.4\n', 'node osc place x=0 y=0\n')).toBeNull();
        // A snapshot with no song goes back to none.
        expect(table.asked).toEqual(['record', 'takes', 'load\nnode osc audio.saw level=0.4\n', 'layout load\nnode osc place x=0 y=0\n', 'song load\n']);
        expect(a.heard.slice(1)).toEqual(['reloaded']);
        expect(kept).toEqual([{ patch: ['1@p set osc.level 0.4'], layout: ['2@p node osc place x=0 y=0'] }]);
    });

    it('goes back to the song a snapshot holds, keeps what changed as ops of the song, and tells everyone to read it again', () => {
        const kept: Stamped[] = [];
        const table = engine({ load: 'ok', layout: 'ok', song: 'song del b\nsong node a track\nok', record: 'record off\nok', takes: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const a = client(hub);
        expect(hub.restore('', '', 'node a track\n')).toBeNull();
        expect(table.asked[4]).toBe('song load\nnode a track\n');
        expect(kept).toEqual([{ patch: [], layout: [], song: ['del b', 'node a track'] }]);
        expect(a.heard.slice(1)).toEqual(['reloaded', 'song reloaded']);
    });

    it('puts a pass that ended in the song when asked to settle, before a snapshot is taken', () => {
        const kept: Stamped[] = [];
        const takes = ['song node p midi name="Take 1"\ntook t p.clip p\nok'];
        const hub = new WebHub(engine({ takes: () => takes.shift() ?? 'ok' }), 'w', () => SOUND, { keep: (s) => kept.push(s) });
        hub.settle();
        expect(kept).toEqual([{ patch: [], layout: [], song: ['node p midi name="Take 1"'] }]);
        hub.settle();
        expect(kept).toHaveLength(1);
    });

    it('does not go back when a take went into the song between the snapshot and the step back', () => {
        const takes = ['pending 1\nok', 'record off\nsong node p midi name="Take 1"\ntook t p.clip p\nok'];
        const table = engine({ load: 'ok', layout: 'ok', song: 'ok', record: 'record off\nok', takes: () => takes.shift() ?? 'ok', news: 'ok', transport: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND);
        const a = client(hub);
        a.say('transport main record on');
        // The snapshot before the step back: a pass is still open.
        hub.settle();
        // The pass ends and is collected while the version is being kept.
        hub.tick(SOUND.rate, SOUND.rate);
        expect(hub.restore('', '', 'node t track\n')).toBe(RECORDING);
        expect(table.asked.filter((l) => l.startsWith('load'))).toEqual([]);
        hub.settle();
        expect(hub.restore('', '', 'node t track\n')).toBeNull();
    });

    it('does not count a render\'s snapshot as the version that holds a take', () => {
        const takes = ['pending 1\nok', 'record off\nsong node p midi name="Take 1"\ntook t p.clip p\nok'];
        const table = engine({ load: 'ok', layout: 'ok', song: 'ok', record: 'record off\nok', takes: () => takes.shift() ?? 'ok', news: 'ok', transport: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND);
        client(hub).say('transport main record on');
        hub.settle();
        hub.tick(SOUND.rate, SOUND.rate);
        // An export between the take and the step back: its snapshot is kept by no version.
        hub.settle(false);
        expect(hub.restore('', '', 'node t track\n')).toBe(RECORDING);
        hub.settle();
        expect(hub.restore('', '', 'node t track\n')).toBeNull();
    });

    it('does not go back while the song records, or while a pass it recorded is open, and puts what ended in the song first', () => {
        const kept: Stamped[] = [];
        let record = 'record on\nok';
        const takes = ['pending 1\nok', 'song node p midi name="Take 1"\nsong node p.clip clip track="t" source="p"\ntook t p.clip p\nok'];
        const table = engine({ load: 'ok', layout: 'ok', song: 'ok', record: () => record, takes: () => takes.shift() ?? 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const a = client(hub);
        expect(hub.restore('', '', 'node t track\n')).toBe(RECORDING);
        // Stopped, with a pass of another transport still open until its next block.
        record = 'record off\nok';
        expect(hub.restore('', '', 'node t track\n')).toBe(RECORDING);
        expect(table.asked.filter((l) => l.startsWith('load'))).toEqual([]);
        expect(a.heard.slice(1)).toEqual([]);
        // The pass ended: it is in the song and kept, and the step back is asked again,
        // since the version taken before it does not hold the take.
        expect(hub.restore('', '', 'node t track\n')).toBe(RECORDING);
        expect(hub.restore('', '', 'node t track\n')).toBe(RECORDING);
        expect(table.asked.filter((l) => l.startsWith('load'))).toEqual([]);
        // Asked again, the snapshot taken first holds the take.
        hub.settle();
        expect(hub.restore('', '', 'node t track\n')).toBeNull();
        expect(kept[0]).toEqual({ patch: [], layout: [], song: ['node p midi name="Take 1"', 'node p.clip clip track="t" source="p"'] });
        expect(a.heard.slice(1, 4)).toEqual(['song node p midi name="Take 1"', 'song node p.clip clip track="t" source="p"', 'took t p.clip p']);
        expect(a.heard).toContain('reloaded');
    });

    it('says why a snapshot was not taken back, and keeps nothing', () => {
        const kept: Stamped[] = [];
        const hub = new WebHub(engine({ load: 'why unknown kind audio.gone\nrefused' }), 'w', () => SOUND, { keep: (s) => kept.push(s) });
        expect(hub.restore('node a audio.gone\n', '')).toBe('unknown kind audio.gone');
        expect(kept).toEqual([]);
    });

    it('reads a snapshot as text the engine loads', () => {
        const table = engine({ patch: 'is node osc audio.saw\nis set osc.level 0.4\nok', layout: 'at node osc place x=1 y=2\nok', song: 'at node t track\nok', own: 'own group.1\nown group.1 node a audio.saw\nok' });
        expect(snapshotOf(table)).toEqual({
            patch: 'node osc audio.saw\nset osc.level 0.4\n',
            layout: 'node osc place x=1 y=2\n',
            song: 'node t track\n',
            own: 'group.1\ngroup.1 node a audio.saw\n',
        });
    });

    it('tells every client what a group did, in order, keeps what is to be kept, and answers with the undo', () => {
        const kept: Stamped[] = [];
        let before = 0;
        const said = [
            'own group.1',
            'own group.1 node osc audio.saw',
            'kinds changed group.1',
            'undo del g',
            'undo layout del g',
            'op del osc',
            'stamped 1@p del osc',
            'layout node g place x=1 y=2',
            'layout stamped 2@p node g place x=1 y=2',
            'ok',
        ].join('\n');
        const table = engine({ group: said, inside: 'undo inside group.1 node osc audio.saw\ninside group.1 del osc\nown group.1 del osc\nok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s), before: () => before++ });
        const a = client(hub);
        const b = client(hub);
        a.say('group group.1 g osc');
        const told = ['kinds changed group.1', 'op del osc', 'layout node g place x=1 y=2'];
        expect(b.heard.slice(1)).toEqual(told);
        expect(a.heard.slice(1)).toEqual([...told, 'undo del g', 'undo layout del g', 'ok']);
        expect(kept).toEqual([{ patch: ['1@p del osc'], layout: ['2@p node g place x=1 y=2'], own: ['group.1', 'group.1 node osc audio.saw'] }]);
        expect(before).toBe(0);
        // Taking something away inside is a step the versions keep the project from before.
        a.say('inside group.1 del osc');
        expect(before).toBe(1);
        expect(b.heard.slice(4)).toEqual(['inside group.1 del osc']);
        expect(kept[1]).toEqual({ patch: [], layout: [], own: ['group.1 del osc'] });
    });

    it('asks for the sounds inside a group when a node of it comes back', () => {
        const lacking: string[][] = [];
        const hash = 'a'.repeat(64);
        const table = engine({ node: 'undo del g\nok', own: `own group.1\nown group.1 node s audio.sample sample=blob:${hash}\nok`, missing: `missing blob:${hash} g/s.sample\nok` });
        const hub = new WebHub(table, 'w', () => SOUND, { lacking: (hashes) => lacking.push(hashes) });
        const a = client(hub);
        a.say('node osc audio.saw');
        expect(lacking).toEqual([]);
        a.say('node g group.1');
        expect(lacking).toEqual([[hash]]);
    });

    it('answers blob requests aside, in order with what the client says after them', async () => {
        let release: (answer: BlobAnswer) => void = () => {};
        const contexts: BlobContext[] = [];
        const table = engine({ patch: 'is node s audio.sample\nok', layout: 'ok', missing: `missing blob:${'a'.repeat(64)} s.sample\nok`, set: 'undo set s.level 1\nok' });
        const hub = new WebHub(table, 'w', () => SOUND, {
            aside: (_line, context) => (contexts.push(context), new Promise((done) => (release = done))),
        });
        const a = client(hub);
        a.say('blobs');
        a.say('set s.level 0');
        expect(a.heard.slice(1)).toEqual([]);
        release({ text: 'stored x\nok' });
        await new Promise((done) => setTimeout(done, 0));
        expect(a.heard.slice(1)).toEqual(['stored x', 'ok', 'op set s.level 0', 'undo set s.level 1', 'ok']);
        expect(contexts).toEqual([{ patch: 'node s audio.sample\n', lacking: ['a'.repeat(64)], songs: [] }]);
    });

    it('gives the engine the bytes an aside answer brings, tells everyone, and says when the engine refused them', async () => {
        const given: string[] = [];
        const table: Engine = { ...engine({ patch: 'ok', layout: 'ok', missing: 'ok' }), give: (hash) => (given.push(hash), hash === 'b' ? 'why not those bytes\nrefused' : 'ok') };
        const answers: BlobAnswer[] = [
            { text: 'ok', give: { hash: 'a', bytes: new Uint8Array(1) }, tell: ['kept a'] },
            { text: 'ok', give: { hash: 'b', bytes: new Uint8Array(1) } },
        ];
        const hub = new WebHub(table, 'w', () => SOUND, { aside: async () => answers.shift()! });
        const a = client(hub);
        const b = client(hub);
        a.say('blob a 1 0 AA==');
        await new Promise((done) => setTimeout(done, 0));
        a.say('blob b 1 0 AA==');
        await new Promise((done) => setTimeout(done, 0));
        expect(given).toEqual(['a', 'b']);
        expect(a.heard.slice(1)).toEqual(['kept a', 'ok', 'why not those bytes', 'refused']);
        expect(b.heard.slice(1)).toEqual(['kept a']);
    });

    it('passes a note to the engine, in a tab that only reads too, and tells no one of an edit', () => {
        const table = engine({ note: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { readOnly: true });
        const a = client(hub);
        const b = client(hub);
        a.say('note m midi b0 4a 7f');
        expect(a.heard.slice(1)).toEqual(['ok']);
        expect(b.heard.slice(1)).toEqual([]);
        expect(table.asked).toEqual(['note m midi b0 4a 7f']);
    });

    it('asks for the bytes an instrument put in names inside it, and tells no client that a shipped sound is missing', () => {
        const lacking: string[][] = [];
        const [piano, kick] = ['a'.repeat(64), 'b'.repeat(64)];
        let missing = `missing blob:${piano}\nmissing blob:${kick}:kick.wav\nok`;
        const told = `missing blob:${piano}\nmissing blob:${kick}\nprint x 1\nok`;
        const table = engine({ node: 'undo del p\nok', own: 'ok', missing: () => missing, told, news: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { lacking: (h) => lacking.push(h), shipped: new Set([piano]) });
        const a = client(hub);
        a.say('node p instrument.piano');
        expect(lacking).toEqual([]);
        hub.tick(SOUND.rate / TOLD_HZ, SOUND.rate);
        expect(lacking).toEqual([[piano, kick]]);
        a.say('missing');
        expect(a.heard.slice(-2)).toEqual([`missing blob:${kick}:kick.wav`, 'ok']);
        expect(a.heard.join('\n')).not.toContain(piano);
        // Said once more after they came: nothing is asked for again.
        missing = 'ok';
        hub.tick(SOUND.rate / TOLD_HZ, SOUND.rate);
        expect(lacking).toHaveLength(1);
    });

    it('says which bytes the engine lacks after an edit that names a blob', () => {
        const lacking: string[][] = [];
        const hash = 'd'.repeat(64);
        const table = engine({ set: 'undo unset s.sample\nok', missing: `missing blob:${hash} s.sample\nmissing blob:${hash} t.sample\nok` });
        const hub = new WebHub(table, 'w', () => SOUND, { lacking: (h) => lacking.push(h) });
        const a = client(hub);
        a.say('set s.level 0');
        expect(lacking).toEqual([]);
        a.say(`set s.sample blob:${hash}:kick.wav`);
        expect(lacking).toEqual([[hash]]);
    });

    it('tells everyone an op of the song, keeps it, and refuses one in a tab that only reads', () => {
        const kept: Stamped[] = [];
        let edited = 0;
        const table = engine({ song: 'undo del t\nok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s), edited: () => edited++ });
        const a = client(hub);
        const b = client(hub);
        a.say('song node t track name="Bass"');
        expect(a.heard.slice(1)).toEqual(['song node t track name="Bass"', 'undo del t', 'ok']);
        expect(b.heard.slice(1)).toEqual(['song node t track name="Bass"']);
        expect(kept).toEqual([{ patch: [], layout: [], song: ['node t track name="Bass"'] }]);
        expect(edited).toBe(1);
        const only = new WebHub(engine({ song: 'ok' }), 'w', () => SOUND, { readOnly: true });
        const c = client(only);
        c.say('song del t');
        expect(c.heard.slice(1)).toEqual([`why ${READ_ONLY}`, 'refused']);
        c.say('song');
        expect(c.heard.slice(3)).toEqual(['ok']);
    });

    it('takes many ops of the song in one request: tells each in one message, keeps them all, and changes nothing when refused', () => {
        const kept: Stamped[] = [];
        let edited = 0;
        const answers: Record<string, string> = {
            'song ops node t track name="A; B"; node m midi; set t.gain 2': 'undo set t.gain 1\nundo del m\nundo del t\nok',
            'song ops node u track; del gone': "why op 2 of 2 ('del gone'): no node named 'gone'\nrefused",
        };
        const table = engine(answers);
        const messages: string[] = [];
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s), edited: () => edited++ });
        const a = client(hub);
        hub.connect((text) => messages.push(text), () => {}).hear('hello oj 1 w');
        a.say('song ops node t track name="A; B"; node m midi; set t.gain 2');
        const told = ['song node t track name="A; B"', 'song node m midi', 'song set t.gain 2'];
        expect(a.heard.slice(1)).toEqual([...told, 'undo set t.gain 1', 'undo del m', 'undo del t', 'ok']);
        // One message for the ops told, not one an op.
        expect(messages.slice(1)).toEqual([told.join('\n')]);
        expect(kept).toEqual([{ patch: [], layout: [], song: ['node t track name="A; B"', 'node m midi', 'set t.gain 2'] }]);
        expect(edited).toBe(1);
        a.say('song ops node u track; del gone');
        expect(a.heard.slice(8)).toEqual(["why op 2 of 2 ('del gone'): no node named 'gone'", 'refused']);
        expect(messages).toHaveLength(2);
        expect(kept).toHaveLength(1);
        const only = new WebHub(engine(answers), 'w', () => SOUND, { readOnly: true });
        const c = client(only);
        c.say('song ops node t track; node m midi');
        expect(c.heard.slice(1)).toEqual([`why ${READ_ONLY}`, 'refused']);
    });

    it('makes a transport\'s tempo an edit like any other, and passes a play on', () => {
        const table = engine({ transport: () => (table.asked[table.asked.length - 1] === 'transport tempo 90' ? 'edit set clock.bpm 90\nok' : 'ok'), ops: 'undo unset clock.bpm\nop set clock.bpm 90\nok' });
        const hub = new WebHub(table, 'w', () => SOUND);
        const a = client(hub);
        const b = client(hub);
        a.say('transport tempo 90');
        expect(a.heard.slice(1)).toEqual(['op set clock.bpm 90', 'undo unset clock.bpm', 'ok']);
        expect(b.heard.slice(1)).toEqual(['op set clock.bpm 90']);
        a.say('transport play');
        expect(a.heard.slice(4)).toEqual(['ok']);
        expect(table.asked).toEqual(['transport tempo 90', 'ops set clock.bpm 90', 'transport play']);
    });

    it('takes several ops as one edit, all or none, and a transport\'s settings so', () => {
        const kept: Stamped[] = [];
        const table = engine({
            transport: 'edit set clock.ramp 4\nedit set clock.bpm 100\nok',
            'ops set clock.ramp 4; set clock.bpm 100':
                'undo set clock.bpm 120\nundo unset clock.ramp\nundos 1 1\nop set clock.ramp 4\nstamped 1@p set clock.ramp 4\nop set clock.bpm 100\nstamped 2@p set clock.bpm 100\nok',
            'ops set clock.ramp 4; del gone': "why no node named 'gone'\nrefused",
        });
        let steps = 0;
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s), before: () => steps++ });
        const a = client(hub);
        const b = client(hub);
        a.say('transport clock tempo 100 4');
        const told = ['op set clock.ramp 4', 'op set clock.bpm 100'];
        expect(a.heard.slice(1)).toEqual([...told, 'undo set clock.bpm 120', 'undo unset clock.ramp', 'undos 1 1', 'ok']);
        expect(b.heard.slice(1)).toEqual(told);
        expect(kept).toEqual([{ patch: ['1@p set clock.ramp 4', '2@p set clock.bpm 100'], layout: [] }]);
        expect(steps).toBe(0);
        // Refused, nobody is told and nothing is kept; a step back is there before a `del`.
        a.say('ops set clock.ramp 4; del gone');
        expect(a.heard.slice(-2)).toEqual(["why no node named 'gone'", 'refused']);
        expect(b.heard.slice(1)).toEqual(told);
        expect(kept).toHaveLength(1);
        expect(steps).toBe(1);
    });

    it('tells what the transports did as often as a watched value, and the time less the page\'s delay', () => {
        let news = 'transport clock playing position=1 frame=128\nok';
        const table = engine({ news: () => {
            const said = news;
            news = 'ok';
            return said;
        }, time: 'time 4800 4800 48000\nok' });
        const hub = new WebHub(table, 'w', () => ({ ...SOUND, latencyMs: 10 }));
        const a = client(hub);
        hub.tick(128, 48000);
        expect(a.heard.slice(1)).toEqual([]);
        hub.tick(48000 / WATCH_HZ, 48000);
        expect(a.heard.slice(1)).toEqual(['transport clock playing position=1 frame=128']);
        hub.tick(48000 / WATCH_HZ, 48000);
        expect(a.heard.slice(2)).toEqual([]);
        a.say('time');
        expect(a.heard.slice(2)).toEqual(['time 4320 4800 48000', 'ok']);
    });

    it('records: tells everyone, and puts what the tracks took in the song, kept and told', () => {
        const kept: Stamped[] = [];
        const takes = ['ok', 'song node p midi name="Take 1"\nsong node p.clip clip track="t" source="p"\ntook t p.clip p\nrecord off\nok'];
        const table = engine({ record: 'record on\nok', takes: () => takes.shift() ?? 'ok', told: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const a = client(hub);
        const b = client(hub);
        a.say('record on');
        expect(a.heard.slice(1)).toEqual(['record on', 'ok']);
        expect(b.heard.slice(1)).toEqual(['record on']);
        hub.tick(48000 / TOLD_HZ, 48000);
        expect(b.heard.slice(2)).toEqual([]);
        hub.tick(48000 / TOLD_HZ, 48000);
        expect(b.heard.slice(2)).toEqual(['song node p midi name="Take 1"', 'song node p.clip clip track="t" source="p"', 'took t p.clip p', 'record off']);
        expect(kept).toEqual([{ patch: [], layout: [], song: ['node p midi name="Take 1"', 'node p.clip clip track="t" source="p"'] }]);
        // Stopped: nothing more is asked for.
        const asked = table.asked.length;
        hub.tick(48000 / TOLD_HZ, 48000);
        expect(table.asked.slice(asked).filter((l) => l === 'takes')).toEqual([]);
        const only = new WebHub(engine({ record: 'record off\nok' }), 'w', () => SOUND, { readOnly: true });
        const c = client(only);
        c.say('record on');
        expect(c.heard.slice(1)).toEqual([`why ${READ_ONLY}`, 'refused']);
        c.say('record');
        expect(c.heard.slice(3)).toEqual(['record off', 'ok']);
    });

    it('asks for what the tracks recorded after a stop until no pass is open, and then no more', () => {
        const kept: Stamped[] = [];
        // A transport stopped: its pass is in, the other transport's ends in a later block.
        const takes = ['song node p midi name="Take 1"\ntook t p.clip p\nrecord off\npending 1\nok', 'pending 1\nok', 'song node q midi name="Take 2"\ntook u q.clip q\nok'];
        const table = engine({ record: 'record on\nok', takes: () => takes.shift() ?? 'ok', told: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const a = client(hub);
        a.say('record on');
        for (let i = 0; i < 3; i++) hub.tick(48000 / TOLD_HZ, 48000);
        expect(kept).toEqual([
            { patch: [], layout: [], song: ['node p midi name="Take 1"'] },
            { patch: [], layout: [], song: ['node q midi name="Take 2"'] },
        ]);
        expect(a.heard).toContain('took u q.clip q');
        const asked = table.asked.length;
        hub.tick(48000 / TOLD_HZ, 48000);
        expect(table.asked.slice(asked).filter((l) => l === 'takes')).toEqual([]);
        // Stopped by the person: asked for once more if a pass is still open, then no more.
        const again = ['pending 1\nok', 'song node r midi name="Take 3"\ntook t r.clip r\nok'];
        const other = engine({ record: 'record off\nok', takes: () => again.shift() ?? 'ok', told: 'ok' });
        const stopped = new WebHub(other, 'w', () => SOUND);
        const b = client(stopped);
        b.say('record off');
        stopped.tick(48000 / TOLD_HZ, 48000);
        expect(b.heard).toContain('took t r.clip r');
        const later = other.asked.length;
        stopped.tick(48000 / TOLD_HZ, 48000);
        expect(other.asked.slice(later).filter((l) => l === 'takes')).toEqual([]);
    });

    it('reads a sound for the song from the project\'s bytes: given first, then asked of the engine', async () => {
        const hash = 'e'.repeat(64);
        const given: string[] = [];
        const table: Engine & { asked: string[] } = { ...engine({ patch: 'ok', layout: 'ok', song: 'at node a audio\nok', missing: 'ok' }), give: (h) => (given.push(h), 'ok') };
        const say = table.say.bind(table);
        table.say = (text) => (text === `song sound ${hash}` ? `sound ${hash} frames=1 rate=48000 channels=1 peaks="00"\nok` : say(text));
        const lines: string[] = [];
        const contexts: BlobContext[] = [];
        const hub = new WebHub(table, 'w', () => SOUND, {
            aside: async (line, context) => (lines.push(line), contexts.push(context), { text: '', give: { hash, bytes: new Uint8Array(1) }, ask: line }),
        });
        const a = client(hub);
        a.say(`song sound ${hash}`);
        await new Promise((done) => setTimeout(done, 0));
        expect(lines).toEqual([`song sound ${hash}`]);
        expect(given).toEqual([hash]);
        expect(a.heard.slice(1)).toEqual([`sound ${hash} frames=1 rate=48000 channels=1 peaks="00"`, 'ok']);
        // What the song names counts as named, for the blobs listed and fetched.
        expect(contexts[0]!.patch).toBe('node a audio\n');
    });
    it('reads `song sound` however it is spaced, and never keeps it as an edit of the song', async () => {
        const hash = 'e'.repeat(64);
        const kept: Stamped[] = [];
        const lines: string[] = [];
        const table = engine({ patch: 'ok', layout: 'ok', song: `sound ${hash} frames=1 rate=48000 channels=1 peaks="00"\nok`, missing: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s), aside: async (line) => (lines.push(line), { text: 'ok' }) });
        const a = client(hub);
        a.say(`song  sound ${hash}`);
        a.say(`song\tsound ${hash}`);
        await new Promise((done) => setTimeout(done, 0));
        expect(lines).toEqual([`song  sound ${hash}`, `song\tsound ${hash}`]);
        // With no desk to read bytes, it is a question for the engine: nothing is kept or told.
        const bare = new WebHub(table, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        const b = client(bare);
        const c = client(bare);
        b.say(`song  sound ${hash}`);
        expect(b.heard.slice(1)).toEqual([`sound ${hash} frames=1 rate=48000 channels=1 peaks="00"`, 'ok']);
        expect(c.heard.slice(1)).toEqual([]);
        expect(kept).toEqual([]);
        // An edit of the song spaced the same way is kept as the engine reads it.
        const edits = engine({ song: 'ok' });
        const keeps = new WebHub(edits, 'w', () => SOUND, { keep: (s) => kept.push(s) });
        client(keeps).say('song  node a track');
        expect(kept).toEqual([{ patch: [], layout: [], song: ['node a track'] }]);
    });

    it('gives the engine a sound the desk decoded off the audio thread, and answers with what the desk said of it', async () => {
        const hash = 'f'.repeat(64);
        const given: string[] = [];
        const table: Engine & { asked: string[] } = {
            ...engine({ patch: 'ok', layout: 'ok', song: 'ok', missing: 'ok' }),
            giveSound: (h, sound) => (given.push(`${h} ${sound.rate} ${sound.channels} ${sound.samples.length}`), 'ok'),
        };
        const line = `sound ${hash} frames=2 rate=44100 channels=1 peaks="00"`;
        const hub = new WebHub(table, 'w', () => SOUND, {
            aside: async () => ({ text: `${line}\nok`, sound: { hash, sound: { rate: 44100, channels: 1, samples: new Float32Array(2), attacks: new Uint32Array(0) } } }),
        });
        const a = client(hub);
        a.say(`song sound ${hash}`);
        await new Promise((done) => setTimeout(done, 0));
        expect(given).toEqual([`${hash} 44100 1 2`]);
        expect(a.heard.slice(1)).toEqual([line, 'ok']);
        // Nothing of it was asked of the engine: it decodes nothing on the audio thread.
        expect(table.asked.filter((l) => l.startsWith('song sound'))).toEqual([]);
    });

    it('says which sounds the song plays that the engine lacks decoded: after an edit, and when the running song says so', () => {
        const sounds: string[][] = [];
        const hash = '1'.repeat(64);
        const other = '2'.repeat(64);
        let told = 'ok';
        const table = engine({ song: 'undo del a\nok', missing: `missing sound:${hash}\nok`, told: () => told, news: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, { sounds: (h) => sounds.push(h) });
        const a = client(hub);
        a.say(`song node a audio sound=blob:${hash}:a.wav`);
        expect(sounds).toEqual([[hash]]);
        told = `missing sound:${other}\nprint x 1\nok`;
        hub.tick(48000 / TOLD_HZ, 48000);
        expect(sounds).toEqual([[hash], [other]]);
        // Said to no client: it is the page's to do.
        a.say('missing');
        expect(a.heard.join('\n')).not.toMatch(/missing/);
        // Unless the project does not hold its file: then it is missing, said once, until it is here.
        a.heard.length = 0;
        hub.fileLost(hash);
        hub.fileLost(hash);
        a.say('missing');
        expect(a.heard).toEqual([`missing blob:${hash}`, `missing blob:${hash}`, 'ok']);
        a.heard.length = 0;
        told = `missing sound:${hash}\nok`;
        hub.tick(48000 / TOLD_HZ, 48000);
        expect(sounds.at(-1)).toEqual([hash]);
        a.say('missing');
        expect(a.heard).toEqual(['ok']);
    });

    it('asks for the songs its players lack, and says as missing only one whose file the project does not hold', async () => {
        const a = 'a'.repeat(64);
        const b = 'b'.repeat(64);
        const songs: string[][] = [];
        const asides: string[] = [];
        const table = engine({ missing: `missing blob:${b}\nmissing wave:${a}\nok`, told: `missing wave:${a}\nok`, set: 'ok', news: 'ok' });
        const hub = new WebHub(table, 'w', () => SOUND, {
            songs: (hashes) => songs.push(hashes),
            aside: async (line) => (asides.push(line), { text: `wave ${a} waits\nok` }),
        });
        const c = client(hub);
        hub.tick(SOUND.rate, SOUND.rate);
        expect(songs).toEqual([[a]]);
        c.say(`set deck.song blob:${a}`);
        expect(songs).toEqual([[a], [a]]);
        c.heard.length = 0;
        c.say('missing');
        expect(c.heard).toEqual([`missing blob:${b}`, 'ok']);
        hub.fileLost(a);
        c.say('missing');
        expect(c.heard.slice(2)).toEqual([`missing blob:${a}`, `missing blob:${b}`, `missing blob:${a}`, 'ok']);
        c.heard.length = 0;
        c.say(`wave ${a}`);
        await Promise.resolve();
        await Promise.resolve();
        expect(asides).toEqual([`wave ${a}`]);
        expect(c.heard).toEqual([`wave ${a} waits`, 'ok']);
    });
});
