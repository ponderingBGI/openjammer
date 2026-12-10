import { afterEach, describe, expect, it } from 'vitest';
import { renderInPage, setRenderSource } from '../webRender';

describe('a render in a page, before its worker', () => {
    afterEach(() => setRenderSource(null));

    it('ends with why when the engine that plays stopped and gives no snapshot', async () => {
        let made = 0;
        setRenderSource({
            engine: new ArrayBuffer(8),
            kinds: [],
            snapshot: () => Promise.reject(new Error('the engine in this page stopped: unreachable')),
            bytes: async () => null,
        });
        const done = await renderInPage({ length: 'song' }, 'Song.wav', {}, () => {
            made++;
            throw new Error('no worker is made for a render of nothing');
        }).done;
        expect(done).toEqual({ status: 'failed', why: 'the engine in this page stopped: unreachable', notes: [] });
        expect(made).toBe(0);
    });
});
