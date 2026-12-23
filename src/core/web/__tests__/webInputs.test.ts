/** The page's sound input: taken as it is, by its name, and found again after its plug was pulled. */

import { describe, expect, it } from 'vitest';
import { WebInputs, type InputDevice, type InputNow } from '../webInputs';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A browser with these devices, the first of them its own choice. */
function page(plugged: string[]) {
    const open: { label: string; ended: () => void }[] = [];
    const asked: MediaTrackConstraints[] = [];
    let changed: (() => void) | null = null;
    /** Only once the person let the page hear one have they names. */
    let allowed = false;
    let fails: string | null = null;
    let slow = 0;
    const listed = () => (plugged.length ? [`Standard - ${plugged[0]}`, ...plugged] : []);
    const devices = {
        enumerateDevices: async () => listed().map((label, i) => ({ kind: 'audioinput', label: allowed ? label : '', deviceId: allowed ? (i ? label : 'default') : '' })),
        async getUserMedia({ audio }: { audio: MediaTrackConstraints }) {
            if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
            if (fails) throw Object.assign(new Error('no'), { name: fails });
            asked.push(audio);
            const label = (audio.deviceId as { exact: string } | undefined)?.exact ?? listed()[0];
            if (!label) throw Object.assign(new Error('no'), { name: 'NotFoundError' });
            allowed = true;
            const it = { label, ended: () => undefined as void };
            open.push(it);
            const track = {
                label,
                getSettings: () => ({ channelCount: 2, latency: 0.01 }),
                addEventListener: (_: string, hear: () => void) => (it.ended = hear),
                stop: () => open.includes(it) && open.splice(open.indexOf(it), 1),
            };
            return { it, getTracks: () => [track], getAudioTracks: () => [track] };
        },
        addEventListener: (_: string, hear: () => void) => (changed = hear),
        removeEventListener: () => (changed = null),
    } as unknown as MediaDevices;
    const heard = new Set<string>();
    let now: InputNow | null = null;
    let there: InputDevice[] = [];
    const inputs = new WebInputs({
        devices,
        play(stream) {
            const { label } = (stream as unknown as { it: { label: string } }).it;
            heard.add(label);
            return () => heard.delete(label);
        },
    }, (one, all) => ([now, there] = [one, all]));
    return {
        inputs, asked, open, heard,
        now: () => now,
        there: () => there,
        listening: () => changed !== null,
        fail: (name: string | null) => (fails = name),
        slowly: (ms: number) => (slow = ms),
        plug(names: string[]) {
            plugged = names;
            for (const one of open.filter(({ label }) => !names.some((name) => label.endsWith(name)))) {
                open.splice(open.indexOf(one), 1);
                one.ended();
            }
            changed?.();
        },
    };
}

describe('the sound input of a page', () => {
    it('is the browser’s own choice, called by its name, with nothing done to its sound', async () => {
        const it = page(['Built-in', 'Scarlett']);
        await it.inputs.choose('default');
        expect(it.now()).toEqual({ device: 'Built-in', channels: 2, latencyMs: 10 });
        expect(it.there()).toEqual([{ name: 'Built-in', isDefault: true }, { name: 'Scarlett', isDefault: false }]);
        expect(it.asked[0]).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
        expect(it.heard.size).toBe(1);
        await it.inputs.choose('off');
        expect([it.now(), it.heard.size, it.open.length]).toEqual([null, 0, 0]);
        it.inputs.end();
        expect(it.listening()).toBe(false);
    });

    it('is found by its name before the page knows any', async () => {
        const it = page(['Built-in', 'Scarlett']);
        await it.inputs.choose('Scarlett');
        expect([...it.heard]).toEqual(['Scarlett']);
        expect(it.open.map(({ label }) => label)).toEqual(['Scarlett']);
        await expect(it.inputs.choose('Elsewhere')).rejects.toThrow('Elsewhere is not plugged in.');
        // What could not be opened leaves the one before.
        expect(it.now()?.device).toBe('Scarlett');
    });

    it('says why it does not open', async () => {
        const it = page(['Built-in']);
        it.fail('NotAllowedError');
        await expect(it.inputs.choose('default')).rejects.toThrow('The microphone is not allowed here.');
        expect(it.now()).toBe(null);
    });

    it('comes back when its plug does, unless another was chosen', async () => {
        const it = page(['Built-in', 'Scarlett']);
        await it.inputs.choose('Scarlett');
        it.plug(['Built-in']);
        await settle();
        expect([it.now(), it.heard.size]).toEqual([null, 0]);
        it.plug(['Built-in', 'Scarlett']);
        await settle();
        expect(it.now()?.device).toBe('Scarlett');
        it.plug(['Built-in']);
        await it.inputs.choose('off');
        it.plug(['Built-in', 'Scarlett']);
        await settle();
        expect(it.now()).toBe(null);
    });

    it('that opens after another was chosen is let go', async () => {
        const it = page(['Built-in', 'Scarlett']);
        await it.inputs.choose('default');
        it.slowly(20);
        const late = it.inputs.choose('Scarlett');
        await it.inputs.choose('off');
        await late;
        expect([it.now(), it.open.length, it.heard.size]).toEqual([null, 0, 0]);
    });
});
