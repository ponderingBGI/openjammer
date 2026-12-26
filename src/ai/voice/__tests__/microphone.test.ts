/** The microphone: open only while somebody talks. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loudest, openMicrophone, whyNoMicrophone } from '../microphone';

const track = { stop: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
const getUserMedia = vi.fn(async (_: MediaStreamConstraints) => ({ getTracks: () => [track] }));
type Hears = { onaudioprocess: ((event: object) => void) | null; connect: () => void };
let pieces: Hears;
const voice = (seconds: number, level: number) => Float32Array.from({ length: seconds * 16_000 }, (_, i) => level * Math.sin(i / 8));
const hears = (...sides: Float32Array[]) => pieces.onaudioprocess?.({ inputBuffer: { numberOfChannels: sides.length, getChannelData: (channel: number) => sides[channel] } });

beforeEach(() => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('AudioContext', class {
        sampleRate = 48_000;
        resume = async () => {};
        createScriptProcessor = () => (pieces = { onaudioprocess: null, connect: () => {} });
        createMediaStreamSource = () => ({ connect: () => {} });
        close = async () => {};
    });
    vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe('the microphone', () => {
    it('hands over what it hears until it is closed', async () => {
        const heard: number[] = [];
        const close = await openMicrophone((sound, rate) => heard.push(sound.length, rate), () => {});
        hears(voice(0.1, 0.2));
        expect(heard).toEqual([1600, 48_000]);
        expect(track.stop).not.toHaveBeenCalled();
        close();
        hears(voice(0.1, 0.2));
        expect(heard).toHaveLength(2);
        expect(track.stop).toHaveBeenCalledOnce();
    });

    it('hears a microphone in the second input of an interface', async () => {
        let most = 0;
        await openMicrophone((sound) => (most = Math.max(...sound)), () => {});
        hears(voice(0.1, 0.001), voice(0.1, 0.3));
        expect(most).toBeGreaterThan(0.2);
    });

    it('tells when it was pulled out', async () => {
        const gone = vi.fn();
        await openMicrophone(() => {}, gone);
        expect(track.addEventListener).toHaveBeenCalledWith('ended', gone);
    });

    it('leaves the music as loud as it is: only Chromium takes it out of the voice without turning it down', async () => {
        const asked = async () => {
            (await openMicrophone(() => {}, () => {}))();
            return getUserMedia.mock.lastCall![0].audio;
        };
        expect(await asked()).toMatchObject({ echoCancellation: false });
        vi.stubGlobal('navigator', { mediaDevices: { getUserMedia }, userAgentData: {} });
        expect(await asked()).toMatchObject({ echoCancellation: true });
        // The desktop app plays in a program of its own.
        vi.stubGlobal('__TAURI__', {});
        expect(await asked()).toMatchObject({ echoCancellation: false });
    });

    it('finds the loudest moment, however short', () => {
        const sound = new Float32Array(16_000);
        sound.set(voice(0.05, 0.4), 8_000);
        expect(loudest(sound)).toBeCloseTo(0.28, 1);
    });

    it('says why it does not open', () => {
        expect(whyNoMicrophone(new DOMException('', 'NotAllowedError'))).toContain('not allowed');
        // A page without one has no `mediaDevices` to ask.
        expect(whyNoMicrophone(new TypeError())).toContain('No microphone');
    });
});
