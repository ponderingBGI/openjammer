/** The cameras of a browser that is not here: they see what a test says. */

import type { CameraDoor } from '../webCameras';

interface FakeStream {
    label: string;
    ended: () => void;
    frame: ((picture: HTMLVideoElement) => void) | null;
}

export function fakeCameras(plugged: string[]) {
    const open: FakeStream[] = [];
    const asked: MediaTrackConstraints[] = [];
    let changed: (() => void) | null = null;
    /** The person let the page see a camera: only then have they names. */
    let allowed = false;
    let red = 0;
    const state = {
        open,
        asked,
        /** What `getUserMedia` fails with, or null. */
        fails: null as string | null,
        listening: () => changed !== null,
        /** Every open camera sees this. */
        frame(now: number) {
            red = now;
            for (const stream of [...open]) stream.frame?.({ videoWidth: 1280, videoHeight: 720 } as HTMLVideoElement);
        },
        plug(names: string[]) {
            plugged = names;
            for (const stream of open.filter(({ label }) => !names.includes(label))) {
                open.splice(open.indexOf(stream), 1);
                stream.ended();
            }
            changed?.();
        },
    };
    const devices = {
        enumerateDevices: async () => plugged.map((label) => ({ kind: 'videoinput', label: allowed ? label : '', deviceId: allowed ? label : '' })),
        async getUserMedia({ video }: { video: MediaTrackConstraints }) {
            if (state.fails) throw Object.assign(new Error('no'), { name: state.fails });
            asked.push(video);
            const label = (video.deviceId as { exact: string } | undefined)?.exact ?? plugged[0];
            if (!label || !plugged.includes(label)) throw Object.assign(new Error('no'), { name: 'NotFoundError' });
            allowed = true;
            const stream: FakeStream = { label, ended: () => undefined, frame: null };
            open.push(stream);
            const track = {
                label,
                addEventListener: (_: string, hear: () => void) => (stream.ended = hear),
                applyConstraints: async (now: MediaTrackConstraints) => void asked.push(now),
                stop: () => open.includes(stream) && open.splice(open.indexOf(stream), 1),
            };
            return { stream, getTracks: () => [track], getVideoTracks: () => [track] };
        },
        addEventListener: (_: string, hear: () => void) => (changed = hear),
        removeEventListener: () => (changed = null),
    };
    const door: CameraDoor = {
        devices: devices as unknown as CameraDoor['devices'],
        watch(stream, frame) {
            const fake = (stream as unknown as { stream: FakeStream }).stream;
            fake.frame = frame;
            return () => (fake.frame = null);
        },
        grab: async () => ({ red }) as unknown as ImageBitmap,
    };
    return { ...state, door, set: (now: Partial<Pick<typeof state, 'fails'>>) => Object.assign(state, now) };
}
