/** The settings an agent may read and change: how the engine plays, the theme, and how hard a key strikes. */

import { applyTheme, getSavedThemeId, getThemeById, saveThemeId } from '@openjammer/oj-tokens';
import { changeAudio, listDevices, useCoreAudioSettings } from '../../core/coreAudioSettings';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { useAudioStore } from '../../store/audioStore';
import type { Found } from './runTool';

/** The settings an agent may read and change . */
export interface AskSettingsPatch {
    /** The output to play on, by a name from `outputs` (`default`, `null`). */
    outputDevice?: string;
    /** `off` only: opening a sound input is the person's own choice. */
    inputDevice?: string;
    /** How far the engine runs ahead of the card, in ms (3 to 2000). */
    latencyMs?: number;
    sampleRate?: number;
    themeId?: string;
    /** How hard a key without a velocity of its own strikes. */
    defaultVelocity?: number;
}

async function settingsData(binding: CoreGraphBinding) {
    const session = binding.session;
    const [audio, input] = await Promise.all([session.audio(), session.input()]);
    await listDevices(session);
    const devices = useCoreAudioSettings.getState();
    return {
        outputDevice: audio?.device ?? null,
        sampleRate: audio?.rate ?? null,
        latencyMs: audio?.askedMs ?? audio?.latencyMs ?? null,
        muted: audio?.muted ?? null,
        inputDevice: input?.device ?? null,
        outputs: devices.outputs.map((d) => d.name),
        inputs: devices.inputs.map((d) => d.name),
        themeId: getSavedThemeId(),
        defaultVelocity: useAudioStore.getState().defaultVelocity,
    };
}

export async function readSettings(binding: CoreGraphBinding): Promise<Found> {
    const data = await settingsData(binding);
    const plays = data.outputDevice ? `plays on "${data.outputDevice}" at ${data.sampleRate} Hz, ${data.latencyMs} ms ahead` : 'plays on no sound card';
    return { ok: true, summary: `Settings: the engine ${plays}; theme "${data.themeId}".`, data };
}

/**
 * Change the device, rate and latency the engine plays at (moved while it
 * runs, as the Settings panel moves it), the theme and the default velocity.
 * Opening a sound input is refused: the microphone is the person's to open.
 */
export async function changeSettings(binding: CoreGraphBinding, patch: AskSettingsPatch): Promise<Found> {
    const session = binding.session;
    const applied: string[] = [];
    const refused: string[] = [];
    const audio = await session.audio();
    const { outputDevice: device, inputDevice: input, latencyMs: latency } = patch;
    const move = async (what: 'device' | 'input' | 'rate' | 'latency', value: string | number, key: string) => {
        if (await changeAudio(session, what, value)) applied.push(key);
        else refused.push(`${key}: ${useCoreAudioSettings.getState().refused ?? 'the engine refused it'}`);
    };
    if (device !== undefined && device !== audio?.device) await move('device', device, 'outputDevice');
    if (input !== undefined) {
        if (input === 'off') await move('input', 'off', 'inputDevice');
        else refused.push('inputDevice: opening a sound input is the person\'s own choice (Settings, Audio); the agent may only turn it off');
    }
    if (patch.sampleRate !== undefined && patch.sampleRate !== audio?.rate) await move('rate', patch.sampleRate, 'sampleRate');
    if (latency !== undefined && latency !== (audio?.askedMs ?? audio?.latencyMs)) {
        // Asked for by a person: it no longer finds itself.
        useAudioStore.getState().setLowLatencyUserSet(true);
        await move('latency', latency, 'latencyMs');
    }
    if (patch.themeId !== undefined && patch.themeId !== getSavedThemeId()) {
        const theme = getThemeById(patch.themeId);
        if (theme) {
            applyTheme(theme);
            saveThemeId(theme.id);
            applied.push('themeId');
        } else refused.push(`themeId: there is no theme '${patch.themeId}'`);
    }
    if (typeof patch.defaultVelocity === 'number' && patch.defaultVelocity !== useAudioStore.getState().defaultVelocity) {
        useAudioStore.getState().setDefaultVelocity(patch.defaultVelocity);
        applied.push('defaultVelocity');
    }
    const data = { applied, refused, settings: await settingsData(binding) };
    // Settings are not edits of the patch: Ctrl+Z does not take them back, so the answer says so.
    const summary = applied.length || refused.length
        ? [applied.length ? `Changed ${applied.join(', ')} (not in the undo history: change it back with settings).` : '', refused.length ? `Not changed: ${refused.join('; ')}.` : ''].filter(Boolean).join(' ')
        : 'settings: nothing to change.';
    return { ok: refused.length === 0, summary, data };
}

