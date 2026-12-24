/** Ableton Link as the page sees it: what the engine says, and what this computer remembers. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreAnswer, CoreSession } from '../CoreSession';
import { attachCoreLink, parseLinkLine, setCoreLink, useCoreLink } from '../coreLink';

const OK: CoreAnswer = { ok: true, lines: [], reasons: [] };
const NO: CoreAnswer = { ok: false, lines: [], reasons: ["unknown request 'link'"] };

/** An engine that answers `link` with a line, or does not know the word. */
function engine(line: string | null) {
    const heard = new Map<string, (rest: string) => void>();
    const say = (rest: string) => heard.get('link')?.(rest);
    const request = vi.fn((asked: string) => {
        if (line === null) return Promise.resolve(NO);
        say(asked === 'link' ? line : `${asked.slice(5)} peers=0`);
        return Promise.resolve(OK);
    });
    const session = { status: 'live', request, on: (event: string, fn: (rest: string) => void) => { heard.set(event, fn); return () => heard.delete(event); } };
    return { session: session as unknown as CoreSession, request, say };
}

let off = () => {};
afterEach(() => {
    off();
    localStorage.clear();
});

describe('Ableton Link', () => {
    it('reads the line of the engine', () => {
        expect(parseLinkLine('on peers=2 bpm=125.5')).toEqual({ can: true, on: true, others: 2, why: null });
        expect(parseLinkLine('off')).toMatchObject({ can: true, on: false });
        expect(parseLinkLine('off why="this build has no Ableton Link"')).toEqual({ can: false, on: false, others: 0, why: 'this build has no Ableton Link' });
        // It is started again by itself: it can still be left.
        expect(parseLinkLine('on peers=0 why="stopped"')).toMatchObject({ can: true, on: true });
    });

    it('is not offered by an engine that cannot', async () => {
        const { session, request } = engine(null);
        localStorage.setItem('oj-ableton-link', 'on');
        off = attachCoreLink(session);
        await vi.waitFor(() => expect(request).toHaveBeenCalled());
        expect(useCoreLink.getState()).toMatchObject({ can: false, on: false });
        expect(request).toHaveBeenCalledExactlyOnceWith('link');
    });

    it('is joined again on this computer until it is left', async () => {
        const first = engine('off');
        off = attachCoreLink(first.session);
        await vi.waitFor(() => expect(useCoreLink.getState().can).toBe(true));
        expect(useCoreLink.getState().on).toBe(false);
        await setCoreLink(first.session, true);
        first.say('on peers=1 bpm=100');
        expect(useCoreLink.getState()).toMatchObject({ on: true, others: 1 });
        off();
        const next = engine('off');
        off = attachCoreLink(next.session);
        await vi.waitFor(() => expect(next.request).toHaveBeenCalledWith('link on'));
        await setCoreLink(next.session, false);
        off();
        const last = engine('off');
        off = attachCoreLink(last.session);
        await vi.waitFor(() => expect(useCoreLink.getState().can).toBe(true));
        expect(last.request).toHaveBeenCalledExactlyOnceWith('link');
    });
});
