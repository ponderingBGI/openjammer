/**
 * The page's cameras, for its `video.in` nodes. The worker that makes the
 * pictures (`pictureEngine.ts`) says which nodes want one; here each camera
 * is opened once, however many nodes take it, and shut when none does. A
 * frame goes to the worker as the browser holds it, and the next one once
 * that was taken: a slow machine sees fewer, never late ones.
 *
 * The browser asks the person before it opens a camera, and names the
 * cameras only then.
 */

/** What a `video.in` node wants. */
export interface CameraWant {
    node: string;
    /** 0 holds the frame it has: the camera stays open and nothing is sent. */
    live: boolean;
    /** The longest side of its frames, in pixels. */
    side: number;
    /** The camera by its name, or empty for any. */
    from: string;
}

/** To the worker: a frame for a node, or what comes in, or why nothing does. */
export type CameraGives = { type: 'camera'; node: string; frame: ImageBitmap; side: number } | { type: 'camera'; node: string; said: string };

/** The parts of the browser used here. */
export interface CameraDoor {
    devices: Pick<MediaDevices, 'getUserMedia' | 'enumerateDevices' | 'addEventListener' | 'removeEventListener'> | undefined;
    /** Show a stream, and call `frame` for each of its pictures until the returned function is called. */
    watch(stream: MediaStream, frame: (picture: HTMLVideoElement) => void): () => void;
    grab(picture: HTMLVideoElement): Promise<ImageBitmap>;
}

const browser: CameraDoor = {
    devices: typeof navigator === 'undefined' ? undefined : navigator.mediaDevices,
    watch(stream, frame) {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        let id = 0;
        const next = () => {
            id = video.requestVideoFrameCallback(() => {
                next();
                frame(video);
            });
        };
        next();
        void video.play().catch(() => undefined);
        return () => {
            video.cancelVideoFrameCallback(id);
            video.srcObject = null;
        };
    },
    grab: (picture) => createImageBitmap(picture),
};

/** A camera that is open, or on its way, or waited for. */
interface Feed {
    from: string;
    nodes: CameraWant[];
    side: number;
    stream: MediaStream | null;
    shut: (() => void) | null;
    said: string;
    opening: boolean;
    gone: boolean;
}

const REFUSED = 'allow the camera in the browser’s settings for this page';

export class WebCameras {
    private readonly give: (message: CameraGives, transfer?: Transferable[]) => void;
    private readonly named: (names: string[]) => void;
    private readonly door: CameraDoor;
    private feeds: Feed[] = [];
    /** Nodes whose last frame the worker has not taken yet. */
    private readonly busy = new Set<string>();
    private readonly changed = () => {
        void this.names();
        for (const feed of this.feeds) if (!feed.stream) void this.open(feed);
    };

    /** `give` sends to the worker, `named` hears the names of the cameras whenever they may have changed. */
    constructor(give: (message: CameraGives, transfer?: Transferable[]) => void, named: (names: string[]) => void, door: CameraDoor = browser) {
        this.give = give;
        this.named = named;
        this.door = door;
        this.door.devices?.addEventListener('devicechange', this.changed);
        void this.names();
    }

    /** The nodes that want a camera now, all of them. */
    want(wants: readonly CameraWant[]): void {
        const feeds: Feed[] = [];
        for (const want of wants) {
            let feed = feeds.find(({ from }) => from === want.from);
            if (!feed) {
                feed = this.feeds.find(({ from }) => from === want.from) ?? { from: want.from, nodes: [], side: 0, stream: null, shut: null, said: '', opening: false, gone: false };
                feed.nodes = [];
                feeds.push(feed);
            }
            feed.nodes.push(want);
        }
        for (const feed of this.feeds) if (!feeds.includes(feed)) this.shut(feed);
        this.feeds = feeds;
        for (const feed of feeds) {
            // What was said is said to a node that is new, too.
            if (feed.said) this.say(feed, feed.said);
            const side = Math.max(...feed.nodes.map((node) => node.side));
            const grew = side > feed.side;
            feed.side = side;
            if (!feed.stream) void this.open(feed);
            else if (grew) void feed.stream.getVideoTracks()[0]?.applyConstraints(sized(side)).catch(() => undefined);
        }
    }

    /** The worker took the last frame of a node. */
    took(node: string): void {
        this.busy.delete(node);
    }

    close(): void {
        for (const feed of this.feeds) this.shut(feed);
        this.feeds = [];
        this.busy.clear();
        this.door.devices?.removeEventListener('devicechange', this.changed);
    }

    private shut(feed: Feed): void {
        feed.gone = true;
        feed.shut?.();
        feed.shut = null;
        for (const track of feed.stream?.getTracks() ?? []) track.stop();
        feed.stream = null;
    }

    private say(feed: Feed, said: string): void {
        feed.said = said;
        for (const { node } of feed.nodes) this.give({ type: 'camera', node, said });
    }

    private async cameras(): Promise<MediaDeviceInfo[]> {
        const all = (await this.door.devices?.enumerateDevices().catch(() => null)) ?? [];
        return all.filter((device) => device.kind === 'videoinput' && device.label);
    }

    private async names(): Promise<void> {
        this.named([...new Set((await this.cameras()).map((device) => device.label))]);
    }

    private async open(feed: Feed): Promise<void> {
        if (feed.opening) return;
        feed.opening = true;
        try {
            const stream = await this.find(feed);
            if (!stream) return this.say(feed, `waiting for ${feed.from}`);
            feed.stream = stream;
            if (feed.gone) return this.shut(feed);
            const track = stream.getVideoTracks()[0]!;
            // Unplugged: the last frame stays, and the same camera is taken again when it is back.
            track.addEventListener('ended', () => {
                if (feed.stream !== stream) return;
                feed.shut?.();
                feed.shut = null;
                feed.stream = null;
                this.say(feed, `waiting for ${track.label || 'a camera'}`);
            });
            feed.shut = this.door.watch(stream, (picture) => void this.frame(feed, track, picture));
            void this.names();
        } catch (error) {
            this.say(feed, whyNot(error));
        } finally {
            feed.opening = false;
        }
    }

    /** The stream of the camera a feed is from, or null while that one is not here. */
    private async find({ from, side }: Feed): Promise<MediaStream | null> {
        const { devices } = this.door;
        if (!devices) throw new Error('this browser gives a page no camera');
        const open = (device: MediaTrackConstraints) => devices.getUserMedia({ audio: false, video: { ...sized(side), ...device } });
        if (!from) return open({});
        const known = await this.cameras();
        const named = known.find((device) => device.label === from);
        if (named) return open({ deviceId: { exact: named.deviceId } });
        if (known.length) return null;
        // Cameras have no names until the person let the page see one.
        const any = await open({});
        if (any.getVideoTracks()[0]?.label === from) return any;
        for (const track of any.getTracks()) track.stop();
        const one = (await this.cameras()).find((device) => device.label === from);
        return one ? open({ deviceId: { exact: one.deviceId } }) : null;
    }

    private async frame(feed: Feed, track: MediaStreamTrack, picture: HTMLVideoElement): Promise<void> {
        const said = `${track.label || 'Camera'} ${picture.videoWidth}x${picture.videoHeight}`;
        if (feed.said !== said) this.say(feed, said);
        for (const { node, live, side } of feed.nodes) {
            if (!live || this.busy.has(node)) continue;
            this.busy.add(node);
            const frame = await this.door.grab(picture).catch(() => null);
            if (frame) this.give({ type: 'camera', node, frame, side }, [frame]);
            else this.busy.delete(node);
        }
    }
}

const sized = (side: number): MediaTrackConstraints => ({ width: { ideal: side }, frameRate: { ideal: 30 } });

/** Why the browser gave no camera, in words a person can act on. */
function whyNot(error: unknown): string {
    const name = error instanceof Error ? error.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') return REFUSED;
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no camera is plugged in';
    if (name === 'NotReadableError') return 'another program uses the camera';
    return error instanceof Error ? error.message : String(error);
}
