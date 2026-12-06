/**
 * The Settings Audio tab on the core: the sound devices of the engine's
 * computer (`devices`) and moving the running patch to another output, input,
 * rate or latency (`audio device|input|rate|latency`), without restarting it.
 *
 * The engine opens the new device before it lets the old one go, so a refusal
 * changes nothing and is shown as the engine's reason. In the desktop app the
 * choice is remembered by the app (`core_audio_remember`) and the next engine
 * starts on it; in a browser the engine was started by hand, and its own
 * `--device` decides.
 *
 * Light on purpose: the always-loaded settings panel imports it, so it holds
 * the session by type only and reads it from `coreRuntime`.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { parseAudioLine, parseInputLine, type CoreDevice } from './coreLive';
import { useCoreLive } from './coreLiveStore';
import { tauriBridge, type DesktopBridge } from './desktopBridge';
import { inDesktopCore } from './coreSwitch';

/** What can be changed while the patch runs. */
export type AudioChange = 'device' | 'input' | 'rate' | 'latency';

/** The choice the desktop app remembers for the next start of the engine. Absent is the engine's default. */
export interface AudioChoice {
    device?: string;
    input?: string;
    rate?: number;
    latencyMs?: number;
}

export interface CoreAudioSettingsState {
    outputs: CoreDevice[];
    inputs: CoreDevice[];
    /** True once `devices` was answered. */
    listed: boolean;
    /** What is being changed now, if anything. */
    changing: AudioChange | null;
    /** Why the last change was refused, in the engine's words. */
    refused: string | null;
    /** The choice the desktop app remembers; `null` outside it, or before it was read. */
    remembered: AudioChoice | null;
}

const EMPTY: CoreAudioSettingsState = { outputs: [], inputs: [], listed: false, changing: null, refused: null, remembered: null };

export const useCoreAudioSettings = create<CoreAudioSettingsState>(() => EMPTY);

/** The latency the engine runs at when nothing else is asked, in ms (`oj serve`'s default). */
export const ENGINE_LATENCY_MS = 40;

/** What the Low latency toggle asks of the engine, in ms. */
export const LOW_LATENCY_MS = 10;

/** The buffer the engine keeps ahead of the card for each choice, in ms, when Low latency is off. */
export const BUFFER_MS = { interactive: 20, balanced: ENGINE_LATENCY_MS, playback: 80 } as const;

export type BufferChoice = keyof typeof BUFFER_MS;

/** The buffer choice nearest a latency the engine reports. */
export function bufferFor(latencyMs: number): BufferChoice {
    const choices = Object.entries(BUFFER_MS) as [BufferChoice, number][];
    return choices.reduce((best, next) => (Math.abs(next[1] - latencyMs) < Math.abs(best[1] - latencyMs) ? next : best))[0];
}

/** Ask the engine for its devices again. Keeps the last list when it does not answer. */
export async function listDevices(session: CoreSession | null): Promise<void> {
    if (!session) return;
    const said = await session.devices();
    if (!said) return;
    useCoreAudioSettings.setState({ outputs: said.outputs, inputs: said.inputs, listed: true });
}

/** Read the choice the desktop app remembers. Nothing outside the desktop app. */
export async function loadRemembered(bridge: DesktopBridge | null = inDesktopCore() ? tauriBridge() : null): Promise<void> {
    if (!bridge) return;
    try {
        const choice = await bridge.invoke<AudioChoice>('core_audio_choice');
        useCoreAudioSettings.setState({ remembered: choice ?? {} });
    } catch {
        // An app without the command remembers nothing: the panel shows what plays.
    }
}

/**
 * Move the running patch: `device` and `input` take a name from `devices`
 * (`default` for the computer's default; `off` for no input), `rate` Hz and
 * `latency` ms. Resolves to whether the engine took it. What plays now is
 * read into `useCoreLive`; in the desktop app the choice is remembered.
 */
export async function changeAudio(
    session: CoreSession | null,
    what: AudioChange,
    value: string | number,
    bridge: DesktopBridge | null = inDesktopCore() ? tauriBridge() : null,
): Promise<boolean> {
    if (!session) return false;
    useCoreAudioSettings.setState({ changing: what, refused: null });
    const { audio, input, answer } = await session.changeAudio(what, value);
    if (!answer.ok) {
        useCoreAudioSettings.setState({
            changing: null,
            refused: answer.gone ? 'the engine went away before it answered' : answer.reasons.join(' ') || 'the engine refused it',
        });
        // A device that opened and did not start gave way to the old one: show what plays.
        if (!answer.gone) void refreshAudio(session);
        return false;
    }
    useCoreLive.setState({ audio, input, audioKnown: true });
    useCoreAudioSettings.setState({ changing: null });
    void listDevices(session);
    if (bridge) await remember(bridge, what, value);
    return true;
}

async function refreshAudio(session: CoreSession): Promise<void> {
    const answer = await session.request('audio');
    if (!answer.ok) return;
    const line = answer.lines.find((l) => l.head === 'audio');
    const input = answer.lines.find((l) => l.head === 'input');
    useCoreLive.setState({ audio: line ? parseAudioLine(line.rest) : null, input: input ? parseInputLine(input.rest) : null, audioKnown: true });
}

/** The choice after a change the engine took. */
export function nextChoice(was: AudioChoice, what: AudioChange, value: string | number): AudioChoice {
    const next: AudioChoice = { ...was };
    const name = String(value);
    switch (what) {
        case 'device':
            if (name === 'default') delete next.device;
            else next.device = name;
            break;
        case 'input':
            if (name === 'off') delete next.input;
            else next.input = name;
            break;
        case 'rate':
            next.rate = Number(value);
            break;
        case 'latency':
            if (Number(value) === ENGINE_LATENCY_MS) delete next.latencyMs;
            else next.latencyMs = Number(value);
            break;
    }
    return next;
}

async function remember(bridge: DesktopBridge, what: AudioChange, value: string | number): Promise<void> {
    const choice = nextChoice(useCoreAudioSettings.getState().remembered ?? {}, what, value);
    try {
        await bridge.invoke('core_audio_remember', { choice });
        useCoreAudioSettings.setState({ remembered: choice });
    } catch (error) {
        // The engine plays there now; only the next start would not. Say so.
        useCoreAudioSettings.setState({ refused: `it plays there now, but the app could not remember it: ${String(error)}` });
    }
}

/** Test-only: forget everything. */
export function _resetCoreAudioSettings(): void {
    useCoreAudioSettings.setState(EMPTY);
}
