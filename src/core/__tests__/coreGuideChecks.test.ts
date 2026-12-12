/**
 * The low-latency guide's checks on the core (O3): interfaces from `devices`,
 * sound and latency from `audio`, with the fake engine.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { coreAudioCheck, coreExternalDevices, coreLatencyInfo } from '../coreGuideChecks';
import { CORE_AUDIO, connectAsPage, diagnosticEngine } from './diagnosticEngine';
import { useCoreRuntime } from '../coreRuntime';

afterEach(() => useCoreRuntime.setState({ binding: null, status: 'idle' }));

function engineWith(audio: string[]) {
    const engine = diagnosticEngine();
    const base = engine.reply!;
    engine.reply = (line) => {
        if (line === 'devices') {
            return [
                'output "null" default=no current=no channels=2 rate=48000 rates=48000',
                'output "Built-in Speakers" default=yes current=no channels=2 rate=48000 rates=44100,48000',
                'output "Scarlett 2i2 USB" default=no current=yes channels=2 rate=48000 rates=44100,48000,96000',
                'input "Scarlett 2i2 USB" default=no current=no channels=2 rate=48000 rates=48000',
            ];
        }
        if (line === 'audio') return audio;
        return base(line);
    };
    return engine;
}

describe('the low-latency guide on the core', () => {
    it('finds the USB interface among the engine’s devices', async () => {
        const session = await connectAsPage(engineWith([`audio ${CORE_AUDIO}`]));
        const found = await coreExternalDevices(session);
        expect(found.map((d) => `${d.kind} ${d.label}`)).toEqual(['audiooutput Scarlett 2i2 USB', 'audioinput Scarlett 2i2 USB']);
        session.close();
    });

    it('reads the latency and the input’s share of a round trip from `audio`', async () => {
        const session = await connectAsPage(engineWith([`audio ${CORE_AUDIO}`, 'input device="Scarlett 2i2 USB" rate=48000 channels=2 period=256 latency_ms=6.0 taken=1000 dropped=0']));
        expect(await coreLatencyInfo(session)).toEqual({ baseLatency: 10, outputLatency: 6, totalLatency: 16, sampleRate: 48000 });
        expect(await coreAudioCheck(session)).toMatchObject({ success: true, message: 'Playing on Scarlett 2i2 USB at 48000 Hz' });
        session.close();
    });

    it('tells a card held silent and one not played yet from one that plays', async () => {
        const plays = await connectAsPage(engineWith([`audio ${CORE_AUDIO}`]));
        expect(await coreAudioCheck(plays)).not.toHaveProperty('held');
        plays.close();
        const held = await connectAsPage(engineWith([`audio ${CORE_AUDIO.replace('muted=no', 'muted=yes')}`]));
        expect(await coreAudioCheck(held)).toMatchObject({ success: true, held: 'silent' });
        held.close();
        const unplayed = await connectAsPage(engineWith([`audio ${CORE_AUDIO.replace('played=96000', 'played=0')}`]));
        expect(await coreAudioCheck(unplayed)).toMatchObject({ success: false, held: 'unplayed' });
        unplayed.close();
    });

    it('tells an engine that gave no answer from one with no output', async () => {
        expect(await coreAudioCheck(null)).toMatchObject({ success: false, offline: true });
        const session = await connectAsPage(engineWith(['audio off']));
        expect((await coreAudioCheck(session)).offline).toBeUndefined();
        session.close();
    });

    it('says when no sound input is open, rather than a 0 ms input', async () => {
        const session = await connectAsPage(engineWith([`audio ${CORE_AUDIO}`]));
        expect(await coreLatencyInfo(session)).toEqual({ baseLatency: 10, outputLatency: 0, totalLatency: 10, sampleRate: 48000, noInput: true });
        session.close();
    });

    it('says when nothing plays, and when the engine is not there', async () => {
        const session = await connectAsPage(engineWith(['audio off sounding=no recording=0 rolling=0']));
        expect(await coreAudioCheck(session)).toMatchObject({ success: false, message: expect.stringContaining('no sound card') });
        await expect(coreLatencyInfo(session)).rejects.toThrow('no sound card');
        session.close();
        // The null device is no sound card either, whatever latency it runs at.
        const nowhere = await connectAsPage(engineWith([`audio ${CORE_AUDIO.replace('device="Scarlett 2i2 USB"', 'device="null"')}`]));
        await expect(coreLatencyInfo(nowhere)).rejects.toThrow('no sound card');
        nowhere.close();
        expect(await coreAudioCheck(null)).toMatchObject({ success: false, message: 'The engine is not connected' });
        await expect(coreExternalDevices(null)).rejects.toThrow('not connected');
    });
});
