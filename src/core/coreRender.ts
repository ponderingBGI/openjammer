/**
 * A song exported as sound on the core: the engine renders the patch and its
 * song to a file (`render song ...`) on a thread of its own while it plays on,
 * keeps the file in `<patch>.blobs` named by its hash, and tells every client
 * how far it got (`render <n> progress`), what it has to say (`render <n> note`)
 * and what came of it (`rendered <n> ...`, `render <n> failed`, `render <n>
 * cancelled`). See `core/docs/service.md`, "Rendering to a file".
 *
 * {@link renderSong} asks for one render and follows only the news of the
 * render it started: another page's render is heard by every client too, and
 * is not this one's. The engine renders one at a time; a second request is
 * refused with the engine's reason, which comes back as it is.
 *
 * The file is not moved here. The desktop app copies it from the path the
 * engine gives ({@link saveRenderOnDesktop}); a page fetches its bytes
 * (`fetch <hash>`, at most 256 MiB, {@link fetchRender}).
 */

import type { CoreAnswer, CoreSession } from './CoreSession';
import { toBase64 } from './base64';
import { fetchBlob } from './coreSamples';
import { songId } from './coreSongNotes';
import type { Rendered, RenderNews } from './coreRenderNews';

export { parseRenderNews, type Rendered } from './coreRenderNews';

/** What to render: a song to its end and a tail after it, or so many seconds. */
export interface RenderAsk {
    length: 'song' | number;
    /** Seconds after the song's end, or `auto` (until the sound stays below -84 dB a quarter second, at most 30 s). */
    tail?: number | 'auto';
    rate?: number;
    bits?: '16' | '24' | '32f';
    format?: 'wav' | 'flac';
    /** The tracks of the song that are heard, by their ids, and without the master. */
    only?: string | readonly string[];
    /** The second the file begins at, for one who listens to a part. Such a file is not kept. */
    from?: number;
    /** The beat a song is rendered up to. */
    until?: number;
    /** A name for people, which the blob constant carries; letters, digits, `.`, `_` and `-` are kept. */
    name?: string;
}

/** How a render asked for here ended. */
export type RenderOutcome =
    | { status: 'rendered'; rendered: Rendered; notes: string[] }
    | { status: 'failed'; why: string; notes: string[] }
    | { status: 'cancelled'; notes: string[] }
    /** The engine refused the request (one render runs already, a setting it does not take): its reasons as said. */
    | { status: 'refused'; reasons: string[] }
    /** The connection went away before the render ended. */
    | { status: 'gone'; reasons: string[] };

/** What to do while a render runs. */
export interface RenderFollow {
    /** The engine took the request: the render's number. */
    onStarted?: (id: number) => void;
    onProgress?: (fraction: number, seconds: number) => void;
    onNote?: (text: string) => void;
}

/** The most a page may fetch of a render (`fetch` gives at most 256 MiB). */
export const FETCH_LIMIT = 256 * 1024 * 1024;

/** A name the engine takes in `name=` and a blob constant holds: no spaces, no folders. */
export function renderName(name: string): string {
    const plain = name.trim().replace(/\s+/g, '_').replace(/[^A-Za-z0-9._-]/g, '').replace(/^\.+/, '').slice(0, 200);
    return plain || 'song';
}

/** To the microsecond, which is less than a frame at any rate. */
const seconds = (value: number) => String(Math.max(0, Math.round(value * 1e6) / 1e6));

/** The request line for a render. */
export function renderLine(ask: RenderAsk): string {
    const parts = ['render', ask.length === 'song' ? 'song' : seconds(ask.length)];
    if (ask.tail !== undefined) parts.push(`tail=${ask.tail === 'auto' ? 'auto' : seconds(ask.tail)}`);
    if (ask.rate !== undefined) parts.push(`rate=${Math.round(ask.rate)}`);
    if (ask.bits) parts.push(`bits=${ask.bits}`);
    if (ask.format) parts.push(`format=${ask.format}`);
    if (ask.only !== undefined) parts.push(`only=${[ask.only].flat().map((id) => songId(id)).join(',')}`);
    if (ask.from !== undefined) parts.push(`from=${seconds(ask.from)}`);
    if (ask.until !== undefined) parts.push(`until=${seconds(ask.until)}`);
    if (ask.name !== undefined) parts.push(`name=${renderName(ask.name)}`);
    return parts.join(' ');
}

/**
 * Ask the engine for one render and follow it to its end. Never throws: a
 * refusal, a failure, a cancel or a lost connection is the outcome. The news
 * of a render someone else started is left alone.
 */
export function renderSong(session: CoreSession, ask: RenderAsk, follow: RenderFollow = {}): Promise<RenderOutcome> {
    return new Promise((resolve) => {
        let id: number | null = null;
        // News can come before the answer is read: kept until the number is known.
        const early: Array<{ id: number; news: RenderNews }> = [];
        const notes: string[] = [];
        let ended = false;
        const end = (outcome: RenderOutcome) => {
            if (ended) return;
            ended = true;
            stopNews();
            stopStatus();
            resolve(outcome);
        };
        const take = (news: RenderNews) => {
            switch (news.kind) {
                case 'progress':
                    follow.onProgress?.(news.fraction, news.seconds);
                    return;
                case 'note':
                    notes.push(news.text);
                    follow.onNote?.(news.text);
                    return;
                case 'rendered':
                    return end({ status: 'rendered', rendered: news.rendered, notes });
                case 'failed':
                    return end({ status: 'failed', why: news.why, notes });
                case 'cancelled':
                    return end({ status: 'cancelled', notes });
            }
        };
        const stopNews = session.on('render', (n, news) => {
            if (id === null) early.push({ id: n, news });
            else if (n === id) take(news);
        });
        const stopStatus = session.on('status', (status) => {
            if (status !== 'live' && id !== null) {
                end({ status: 'gone', reasons: ['the connection to the engine went away while it rendered; the file may still be made beside the patch'] });
            }
        });
        void session.request(renderLine(ask)).then((answer: CoreAnswer) => {
            if (!answer.ok) {
                if (answer.gone) {
                    // Sent and not answered, the render may have started; never sent, it did not.
                    const lost = answer.unsent
                        ? 'not connected to the engine'
                        : 'the connection to the engine went away before it answered; a render may have started beside the patch';
                    return end({ status: 'gone', reasons: answer.reasons.length ? answer.reasons : [lost] });
                }
                return end({ status: 'refused', reasons: answer.reasons.length ? answer.reasons : ['the engine refused the render'] });
            }
            const started = answer.lines.find((l) => l.head === 'rendering');
            const n = Number(started?.rest.split(' ')[0]);
            if (!Number.isInteger(n) || n <= 0) return end({ status: 'refused', reasons: ['the engine did not say which render it started'] });
            id = n;
            follow.onStarted?.(n);
            for (const heard of early.splice(0)) if (heard.id === n && !ended) take(heard.news);
        });
    });
}

/** Stop the render under way (`render cancel`). Its end comes as `cancelled` to whoever follows it. */
export function cancelRender(session: CoreSession): Promise<CoreAnswer> {
    return session.request('render cancel');
}

/**
 * The bytes of a render, for a page to download. A string says why not: a file
 * over the fetch limit, or one the engine did not give.
 */
export async function fetchRender(session: CoreSession, rendered: Rendered): Promise<Uint8Array | string> {
    if (rendered.bytes > FETCH_LIMIT) {
        return `The file is ${megabytes(rendered.bytes)}, more than the 256 MiB a page can take from the engine. It is on this computer at ${rendered.path}`;
    }
    const bytes = await fetchBlob(session, rendered.hash);
    if (!bytes) return `The engine did not give the file. It is on this computer at ${rendered.path}`;
    return bytes;
}

/** A size as people read it. */
function megabytes(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MiB`;
}

/** The app's `invoke`, as `desktopBridge.ts` hands it. */
type DesktopInvoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * In the desktop app: the system's save dialog, then a copy of the rendered
 * file from the patch's folder of stored bytes to the place chosen. Resolves
 * to that place, or null when the person cancelled. The app copies only a file
 * of that folder, by its path or by its hash alone.
 */
export function saveRenderOnDesktop(invoke: DesktopInvoke, rendered: Pick<Rendered, 'path'>, fileName: string): Promise<string | null> {
    return invoke<string | null>('core_save_render', { file: rendered.path, name: fileName });
}

/** Files to save: where one lies in the patch's folder of stored bytes, or the bytes of one the page made. */
type ToSave = ReadonlyArray<{ fileName: string; file: string | Blob }>;

/** Files as the app takes them: `files` it copies, and `written`, which it is given. */
async function filesToSave(all: ToSave) {
    const files: { file: string; name: string }[] = [];
    const written: { name: string; base64: string }[] = [];
    for (const { fileName: name, file } of all) {
        if (typeof file === 'string') files.push({ file, name });
        else written.push({ name, base64: toBase64(new Uint8Array(await file.arrayBuffer())) });
    }
    return { files, written };
}

/** As {@link saveRenderOnDesktop} for several files: into a new folder `folder`, inside one the person picks. */
export async function saveRendersOnDesktop(invoke: DesktopInvoke, files: ToSave, folder: string): Promise<string | null> {
    return invoke<string | null>('core_save_renders', { ...await filesToSave(files), folder });
}

/** As {@link saveRenderOnDesktop} for one file that is a zip of several, whose names are paths in it. */
export async function savePackedOnDesktop(invoke: DesktopInvoke, files: ToSave, fileName: string): Promise<string | null> {
    return invoke<string | null>('core_save_packed', { ...await filesToSave(files), name: fileName });
}
