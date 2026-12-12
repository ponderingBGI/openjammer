/**
 * The low-latency guide's checks on the core (O3): the same three questions
 * the browser checks answer with an AudioContext, answered by the engine that
 * plays the patch. Which interfaces are there comes from `devices`, whether
 * sound plays and how late it is from `audio`.
 *
 * On the core the engine opens the card, not the page: so no microphone
 * permission is asked and no test tone is made by the page.
 */

import type { AudioDeviceInfo, AudioTestResult, LatencyInfo } from '../utils/audioLatencyTests';
import { isExternalDevice } from '../utils/audioLatencyTests';
import type { CoreSession } from './CoreSession';
import { parseAudioLine, parseInputLine } from './coreLive';

const NOT_CONNECTED = 'The engine is not connected';

/** The sound interfaces of the engine's computer that look external (USB and the like), outputs and inputs. */
export async function coreExternalDevices(session: CoreSession | null): Promise<AudioDeviceInfo[]> {
    const said = session ? await session.devices() : null;
    if (!said) throw new Error(NOT_CONNECTED);
    const of = (kind: AudioDeviceInfo['kind']) => (d: { name: string; isDefault: boolean }): AudioDeviceInfo => ({
        deviceId: d.name,
        label: d.name,
        kind,
        isDefault: d.isDefault,
        isExternal: true,
    });
    return [
        ...said.outputs.filter((d) => isExternalDevice(d.name)).map(of('audiooutput')),
        ...said.inputs.filter((d) => isExternalDevice(d.name)).map(of('audioinput')),
    ];
}

/**
 * How late the engine's sound is. On the core `baseLatency` is the output's
 * lead (what `audio` calls `latency_ms`), `outputLatency` the sound input's
 * share of a round trip (0 without one, and then `noInput`), and the total
 * their sum.
 */
export async function coreLatencyInfo(session: CoreSession | null): Promise<LatencyInfo & { noInput?: boolean }> {
    const answer = session ? await session.request('audio') : null;
    if (!answer?.ok) throw new Error(NOT_CONNECTED);
    const line = answer.lines.find((l) => l.head === 'audio');
    const audio = line ? parseAudioLine(line.rest) : null;
    // The null device plays nowhere: its latency is no one's to judge.
    if (!audio || audio.device === 'null') throw new Error('The engine plays on no sound card: choose an output in Settings → Audio');
    const inputLine = answer.lines.find((l) => l.head === 'input');
    const input = inputLine ? parseInputLine(inputLine.rest) : null;
    const inputMs = input?.latencyMs ?? 0;
    return {
        baseLatency: audio.latencyMs,
        outputLatency: inputMs,
        totalLatency: audio.latencyMs + inputMs,
        sampleRate: audio.rate,
        ...(input ? {} : { noInput: true }),
    };
}

/**
 * The sound check's answer on the core. `held`: the engine has a card but
 * gives it no sound yet, `unplayed` (open, nothing played) or `silent`
 * (muted until Start); absent when it plays, or when it cannot. `offline`: the
 * engine gave no answer, so nothing is known about its output.
 */
export interface CoreAudioCheck extends AudioTestResult {
    held?: 'unplayed' | 'silent';
    offline?: true;
}

/** Whether the engine plays on a sound card, and has played. */
export async function coreAudioCheck(session: CoreSession | null): Promise<CoreAudioCheck> {
    const answer = session ? await session.request('audio') : null;
    if (!answer?.ok) return { success: false, offline: true, message: NOT_CONNECTED };
    const line = answer.lines.find((l) => l.head === 'audio');
    const audio = line ? parseAudioLine(line.rest) : null;
    if (!audio || audio.device === 'null') {
        return { success: false, message: 'The engine plays on no sound card: choose an output in Settings → Audio' };
    }
    if (audio.played === 0) return { success: false, held: 'unplayed', message: `${audio.device} is open but has not played yet` };
    const muted = audio.muted ? ' (held silent: press Start to hear it)' : '';
    return { success: true, ...(audio.muted ? { held: 'silent' as const } : {}), message: `Playing on ${audio.device} at ${audio.rate} Hz${muted}`, data: audio };
}
