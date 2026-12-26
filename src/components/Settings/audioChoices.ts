/** What can be chosen for the sound, as the panel of the settings and the search window both show it. */

import type { CoreAudio, CoreDevice, CoreInput } from '../../core/coreLive';
import type { AudioChoice } from '../../core/coreAudioSettings';
import { detectLowLatencyDevice } from '../../utils/audioDeviceDetection';

/** The null device: it plays nothing (for computers without a sound card). */
export const NULL = 'null';

/** What follows the computer's own choice. On Linux that is a device by itself, listed under this very name. */
const SYSTEM = 'System Default';
const systemItem = (device: string | undefined) => ({ id: 'default', label: device && device !== SYSTEM ? `${SYSTEM} (${device})` : SYSTEM });

const COMMON_RATES = [44_100, 48_000, 96_000];

export const deviceLabel = (name: string): string => (name === NULL ? 'None (plays nothing)' : name);

interface Devices {
    value: string;
    items: { id: string; label: string; lowLatency?: boolean }[];
}

const listed = (devices: readonly CoreDevice[]) => devices
    .filter((d) => d.name !== NULL && d.name !== SYSTEM)
    .map((d) => ({ id: d.name, label: d.name, lowLatency: detectLowLatencyDevice(d.name) }));

/** A device in use that the list does not have (one that is away) is still shown. */
const withUsed = ({ value, items }: Devices, device: string | undefined): Devices =>
    ({ value, items: device === undefined || items.some((item) => item.id === value) ? items : [...items, { id: device, label: device }] });

export function outputsToChoose(audio: CoreAudio | null, outputs: readonly CoreDevice[], remembered: AudioChoice | null): Devices {
    const own = outputs.find((d) => d.isDefault)?.name;
    const follows = !audio || audio.device === SYSTEM || (remembered !== null && remembered.device === undefined && audio.device === own);
    return withUsed({ value: follows ? 'default' : audio.device, items: [systemItem(own), ...listed(outputs), { id: NULL, label: deviceLabel(NULL) }] }, audio?.device);
}

export function inputsToChoose(input: CoreInput | null, inputs: readonly CoreDevice[], remembered: AudioChoice | null): Devices {
    const own = inputs.find((d) => d.isDefault)?.name;
    const follows = input && (input.device === SYSTEM || (remembered?.input === 'default' && input.device === own));
    return withUsed({ value: !input ? 'off' : follows ? 'default' : input.device, items: [{ id: 'off', label: 'No input' }, systemItem(own), ...listed(inputs), { id: NULL, label: 'Silence (null)' }] }, input?.device);
}

/** The rates of the card that plays, and the one it plays at. */
export function ratesToChoose(audio: CoreAudio | null, outputs: readonly CoreDevice[]): number[] {
    const current = outputs.find((d) => d.current);
    return [...new Set([...(current?.rates.length ? current.rates : COMMON_RATES), ...(audio ? [audio.rate] : [])])].sort((a, b) => a - b);
}
