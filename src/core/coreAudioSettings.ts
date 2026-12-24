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
import { parseAudioLine, parseInputLine, routesOf, type CoreDevice } from './coreLive';
import { coreLevelsSent, useCoreLive } from './coreLiveStore';
import { tauriBridge, type DesktopBridge } from './desktopBridge';
import { inDesktopCore } from './coreSwitch';

/** What can be changed while the patch runs. */
type AudioChange = 'device' | 'input' | 'rate' | 'latency';

/** The choice the desktop app remembers for the next start of the engine. Absent is the engine's default. */
export interface AudioChoice {
    device?: string;
    input?: string;
    rate?: number;
    latencyMs?: number;
    /** The latency found by itself, which the engine starts at when none was chosen: after a crash in a set too. */
    foundMs?: number;
}

interface CoreAudioSettingsState {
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
export const LOW_LATENCY_MS = 5;
/** The latency a card that is played directly begins at: two turns of 32 frames at 48 kHz. */
export const DIRECT_LATENCY_MS = 1.3;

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

/** The read of the remembered choice under way, which a write waits for. */
let reading: Promise<void> | null = null;

/** Read the choice the desktop app remembers. Nothing outside the desktop app. */
export function loadRemembered(bridge: DesktopBridge | null = inDesktopCore() ? tauriBridge() : null): Promise<void> {
    if (!bridge) return Promise.resolve();
    reading = (async () => {
        try {
            const choice = await bridge.invoke<AudioChoice>('core_audio_choice');
            useCoreAudioSettings.setState({ remembered: choice ?? {} });
        } catch {
            // An app without the command remembers nothing: the panel shows what plays.
        }
    })();
    return reading;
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
    if (what === 'input' && session.openInput) {
        useCoreAudioSettings.setState({ refused: null });
        try {
            // Another choice since: that one says how it went.
            if (!(await session.openInput(String(value)))) return true;
        } catch (error) {
            useCoreAudioSettings.setState({ refused: error instanceof Error ? error.message : String(error) });
            return false;
        }
    }
    useCoreAudioSettings.setState({ changing: what, refused: null });
    const levels = what === 'device' ? coreLevelsSent() : null;
    if (levels) await levels;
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
    void listDevices(session);
    // The pickers stay shut until the choice is written, so that a second
    // change cannot write over the first.
    if (bridge) await remember(bridge, what, value, audio?.rate);
    useCoreAudioSettings.setState({ changing: null });
    return true;
}

/** The picker's item that stands for the main output. */
export const MAIN_OUTPUT = '';

/**
 * The outputs a node's picker offers: the main output first, then every one
 * the engine listed but the null device and the one the main output plays
 * on (a route there is the main output). A device chosen that is not listed
 * now (unplugged) is still shown as chosen.
 */
export function routeItems(outputs: readonly { name: string; current: boolean }[], routed: string | undefined): { id: string; label: string }[] {
    const listed = outputs.filter((device) => device.name !== 'null' && !device.current);
    const items = [{ id: MAIN_OUTPUT, label: 'Main output' }, ...listed.map((device) => ({ id: device.name, label: device.name }))];
    if (routed && !items.some((item) => item.id === routed)) items.push({ id: routed, label: routed });
    return items;
}

/** The output that is headphones by its name, where there is just one and the main sound is not on it. */
export function headphonesIn(outputs: readonly { name: string; current: boolean }[]): string | undefined {
    const named = outputs.filter(({ name, current }) => !current && /headphone|headset|earphone|earbud|airpods|kopfh/i.test(name));
    return named.length === 1 ? named[0]!.name : undefined;
}

/**
 * Play the `audio.out` node `node` on an output of its own (a name as
 * `devices` listed it), or on the main output again with `null`. The engine
 * keeps the choice on this computer; it is not an edit. Resolves to why the
 * engine refused it, or `null` once it took it.
 */
export async function routeOutput(session: CoreSession | null, node: string, device: string | null): Promise<string | null> {
    if (!session) return 'no engine';
    const answer = await session.route(node, device);
    if (!answer.ok) return answer.gone ? 'the engine went away before it answered' : answer.reasons.join(' ') || 'the engine refused it';
    useCoreLive.setState({ routes: routesOf(answer.lines) });
    return null;
}

async function refreshAudio(session: CoreSession): Promise<void> {
    const answer = await session.request('audio');
    if (!answer.ok) return;
    const line = answer.lines.find((l) => l.head === 'audio');
    const input = answer.lines.find((l) => l.head === 'input');
    useCoreLive.setState({ audio: line ? parseAudioLine(line.rest) : null, input: input ? parseInputLine(input.rest) : null, audioKnown: true });
}

/**
 * The choice after a change the engine took. `rate` is the rate it plays at
 * now: a device that cannot play at the remembered rate is opened at its
 * own, and that is what the next start asks of it.
 */
export function nextChoice(was: AudioChoice, what: AudioChange, value: string | number, rate?: number): AudioChoice {
    const next: AudioChoice = { ...was };
    const name = String(value);
    switch (what) {
        case 'device':
            if (name === 'default') delete next.device;
            else next.device = name;
            if (next.rate !== undefined && rate !== undefined && rate !== next.rate) next.rate = rate;
            break;
        case 'input':
            if (name === 'off') delete next.input;
            else next.input = name;
            break;
        case 'rate':
            next.rate = Number(value);
            break;
        case 'latency':
            // Kept even at the engine's default: a latency chosen by hand is
            // a choice, and the USB default must never override it.
            next.latencyMs = Number(value);
            break;
    }
    return next;
}

/** What the app remembers, read first when it was not yet; `null` when it cannot be read. */
async function rememberedNow(bridge: DesktopBridge): Promise<AudioChoice | null> {
    if (reading) await reading;
    const known = useCoreAudioSettings.getState().remembered;
    if (known) return known;
    try {
        const choice = (await bridge.invoke<AudioChoice>('core_audio_choice')) ?? {};
        useCoreAudioSettings.setState({ remembered: choice });
        return choice;
    } catch {
        return null;
    }
}

/** Have the next start of the engine begin at a latency found by itself. It is no choice of the player's. */
export async function rememberFound(ms: number, bridge: DesktopBridge | null = inDesktopCore() ? tauriBridge() : null): Promise<void> {
    const was = bridge && await rememberedNow(bridge);
    if (!bridge || !was || was.foundMs === ms) return;
    const choice = { ...was, foundMs: ms };
    try {
        await bridge.invoke('core_audio_remember', { choice });
        useCoreAudioSettings.setState({ remembered: choice });
    } catch {
        // It is found again after the next start.
    }
}

async function remember(bridge: DesktopBridge, what: AudioChange, value: string | number, rate?: number): Promise<void> {
    const was = await rememberedNow(bridge);
    if (!was) {
        // Writing a choice made from nothing would forget the rest of it.
        useCoreAudioSettings.setState({ refused: 'it plays there now, but the app could not read what it remembers, so the next start will not' });
        return;
    }
    const choice = nextChoice(was, what, value, rate);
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
    reading = null;
    useCoreAudioSettings.setState(EMPTY);
}
