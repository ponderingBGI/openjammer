import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreSession } from '../CoreSession';
import type { DesktopBridge } from '../desktopBridge';
import { _resetCoreAudioSettings, bufferFor, changeAudio, loadRemembered, nextChoice, useCoreAudioSettings, type AudioChoice } from '../coreAudioSettings';
import { setCoreLevel, useCoreLive } from '../coreLiveStore';
import { changeSettings } from '../../ai/ask/settings';
import type { CoreGraphBinding } from '../coreGraph';

function bridge(calls: [string, unknown][], remembered: unknown = {}, fails = false): DesktopBridge {
    return {
        invoke: async <T,>(command: string, args?: Record<string, unknown>) => {
            calls.push([command, args]);
            if (fails && command === 'core_audio_remember') throw new Error('disk full');
            return (command === 'core_audio_choice' ? remembered : undefined) as T;
        },
        listen: async () => () => undefined,
    };
}

const AUDIO = 'device="Card" rate=48000 channels=2 period=256 ahead=480 latency_ms=10.0 muted=no';

function session(ok: boolean, asked: string[], rate = 48000): CoreSession {
    return {
        changeAudio: async (what: string, value: string | number) => {
            asked.push(`${what} ${value}`);
            return ok
                ? { audio: { device: 'Card', rate, latencyMs: 10 }, input: null, answer: { ok: true, lines: [], reasons: [] } }
                : { audio: null, input: null, answer: { ok: false, gone: false, lines: [], reasons: ['no such card: Nope', 'it plays on Card again'] } };
        },
        request: async (line: string) => {
            asked.push(line);
            return { ok: true, lines: [{ head: 'audio', rest: AUDIO }], reasons: [] };
        },
        devices: async () => ({ outputs: [], inputs: [] }),
    } as unknown as CoreSession;
}

describe('the Audio tab on the core', () => {
    afterEach(() => _resetCoreAudioSettings());

    it('remembers what changed, forgets the default device and input, and keeps a chosen latency', () => {
        let choice = nextChoice({}, 'device', 'USB Audio');
        choice = nextChoice(choice, 'input', 'Mic');
        choice = nextChoice(choice, 'rate', 96000);
        choice = nextChoice(choice, 'latency', 10);
        expect(choice).toEqual({ device: 'USB Audio', input: 'Mic', rate: 96000, latencyMs: 10 });
        choice = nextChoice(choice, 'device', 'default');
        choice = nextChoice(choice, 'input', 'off');
        choice = nextChoice(choice, 'latency', 40);
        // A latency chosen by hand is kept even at the engine's 40 ms, so the
        // next start can tell it from no choice at all (the USB default).
        expect(choice).toEqual({ rate: 96000, latencyMs: 40 });
        expect(bufferFor(40)).toBe('balanced');
        expect(bufferFor(18)).toBe('interactive');
        expect(bufferFor(200)).toBe('playback');
    });

    it('turns the output that plays now before it moves to another, and not the other one', async () => {
        const asked: string[] = [];
        const answers: (() => void)[] = [];
        const page = Object.assign(session(true, asked), {
            level: async (level: number) => {
                asked.push(`level ${level}`);
                await new Promise<void>((answer) => { answers.push(answer); });
                return { audio: null, answer: { ok: true, lines: [], reasons: [] } };
            },
        });
        // A slider that is drawn, and an output chosen before the engine has its last place.
        void setCoreLevel(page, 0.5);
        void setCoreLevel(page, 0.7);
        const moved = changeAudio(page, 'device', 'Card');
        await vi.waitFor(() => expect(answers).toHaveLength(1));
        answers[0]();
        await vi.waitFor(() => expect(answers).toHaveLength(2));
        answers[1]();
        expect(await moved).toBe(true);
        expect(asked).toEqual(['level 0.5', 'level 0.7', 'device Card']);
    });

    it('leaves the output that plays as loud as it is when the one the level was meant for does not open', async () => {
        const asked: string[] = [];
        const page = Object.assign(session(false, asked), {
            audio: async () => ({ device: 'System Default', rate: 48000, latencyMs: 10 }),
            input: async () => null,
            level: async (level: number) => {
                asked.push(`level ${level}`);
                return { audio: { device: 'System Default', level }, answer: { ok: true, lines: [], reasons: [] } };
            },
        });
        const binding = { session: page } as unknown as CoreGraphBinding;
        const moved = await changeSettings(binding, { outputDevice: 'M4 (USB)', outputLevel: 1 });
        expect(moved.ok).toBe(false);
        expect(asked.filter((line) => line.startsWith('level'))).toEqual([]);
        expect((await changeSettings(binding, { outputLevel: -0.004 })).ok).toBe(false);
        expect(asked.filter((line) => line.startsWith('level'))).toEqual([]);
        expect((await changeSettings(binding, { outputLevel: 0.5 })).ok).toBe(true);
        expect(asked.filter((line) => line.startsWith('level'))).toEqual(['level 0.5']);
    });

    it('lets the browser ask about a microphone first, and asks the engine for nothing meanwhile', async () => {
        const asked: string[] = [];
        let say: (stands: boolean) => void = () => undefined;
        let deny: (error: Error) => void = () => undefined;
        const page = Object.assign(session(true, asked), { openInput: () => new Promise<boolean>((yes, no) => { say = yes; deny = no; }) });

        const allowed = changeAudio(page, 'input', 'default');
        await Promise.resolve();
        // The person has not answered: no request holds up the ones after it, and the choice can be made again.
        expect(asked).toEqual([]);
        expect(useCoreAudioSettings.getState().changing).toBeNull();
        say(true);
        expect(await allowed).toBe(true);
        expect(asked).toEqual(['input default']);

        const denied = changeAudio(page, 'input', 'default');
        deny(new Error('The browser may not hear a microphone.'));
        expect(await denied).toBe(false);
        expect(useCoreAudioSettings.getState().refused).toBe('The browser may not hear a microphone.');

        // Another was chosen meanwhile: that one asks the engine.
        const passed = changeAudio(page, 'input', 'default');
        say(false);
        await passed;
        expect(asked).toEqual(['input default']);
        expect(useCoreAudioSettings.getState().refused).toBeNull();
    });

    it('moves the patch, and the desktop app remembers it for the next start', async () => {
        const calls: [string, unknown][] = [];
        const desk = bridge(calls, { rate: 44100 });
        await loadRemembered(desk);
        expect(useCoreAudioSettings.getState().remembered).toEqual({ rate: 44100 });
        const asked: string[] = [];
        expect(await changeAudio(session(true, asked, 44100), 'device', 'Card', desk)).toBe(true);
        expect(asked).toEqual(['device Card']);
        expect(useCoreLive.getState().audio).toMatchObject({ device: 'Card', latencyMs: 10 });
        expect(calls.at(-1)).toEqual(['core_audio_remember', { choice: { rate: 44100, device: 'Card' } }]);
        expect(useCoreAudioSettings.getState()).toMatchObject({ changing: null, refused: null, remembered: { rate: 44100, device: 'Card' } });
    });

    it('shows a refusal in the engine words, reads what plays, and remembers nothing', async () => {
        const calls: [string, unknown][] = [];
        const asked: string[] = [];
        expect(await changeAudio(session(false, asked), 'device', 'Nope', bridge(calls))).toBe(false);
        expect(useCoreAudioSettings.getState().refused).toBe('no such card: Nope it plays on Card again');
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(asked).toEqual(['device Nope', 'audio']);
        expect(useCoreLive.getState().audio).toMatchObject({ device: 'Card' });
        expect(calls).toEqual([]);
    });

    it('says so when it plays there but the app could not remember it', async () => {
        const calls: [string, unknown][] = [];
        expect(await changeAudio(session(true, []), 'latency', 10, bridge(calls, {}, true))).toBe(true);
        expect(useCoreAudioSettings.getState().refused).toMatch(/could not remember it: Error: disk full/);
    });

    it('remembers the rate a card was opened at when it cannot play the remembered one', async () => {
        const calls: [string, unknown][] = [];
        const desk = bridge(calls, { rate: 96000 });
        await loadRemembered(desk);
        expect(await changeAudio(session(true, [], 48000), 'device', 'Card', desk)).toBe(true);
        expect(calls.at(-1)).toEqual(['core_audio_remember', { choice: { rate: 48000, device: 'Card' } }]);
        // A rate the engine chose itself is still not remembered.
        expect(nextChoice({}, 'device', 'Card', 44100)).toEqual({ device: 'Card' });
    });

    it('keeps the pickers shut until the choice is written', async () => {
        let written = () => {};
        const desk: DesktopBridge = {
            invoke: async <T,>(command: string) => {
                if (command === 'core_audio_remember') await new Promise<void>((resolve) => (written = resolve));
                return {} as T;
            },
            listen: async () => () => undefined,
        };
        await loadRemembered(desk);
        const done = changeAudio(session(true, []), 'device', 'Card', desk);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(useCoreAudioSettings.getState().changing).toBe('device');
        written();
        expect(await done).toBe(true);
        expect(useCoreAudioSettings.getState().changing).toBeNull();
    });

    it('writes a change made before the remembered choice was read on top of it', async () => {
        const calls: [string, unknown][] = [];
        let read: (choice: AudioChoice) => void = () => {};
        const desk: DesktopBridge = {
            invoke: async <T,>(command: string, args?: Record<string, unknown>) => {
                calls.push([command, args]);
                if (command === 'core_audio_choice') return (await new Promise<AudioChoice>((resolve) => (read = resolve))) as T;
                return undefined as T;
            },
            listen: async () => () => undefined,
        };
        void loadRemembered(desk);
        const done = changeAudio(session(true, []), 'latency', 10, desk);
        await new Promise((resolve) => setTimeout(resolve, 0));
        read({ device: 'USB', rate: 48000 });
        expect(await done).toBe(true);
        expect(calls.at(-1)).toEqual(['core_audio_remember', { choice: { device: 'USB', rate: 48000, latencyMs: 10 } }]);
    });

    it('writes nothing when what the app remembers cannot be read', async () => {
        const calls: [string, unknown][] = [];
        const desk: DesktopBridge = {
            invoke: async <T,>(command: string, args?: Record<string, unknown>) => {
                calls.push([command, args]);
                if (command === 'core_audio_choice') throw new Error('unreadable');
                return undefined as T;
            },
            listen: async () => () => undefined,
        };
        await loadRemembered(desk);
        expect(await changeAudio(session(true, []), 'latency', 10, desk)).toBe(true);
        expect(calls.map(([command]) => command)).not.toContain('core_audio_remember');
        expect(useCoreAudioSettings.getState().refused).toMatch(/could not read what it remembers/);
    });
});
