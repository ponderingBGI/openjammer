import { useEffect, useRef } from 'react';
import { useAudioStore } from '../store/audioStore';
import { detectLowLatencyDevice } from '../utils/audioDeviceDetection';
import { isCoreMode, inDesktopCore } from '../core/coreSwitch';
import { useCoreLive } from '../core/coreLiveStore';
import { useCoreRuntime } from '../core/coreRuntime';
import { LOW_LATENCY_MS, changeAudio, loadRemembered, useCoreAudioSettings, type AudioChoice } from '../core/coreAudioSettings';
import type { CoreAudio } from '../core/coreLive';

/**
 * Whether the core should be moved to Low latency now (A4): the engine plays
 * on a USB / pro interface (by the name `audio` gives), at a longer latency,
 * nothing sounds, records or rolls, the player has made no choice of their
 * own (this session's toggle, or a latency the desktop app remembers), and
 * this device was not tried before.
 */
export function shouldDefaultToLowLatency(
    audio: CoreAudio | null,
    userSet: boolean,
    remembered: AudioChoice | null,
    tried: ReadonlySet<string>,
): boolean {
    if (!audio || userSet || remembered?.latencyMs !== undefined || tried.has(audio.device)) return false;
    if (!detectLowLatencyDevice(audio.device)) return false;
    if ((audio.askedMs ?? audio.latencyMs) <= LOW_LATENCY_MS) return false;
    // Reopening the card is a moment of silence: only while nobody hears it,
    // as the old engine made its context low-latency only at the start.
    // An engine that cannot say whether it sounds is left alone.
    return audio.sounding === false && audio.recording === 0 && audio.rolling === 0;
}

/**
 * The core's half of {@link useUsbLowLatencyDefault}: with a USB interface the
 * engine runs at Low latency by default, as the old engine did. Strictly a
 * default: an explicit choice wins, each device is tried once a session, and
 * the card is moved only while the patch is silent. In the desktop app the
 * change is remembered like any other, so the next start begins there.
 */
export function useCoreUsbLowLatencyDefault(): void {
    const core = isCoreMode();
    const audio = useCoreLive((s) => s.audio);
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const live = useCoreRuntime((s) => s.status === 'live');
    const userSet = useAudioStore((s) => s.lowLatencyUserSet);
    const remembered = useCoreAudioSettings((s) => s.remembered);
    // A change of the player's in flight (a device just chosen) is still
    // writing what the app remembers: wait for it, or the two writes race.
    const changing = useCoreAudioSettings((s) => s.changing);
    const tried = useRef(new Set<string>());
    const desktop = core && inDesktopCore();

    useEffect(() => {
        if (desktop) void loadRemembered();
    }, [desktop]);

    useEffect(() => {
        if (!core || !live || !session) return;
        // In the desktop app wait for the remembered choice, which may be the player's own.
        if (desktop && remembered === null) return;
        if (changing !== null) return;
        if (!shouldDefaultToLowLatency(audio, userSet, remembered, tried.current)) return;
        tried.current.add(audio!.device);
        void changeAudio(session, 'latency', LOW_LATENCY_MS);
    }, [core, desktop, live, session, audio, userSet, remembered, changing]);
}
