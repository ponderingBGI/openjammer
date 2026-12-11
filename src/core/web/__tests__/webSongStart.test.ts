import { describe, expect, it } from 'vitest';
import { SongStart, START_MS } from '../webSongStart';

describe('the words for a version that starts a song', () => {
    it('names the song started, once, for its first ops', () => {
        let now = 1_000;
        const start = new SongStart(() => now);
        start.began('Paper Sketch No. 1');
        now += 500;
        expect(start.take()).toBe('Started Paper Sketch No. 1');
        expect(start.take()).toBeUndefined();
    });

    it('says a song with no name of its own is a song', () => {
        const start = new SongStart(() => 0);
        start.began('Untitled song');
        expect(start.take()).toBe('Started a song');
        start.began(undefined);
        expect(start.take()).toBe('Started a song');
    });

    it('lets the words lapse when no ops follow, as for a song read on open', () => {
        let now = 0;
        const start = new SongStart(() => now);
        start.began('Two takes');
        now += START_MS + 1;
        expect(start.take()).toBeUndefined();
    });
});
