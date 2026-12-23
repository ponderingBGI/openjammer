/** The microphone: open only while somebody talks, and silence is nothing said. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listen, loudest, whyNoMicrophone } from '../microphone';

const track = { stop: vi.fn() };
let said: Float32Array;
class Recorder {
    state = 'inactive';
    mimeType = 'audio/webm';
    ondataavailable: (event: { data: Blob }) => void = () => {};
    onstop: () => void = () => {};
    start() {
        this.state = 'recording';
    }
    stop() {
        this.state = 'inactive';
        this.ondataavailable({ data: new Blob(['sound']) });
        this.onstop();
    }
}
const voice = (seconds: number, level: number) => Float32Array.from({ length: seconds * 16_000 }, (_, i) => level * Math.sin(i / 8));

beforeEach(() => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
    vi.stubGlobal('MediaRecorder', Recorder);
    vi.stubGlobal('AudioContext', class {
        createAnalyser = () => ({ fftSize: 0, getFloatTimeDomainData: (into: Float32Array) => into.set(said.subarray(0, into.length)) });
        createMediaStreamSource = () => ({ connect: () => {} });
        close = async () => {};
    });
    vi.stubGlobal('OfflineAudioContext', class {
        decodeAudioData = async () => ({ getChannelData: () => said });
    });
    track.stop.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('the microphone', () => {
    it('hands over what was said, and is closed again', async () => {
        said = voice(1, 0.2);
        const listening = await listen();
        expect(listening.level()).toBeGreaterThan(0.5);
        expect(track.stop).not.toHaveBeenCalled();
        expect(await listening.stop()).toHaveLength(16_000);
        expect(track.stop).toHaveBeenCalledOnce();
    });

    it('hands over nothing for a quiet room, or for a click', async () => {
        said = voice(1, 0.002);
        expect(await (await listen()).stop()).toBeNull();
        said = voice(0.1, 0.5);
        expect(await (await listen()).stop()).toBeNull();
    });

    it('is closed when what was said is not wanted', async () => {
        (await listen()).cancel();
        expect(track.stop).toHaveBeenCalledOnce();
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
