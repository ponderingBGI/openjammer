import { afterEach, describe, expect, it } from 'vitest';
import type { CoreSession } from '../CoreSession';
import type { DesktopBridge } from '../desktopBridge';
import { _resetCoreAudioSettings, bufferFor, changeAudio, loadRemembered, nextChoice, useCoreAudioSettings } from '../coreAudioSettings';
import { useCoreLive } from '../coreLiveStore';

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

function session(ok: boolean, asked: string[]): CoreSession {
    return {
        changeAudio: async (what: string, value: string | number) => {
            asked.push(`${what} ${value}`);
            return ok
                ? { audio: { device: 'Card', rate: 48000, latencyMs: 10 }, input: null, answer: { ok: true, lines: [], reasons: [] } }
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

    it('remembers what changed, and forgets what is the engine default', () => {
        let choice = nextChoice({}, 'device', 'USB Audio');
        choice = nextChoice(choice, 'input', 'Mic');
        choice = nextChoice(choice, 'rate', 96000);
        choice = nextChoice(choice, 'latency', 10);
        expect(choice).toEqual({ device: 'USB Audio', input: 'Mic', rate: 96000, latencyMs: 10 });
        choice = nextChoice(choice, 'device', 'default');
        choice = nextChoice(choice, 'input', 'off');
        choice = nextChoice(choice, 'latency', 40);
        expect(choice).toEqual({ rate: 96000 });
        expect(bufferFor(40)).toBe('balanced');
        expect(bufferFor(18)).toBe('interactive');
        expect(bufferFor(200)).toBe('playback');
    });

    it('moves the patch, and the desktop app remembers it for the next start', async () => {
        const calls: [string, unknown][] = [];
        const desk = bridge(calls, { rate: 44100 });
        await loadRemembered(desk);
        expect(useCoreAudioSettings.getState().remembered).toEqual({ rate: 44100 });
        const asked: string[] = [];
        expect(await changeAudio(session(true, asked), 'device', 'Card', desk)).toBe(true);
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
});
