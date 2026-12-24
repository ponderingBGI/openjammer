/**
 * The page's sound input, for its `audio.in` nodes: a microphone, or an
 * interface with a guitar in it. One for the whole patch, as on the desktop
 * (`audio input <name>`), taken as it is: a browser's echo and noise filters
 * are made for calls, and eat an instrument.
 *
 * The browser asks the person before it opens one, and names them only then.
 */

import { whyNoMicrophone } from '../../ai/voice/microphone';
import { INPUTS } from './webEngine';

/** The input that is open. */
export interface InputNow {
    device: string;
    channels: number;
    /** From the air to the page. */
    latencyMs: number;
}

/** One that can be. */
export interface InputDevice {
    name: string;
    isDefault: boolean;
}

/** The parts of the browser used here. */
export interface InputDoor {
    devices: Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices' | 'addEventListener' | 'removeEventListener'> | undefined;
    /** Let the engine hear a stream, until the returned function is called. */
    play(stream: MediaStream): () => void;
}

/** What a browser lists beside the devices: the one it takes itself, under names of their own. */
const STANDS_FOR = new Set(['default', 'communications']);

const asItIs = (device: MediaTrackConstraints = {}): MediaStreamConstraints => ({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: INPUTS }, latency: { ideal: 0 }, ...device } as MediaTrackConstraints,
});

const stop = (stream: MediaStream) => { for (const track of stream.getTracks()) track.stop(); };

export class WebInputs {
    private readonly door: InputDoor;
    private readonly said: (now: InputNow | null, devices: InputDevice[]) => void;
    private now: InputNow | null = null;
    private devices: InputDevice[] = [];
    private shut: (() => void) | null = null;
    /** The one that was pulled out: taken again when it is back. */
    private pulled: string | null = null;
    /** Counts the choices, so that one that opens after another was made is let go. */
    private choices = 0;
    private readonly changed = () => {
        void this.list().then(() => {
            if (this.pulled !== null && this.devices.some(({ name }) => name === this.pulled)) void this.choose(this.pulled).catch(() => undefined);
        });
    };

    /** `said` hears which input is open and which there are, whenever either may have changed. */
    constructor(door: InputDoor, said: (now: InputNow | null, devices: InputDevice[]) => void) {
        this.door = door;
        this.said = said;
        door.devices?.addEventListener('devicechange', this.changed);
        void this.list();
    }

    /**
     * Hear `name` (a listed one, `default` for the browser's own choice, or
     * `off`), and whether that is still the choice once it is open. Fails with
     * why not, in words for a person, and the one before goes on.
     */
    async choose(name: string): Promise<boolean> {
        const choice = ++this.choices;
        if (name === 'off') {
            this.close();
            this.tell();
            return true;
        }
        let stream: MediaStream | null;
        try {
            stream = await this.open(name);
        } catch (error) {
            if (choice !== this.choices) return false;
            throw new Error(whyNoMicrophone(error), { cause: error });
        }
        if (!stream) throw new Error(`${name} is not plugged in.`);
        if (choice !== this.choices) {
            stop(stream);
            return false;
        }
        this.close();
        const track = stream.getAudioTracks()[0]!;
        const quiet = this.door.play(stream);
        this.shut = () => {
            quiet();
            stop(stream);
        };
        await this.list();
        if (choice !== this.choices) return false;
        const { channelCount = 1, latency = 0 } = track.getSettings() as MediaTrackSettings & { latency?: number };
        this.now = { device: this.nameOf(track.label), channels: channelCount, latencyMs: latency * 1000 };
        track.addEventListener('ended', () => {
            if (choice !== this.choices || !this.now) return;
            const { device } = this.now;
            this.close();
            this.pulled = device;
            this.tell();
        });
        this.tell();
        return true;
    }

    /** Shut it, and listen to the browser no more. */
    end(): void {
        this.choices += 1;
        this.close();
        this.door.devices?.removeEventListener('devicechange', this.changed);
    }

    private close(): void {
        this.shut?.();
        this.shut = null;
        this.now = null;
        this.pulled = null;
    }

    private tell(): void {
        this.said(this.now, this.devices);
    }

    private async known(): Promise<MediaDeviceInfo[]> {
        const all = (await this.door.devices?.enumerateDevices().catch(() => null)) ?? [];
        return all.filter((device) => device.kind === 'audioinput' && device.label);
    }

    private async list(): Promise<void> {
        const known = await this.known();
        const own = known.find(({ deviceId }) => deviceId === 'default')?.label ?? '';
        const names = [...new Set(known.filter(({ deviceId }) => !STANDS_FOR.has(deviceId)).map(({ label }) => label))];
        this.devices = names.map((name) => ({ name, isDefault: own.endsWith(name) }));
        this.tell();
    }

    /** The device a track is of. The browser's own choice is called "Default - <its name>", in the person's language. */
    private nameOf(label: string): string {
        return this.devices.find(({ name }) => name === label)?.name ?? this.devices.find(({ name }) => label.endsWith(name))?.name ?? (label || 'Microphone');
    }

    /** The stream of an input, or null while that one is not here. */
    private async open(name: string): Promise<MediaStream | null> {
        const { devices } = this.door;
        // Where a page may not have one at all.
        if (!devices) throw Object.assign(new Error('no input for this page'), { name: 'NotAllowedError' });
        if (name === 'default') return devices.getUserMedia(asItIs());
        const of = async () => (await this.known()).find(({ label, deviceId }) => label === name && !STANDS_FOR.has(deviceId));
        let device = await of();
        if (!device && !(await this.known()).length) {
            // They have no names until the person let the page hear one.
            stop(await devices.getUserMedia(asItIs()));
            device = await of();
        }
        return device ? devices.getUserMedia(asItIs({ deviceId: { exact: device.deviceId } })) : null;
    }
}
