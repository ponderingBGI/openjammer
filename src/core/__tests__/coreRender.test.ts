/**
 * A song exported as sound through the engine (`render song ...`): the request
 * the dialog's settings make, the news of the render this page started
 * (progress, notes, the file, a failure, a cancel) and none of another's, the
 * engine's refusal as it is, and the bytes a page fetches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreSession } from '../CoreSession';
import { cancelRender, fetchRender, FETCH_LIMIT, parseRenderNews, renderLine, renderName, renderSong, type RenderOutcome } from '../coreRender';
import { FakeEngine } from './fakeEngine';

const HASH = 'ab'.repeat(32);
const PATH = '/home/me/songs/p.oj.blobs/' + HASH;
const RENDERED = `rendered 1 blob:${HASH}:First_light.flac "${PATH}" seconds=2.500000 main=2.000000 frames=120000 rate=48000 channels=2 bits=24 format=flac bytes=300000 peak=0.912345 peak_db=-0.80 clipped=3`;

const sessions: CoreSession[] = [];
afterEach(() => {
    for (const session of sessions.splice(0)) session.close();
});

async function page(engine: FakeEngine): Promise<CoreSession> {
    const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false, autoLoad: false });
    sessions.push(session);
    await session.connect();
    return session;
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An engine that starts render 1 when asked, and refuses a second while it runs. */
function rendering(engine: FakeEngine) {
    let running = false;
    engine.reply = (line) => {
        if (line.startsWith('render ') && line !== 'render cancel') {
            if (running) return null;
            running = true;
            return [`rendering 1 ${line.slice('render '.length)}`];
        }
        if (line === 'render cancel') return running ? ['cancelling 1'] : null;
        return null;
    };
    engine.refuse = null;
    return {
        end: () => { running = false; },
        get running() { return running; },
    };
}

describe('the render request', () => {
    it('says the dialog\'s settings as the engine reads them', () => {
        expect(renderLine({ length: 'song', tail: 'auto', rate: 48000, bits: '24', format: 'flac', name: 'First light!.flac' }))
            .toBe('render song tail=auto rate=48000 bits=24 format=flac name=First_light.flac');
        expect(renderLine({ length: 12.5, tail: 2 })).toBe('render 12.5 tail=2');
        // A name is a file name for people: no folders, no spaces, not hidden.
        expect(renderName('../../etc/passwd')).toBe('etcpasswd');
        expect(renderName('  ')).toBe('song');
    });

    it('reads the news lines of a render', () => {
        expect(parseRenderNews('render', '3 progress 0.412 41.20')).toEqual({ id: 3, news: { kind: 'progress', fraction: 0.412, seconds: 41.2 } });
        expect(parseRenderNews('render', '3 note "audio.in in heard silence: a render takes no input"')).toEqual({ id: 3, news: { kind: 'note', text: 'audio.in in heard silence: a render takes no input' } });
        expect(parseRenderNews('render', '3 failed "the song has no clip"')).toEqual({ id: 3, news: { kind: 'failed', why: 'the song has no clip' } });
        expect(parseRenderNews('render', '3 cancelled')).toEqual({ id: 3, news: { kind: 'cancelled' } });
        const done = parseRenderNews('rendered', RENDERED.slice('rendered '.length));
        expect(done?.news).toEqual({
            kind: 'rendered',
            rendered: {
                id: 1, hash: HASH, name: 'First_light.flac', constant: `blob:${HASH}:First_light.flac`, path: PATH,
                seconds: 2.5, main: 2, frames: 120000, rate: 48000, channels: 2, bits: '24', format: 'flac',
                bytes: 300000, peak: 0.912345, peakDb: -0.8, clipped: 3,
            },
        });
        expect(parseRenderNews('render', 'x progress 1')).toBeNull();
    });
});

describe('renderSong', () => {
    it('follows its render\'s progress and notes to the file, and leaves another render\'s news alone', async () => {
        const engine = new FakeEngine();
        const run = rendering(engine);
        const session = await page(engine);
        const progress: number[] = [];
        const notes: string[] = [];
        let started = 0;
        const done = renderSong(session, { length: 'song', tail: 'auto', bits: '24', format: 'flac', name: 'First light.flac' }, {
            onStarted: (id) => { started = id; },
            onProgress: (fraction) => progress.push(fraction),
            onNote: (text) => notes.push(text),
        });
        await vi.waitFor(() => expect(started).toBe(1));
        expect(engine.heard.map((h) => h.line)).toContain('render song tail=auto bits=24 format=flac name=First_light.flac');
        engine.tellAll('render 7 progress 0.900 9.00');
        engine.tellAll('render 1 progress 0.250 0.60');
        engine.tellAll('render 1 progress 0.800 2.00');
        engine.tellAll('render 1 note "audio.in mic heard silence: a render takes no input"');
        engine.tellAll('render 7 failed "not ours"');
        engine.tellAll(RENDERED);
        run.end();
        const outcome = await done;
        expect(progress).toEqual([0.25, 0.8]);
        expect(notes).toEqual(['audio.in mic heard silence: a render takes no input']);
        expect(outcome).toMatchObject({ status: 'rendered', rendered: { id: 1, path: PATH, clipped: 3, peakDb: -0.8 }, notes });
    });

    it('takes news said before the answer was read', async () => {
        const engine = new FakeEngine();
        engine.reply = (line) => {
            if (!line.startsWith('render song')) return null;
            // The news reaches the page with the answer, ahead of its `ok`.
            return ['rendering 1 song tail=0 rate=48000 bits=32f format=wav', 'render 1 progress 1.000 2.00', RENDERED];
        };
        const session = await page(engine);
        const progress: number[] = [];
        const outcome = await renderSong(session, { length: 'song' }, { onProgress: (f) => progress.push(f) });
        expect(outcome.status).toBe('rendered');
        expect(progress).toEqual([1]);
    });

    it('ends with why the render failed, and with the notes said before', async () => {
        const engine = new FakeEngine();
        rendering(engine);
        const session = await page(engine);
        const done = renderSong(session, { length: 'song' });
        await vi.waitFor(() => expect(engine.heard.some((h) => h.line === 'render song')).toBe(true));
        await turn();
        engine.tellAll('render 1 note "a plugin is missing"');
        engine.tellAll('render 1 failed "the song has no clip, so it has no length"');
        expect(await done).toEqual({ status: 'failed', why: 'the song has no clip, so it has no length', notes: ['a plugin is missing'] });
    });

    it('is cancelled with render cancel', async () => {
        const engine = new FakeEngine();
        rendering(engine);
        const session = await page(engine);
        let started = 0;
        const done = renderSong(session, { length: 'song' }, { onStarted: (id) => { started = id; } });
        await vi.waitFor(() => expect(started).toBe(1));
        expect((await cancelRender(session)).ok).toBe(true);
        expect(engine.heard.map((h) => h.line)).toContain('render cancel');
        engine.tellAll('render 1 cancelled');
        expect(await done).toEqual({ status: 'cancelled', notes: [] });
    });

    it('gives a second page the engine\'s refusal as it is, and that page hears nothing of the first one\'s render', async () => {
        const engine = new FakeEngine();
        const first = await page(engine);
        const second = await page(engine);
        rendering(engine);
        const reason = 'render 1 is under way: one render at a time; its rendered line says when it is done, or say render cancel';
        let started = 0;
        const done = renderSong(first, { length: 'song' }, { onStarted: (id) => { started = id; } });
        await vi.waitFor(() => expect(started).toBe(1));
        engine.refuse = (line) => (line.startsWith('render ') ? reason : null);
        const heardBySecond: number[] = [];
        const refused: RenderOutcome = await renderSong(second, { length: 'song' }, { onProgress: (f) => heardBySecond.push(f) });
        expect(refused).toEqual({ status: 'refused', reasons: [reason] });
        // The first render's news reaches the second page's session, but no render of its own follows it.
        const news: string[] = [];
        second.on('render', (id, said) => news.push(`${id} ${said.kind}`));
        engine.tellAll('render 1 progress 0.500 1.00');
        engine.tellAll(RENDERED);
        expect(await done).toMatchObject({ status: 'rendered' });
        await vi.waitFor(() => expect(news).toEqual(['1 progress', '1 rendered']));
        expect(heardBySecond).toEqual([]);
    });

    it('ends as gone when the connection goes while it renders', async () => {
        const engine = new FakeEngine();
        rendering(engine);
        const session = await page(engine);
        let started = 0;
        const done = renderSong(session, { length: 'song' }, { onStarted: (id) => { started = id; } });
        await vi.waitFor(() => expect(started).toBe(1));
        for (const client of [...engine.clients]) engine.leave(client);
        expect(await done).toMatchObject({ status: 'gone' });
    });
});

describe('renderSong when the connection goes before the answer', () => {
    it('says why, and that a render may have started', async () => {
        const engine = new FakeEngine();
        const session = await page(engine);
        // The engine hears the request and the connection goes before it answers.
        engine.before = (_client, line) => {
            if (line.startsWith('render ')) for (const c of [...engine.clients]) engine.leave(c);
        };
        expect(await renderSong(session, { length: 'song' })).toEqual({
            status: 'gone',
            reasons: ['the connection to the engine went away before it answered; a render may have started beside the patch'],
        });
        // Not connected at all: nothing was sent.
        expect(await renderSong(session, { length: 'song' })).toMatchObject({ status: 'gone', reasons: ['not connected to the engine'] });
    });
});

describe('fetchRender', () => {
    it('fetches the bytes of a render through fetch, and says plainly when the file is too large for a page', async () => {
        const engine = new FakeEngine();
        engine.reply = (line) => (line === `fetch ${HASH}` ? [`blob ${HASH} 3 0 AQID`] : null);
        const session = await page(engine);
        const made = parseRenderNews('rendered', RENDERED.slice('rendered '.length))!.news;
        if (made.kind !== 'rendered') throw new Error('not rendered');
        expect(await fetchRender(session, made.rendered)).toEqual(new Uint8Array([1, 2, 3]));
        const large = { ...made.rendered, bytes: FETCH_LIMIT + 1 };
        const said = await fetchRender(session, large);
        expect(said).toBe(`The file is 256 MiB, more than the 256 MiB a page can take from the engine. It is on this computer at ${PATH}`);
        expect(engine.heard.filter((h) => h.line.startsWith('fetch')).length).toBe(1);
    });
});
