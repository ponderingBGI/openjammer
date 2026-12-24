/**
 * The worker's end: the engine that makes the pictures of a page
 * (`pictureLink.ts` has the audio thread's). It holds the patch as the one
 * that sounds does, runs the ticks it is asked for, and shows a picture to
 * whoever asks the page for it.
 */

import { WebEngine, modulesFor, type Photo, type WebKind } from './webEngine';
import type { FromPictures, ToPictures } from './pictureLink';
import type { CameraGives, CameraWant } from './webCameras';
import { pixelsAnswer, shrinkPicture } from './webPixels';
import { unquoteText } from '../protocol';

/** From the page: a picture to follow, by a number of its own, or a request to answer; and a file's bytes. */
export type PageAsks =
    | { type: 'follow'; id: number; ref: string; side: number }
    /** The page drew the last one: it takes the next. */
    | { type: 'seen'; id: number }
    | { type: 'leave'; id: number }
    | { type: 'ask'; id: number; line: string }
    | { type: 'give'; hash: string; bytes: Uint8Array }
    | CameraGives;
/** And back. A picture of no size is an output that holds none. */
export type PageHears =
    | { type: 'picture'; id: number; width: number; height: number; rgba: Uint8ClampedArray<ArrayBuffer>; mark: number }
    | { type: 'answer'; id: number; text: string }
    | { type: 'lacking'; hashes: string[] }
    /** The nodes that want a camera, all of them, when one of them changed. */
    | { type: 'cameras'; wants: CameraWant[] }
    /** The last frame of this node was taken. */
    | { type: 'took'; node: string };

interface Ends {
    sound(message: FromPictures, transfer?: Transferable[]): void;
    page(message: PageHears, transfer?: Transferable[]): void;
    photo(file: Uint8Array<ArrayBuffer>): Promise<Photo>;
    /** The pixels of a camera's frame, its longest side at most `side`. */
    camera(frame: ImageBitmap, side: number): Pixels;
}

interface Pixels {
    width: number;
    height: number;
    rgba: Uint8Array;
}

/** A picture somebody looks at. */
interface Followed {
    ref: string;
    side: number;
    /** The number of the picture last sent. */
    mark: number;
    /** That one is not drawn yet. */
    waits: boolean;
}

/** How long after an edit it is asked which nodes still want a camera. */
const LOOK_MS = 100;

/** How long a question about a node that is not known here waits for the edit that makes it: the page may ask before the audio thread's word is here. */
const EDIT_MS = 250;

type Question = Extract<PageAsks, { type: 'ask' }>;

export class PictureEngine {
    private readonly engine: WebEngine;
    private readonly ends: Ends;
    private readonly followed = new Map<number, Followed>();
    private reading = false;
    /** What the nodes last wanted of the cameras. */
    private wanted = 'ok';
    private look: ReturnType<typeof setTimeout> | undefined;
    /** Questions of the page that came before the patch did, or null once it is here. */
    private early: Question[] | null = [];
    /** Questions that wait for an edit, and when each is given up. */
    private readonly unknown = new Map<Question, ReturnType<typeof setTimeout>>();

    constructor(engine: ArrayBuffer, kinds: readonly WebKind[], ends: Ends) {
        this.engine = new WebEngine(engine);
        this.ends = ends;
        this.engine.loadKinds(modulesFor(kinds, 'pictures'));
    }

    /** From the audio thread. */
    hear(said: ToPictures): void {
        if (said instanceof ArrayBuffer) {
            const gave = this.engine.tick(new Uint8Array(said));
            this.ends.sound(gave ? gave.buffer : { lost: true }, gave ? [gave.buffer] : []);
            this.passOn();
            for (const [id, one] of this.followed) this.show(id, one);
        } else if ('say' in said) {
            this.engine.say(said.say);
            for (const [asked, givesUp] of this.unknown) {
                if (!this.answer(asked)) continue;
                clearTimeout(givesUp);
                this.unknown.delete(asked);
            }
            // A camera is shut with its last node, though no tick may come then.
            if (this.wanted !== 'ok') this.look ??= setTimeout(() => this.cameras(), LOOK_MS);
        } else if ('hash' in said) this.engine.give(said.hash, said.bytes);
        else {
            this.engine.say(`own load\n${said.own}`);
            this.engine.say(`load\n${said.patch}`);
            this.engine.say(`run ${said.rate} pictures`);
            const early = this.early ?? [];
            this.early = null;
            for (const asked of early) this.ask(asked);
        }
    }

    /** From the page. */
    ask(asked: PageAsks): void {
        if (asked.type === 'camera') {
            this.engine.cameraGave(asked.node, 'said' in asked ? asked.said : this.ends.camera(asked.frame, asked.side));
            if ('frame' in asked) this.ends.page({ type: 'took', node: asked.node });
        } else if (asked.type === 'give') this.engine.give(asked.hash, asked.bytes);
        else if (asked.type === 'ask' && this.early) this.early.push(asked);
        else if (asked.type === 'ask') {
            if (this.answer(asked)) return;
            this.unknown.set(asked, setTimeout(() => {
                this.unknown.delete(asked);
                this.answer(asked, true);
            }, EDIT_MS));
        } else if (asked.type === 'leave') this.followed.delete(asked.id);
        else if (asked.type === 'follow') {
            const one = { ref: asked.ref, side: asked.side, mark: 0, waits: false };
            this.followed.set(asked.id, one);
            this.show(asked.id, one);
        } else {
            const one = this.followed.get(asked.id);
            if (!one) return;
            one.waits = false;
            this.show(asked.id, one);
        }
    }

    /** Answer the page; false when that would be a refusal, which only the `last` try says. */
    private answer(asked: Question, last = false): boolean {
        const text = pixelsAnswer(this.engine, asked.line);
        if (text.endsWith('refused') && !last) return false;
        this.ends.page({ type: 'answer', id: asked.id, text });
        return true;
    }

    /** Send a picture that is followed, when it is another than the last one and that one was drawn. */
    private show(id: number, one: Followed): void {
        if (one.waits) return;
        const now = /^pixels \S+ (\d+)x(\d+) (\d+)$/m.exec(this.engine.say(`pixels ${one.ref} since ${one.mark}`));
        if (!now) return;
        one.mark = Number(now[3]);
        one.waits = true;
        const small = shrinkPicture(this.engine.pixels(), Number(now[1]), Number(now[2]), one.side);
        const rgba = new Uint8ClampedArray(small.rgba);
        this.ends.page({ type: 'picture', id, width: small.width, height: small.height, rgba, mark: one.mark }, [rgba.buffer]);
    }

    /** Say what the nodes want of the page's cameras, when that changed. */
    private cameras(): void {
        clearTimeout(this.look);
        this.look = undefined;
        const wanted = this.engine.cameras();
        if (wanted === this.wanted) return;
        this.wanted = wanted;
        this.ends.page({ type: 'cameras', wants: wantsIn(wanted) });
    }

    /** What the ticks said of their nodes, the bytes they lack, and the photos to decode. */
    private passOn(): void {
        const lines = this.engine.say('told').split('\n').slice(0, -1);
        if (lines.length) {
            const lacking = lines.filter((line) => line.startsWith('missing blob:')).map((line) => line.slice('missing blob:'.length));
            if (lacking.length) this.ends.page({ type: 'lacking', hashes: lacking });
            const told = lines.filter((line) => /^(print|failed|problem) /.test(line));
            if (told.length) this.ends.sound({ told });
        }
        this.cameras();
        if (this.reading) return;
        const file = this.engine.photoWanted();
        if (!file) return;
        this.reading = true;
        void readPhoto(this.engine, file, this.ends.photo).then(() => (this.reading = false));
    }
}

/** The engine's `cameras` answer, read. */
function wantsIn(answer: string): CameraWant[] {
    const lines = [...answer.matchAll(/^camera (\S+) live=([01]) side=(\S+) from=(.*)$/gm)];
    return lines.map(([, node, live, side, from]) => ({ node: node!, live: live === '1', side: Number(side), from: unquoteText(from!) }));
}

/** Decode the file the engine wants and give it the picture, or why there is none. */
export async function readPhoto(engine: WebEngine, file: Uint8Array<ArrayBuffer>, decode: Ends['photo'] = decodePhoto): Promise<void> {
    const photo = await decode(file).catch((error: unknown) => ({ why: error instanceof Error ? error.message : String(error) }));
    engine.photoRead(photo);
}

/** The longest side of a photo in a page: a larger one is made smaller. */
const PHOTO_SIDE = 2048;

/**
 * Decode a photo with the browser: any format it shows, turned upright, its
 * colours taken as sRGB.
 */
export async function decodePhoto(file: Uint8Array<ArrayBuffer>): Promise<Photo> {
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(new Blob([file]), { imageOrientation: 'from-image', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    } catch {
        return { why: 'this browser does not read this file as a picture' };
    }
    const by = Math.min(1, PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * by));
    const height = Math.max(1, Math.round(bitmap.height * by));
    const brush = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    if (!brush) return { why: 'this browser gives a worker nothing to draw on' };
    brush.imageSmoothingQuality = 'high';
    brush.drawImage(bitmap, 0, 0, width, height);
    const said = `${bitmap.width}x${bitmap.height}${by < 1 ? `, made ${width}x${height} to fit ${PHOTO_SIDE}` : ''}`;
    bitmap.close();
    return { width, height, rgba: new Uint8Array(brush.getImageData(0, 0, width, height).data.buffer), said };
}

/** What frames are drawn on to be read, kept from one to the next. */
let paper: OffscreenCanvasRenderingContext2D | null = null;

/** The pixels of a camera's frame. */
export function cameraPixels(frame: ImageBitmap, side: number): Pixels {
    const by = Math.min(1, side / Math.max(frame.width, frame.height));
    const width = Math.max(1, Math.round(frame.width * by));
    const height = Math.max(1, Math.round(frame.height * by));
    paper ??= new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true, alpha: false });
    if (!paper) throw new Error('this browser gives a worker nothing to draw on');
    const { canvas } = paper;
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    paper.drawImage(frame, 0, 0, width, height);
    frame.close();
    return { width, height, rgba: new Uint8Array(paper.getImageData(0, 0, width, height).data.buffer) };
}
