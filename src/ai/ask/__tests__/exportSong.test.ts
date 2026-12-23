/**
 * The agent's `export_song` on the core: the same `render song ...` request as
 * File ▸ Export, the file left where the engine keeps it, the engine's notes in the answer, and a refusal or
 * failure as the engine said it.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { CoreSession } from '../../../core/CoreSession';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { FakeEngine } from '../../../core/__tests__/fakeEngine';
import { useArrangementStore } from '../../../store/arrangementStore';
import type { Arrangement } from '../../../song/types';
import { setSongQueue } from '../../../core/coreSongQueue';
import { exportSong } from '../exportSong';

const HASH = 'ef'.repeat(32);
const PATH = `/home/me/songs/p.oj.blobs/${HASH}`;
const sessions: CoreSession[] = [];

afterEach(() => {
    setSongQueue(null);
    for (const session of sessions.splice(0)) session.close();
    useArrangementStore.setState({ arrangement: null });
});

async function onEngine(news: (line: string) => string[]) {
    const engine = new FakeEngine();
    engine.reply = (line) => (line.startsWith('render ') ? [`rendering 1 ${line.slice('render '.length)}`, ...news(line)] : null);
    const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false, autoLoad: false });
    sessions.push(session);
    await session.connect();
    return { engine, binding: { session } as unknown as CoreGraphBinding };
}

describe('export_song on the core', () => {
    it('asks the engine to render the song and answers with the report, the notes and where the file lies', async () => {
        useArrangementStore.setState({ arrangement: { name: 'First light' } as unknown as Arrangement });
        const { engine, binding } = await onEngine(() => [
            'render 1 note "audio.in mic heard silence: a render takes no input"',
            `rendered 1 blob:${HASH}:First_light.flac "${PATH}" seconds=2.500000 main=2.000000 frames=120000 rate=48000 channels=2 bits=24 format=flac bytes=300000 peak=0.500000 peak_db=-6.02 clipped=0`,
        ]);
        const answer = await exportSong(binding, { outPath: '/tmp/elsewhere.flac', sampleRate: 48000, bitDepth: '24', format: 'flac', tail: { mode: 'fixed', seconds: 1.5 } });
        expect(engine.heard.map((h) => h.line)).toContain('render song tail=1.5 rate=48000 bits=24 format=flac name=First_light.flac');
        // outPath never reaches the engine: it takes no path.
        expect(engine.heard.some((h) => h.line.includes('/tmp/elsewhere'))).toBe(false);
        expect(answer.ok).toBe(true);
        expect(answer.data).toMatchObject({ path: PATH, frames: 120000, sampleRate: 48000, channels: 2, clippedSampleCount: 0, maxSamplePeakDbfs: -6.02, constant: `blob:${HASH}:First_light.flac`, notes: ['audio.in mic heard silence: a render takes no input'] });
        expect(answer.summary).toContain(`at ${PATH}`);
        expect(answer.summary).toContain('audio.in mic heard silence');
    });

    it('answers with the engine\'s reason when the render fails or is refused, and checks its settings first', async () => {
        const { engine, binding } = await onEngine(() => ['render 1 failed "the song has no clip, so it has no length"']);
        const failed = await exportSong(binding, { sampleRate: 48000, bitDepth: '16', format: 'wav', tail: { mode: 'auto' } });
        expect(failed).toMatchObject({ ok: false, summary: 'export_song: the song has no clip, so it has no length' });
        engine.refuse = () => 'render 1 is under way: one render at a time';
        const refused = await exportSong(binding, { sampleRate: 48000, bitDepth: '16', format: 'wav', tail: { mode: 'auto' } });
        expect(refused).toMatchObject({ ok: false, summary: 'export_song: render 1 is under way: one render at a time' });
        const before = engine.heard.length;
        const wrong = await exportSong(binding, { sampleRate: 48000, bitDepth: '32f', format: 'flac', tail: { mode: 'auto' } });
        expect(wrong).toMatchObject({ ok: false, summary: 'export_song: FLAC holds 16 or 24 bits, not 32-bit floats.' });
        expect(engine.heard.length).toBe(before);
    });

    it('waits for the song edits on their way before it asks for the render, and renders nothing when one was refused', async () => {
        const { engine, binding } = await onEngine(() => [
            `rendered 1 blob:${HASH}:song.wav "${PATH}" seconds=2.000000 main=2.000000 frames=96000 rate=48000 channels=1 bits=16 format=wav bytes=192044 peak=0.5 peak_db=-6.02 clipped=0`,
        ]);
        let release: (refused: string[]) => void = () => {};
        setSongQueue(() => new Promise((resolve) => { release = resolve; }));
        const asked = exportSong(binding, { sampleRate: 48000, bitDepth: '16', format: 'wav', tail: { mode: 'auto' } });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(engine.heard.some((h) => h.line.startsWith('render '))).toBe(false);
        release([]);
        expect((await asked).ok).toBe(true);
        expect(engine.heard.filter((h) => h.line.startsWith('render ')).length).toBe(1);

        setSongQueue(() => Promise.resolve(['The song refused an edit: there is no track \'x\'']));
        const refused = await exportSong(binding, { sampleRate: 48000, bitDepth: '16', format: 'wav', tail: { mode: 'auto' } });
        expect(refused.ok).toBe(false);
        expect(refused.summary).toContain('does not hold the song shown');
        expect(refused.summary).toContain("there is no track 'x'");
        expect(engine.heard.filter((h) => h.line.startsWith('render ')).length).toBe(1);
    });
});
