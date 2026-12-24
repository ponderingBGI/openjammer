/**
 * Playing in time with other programs through Ableton Link, as the tempo in the
 * top pill shows it.
 *
 * The engine is in the session, not this page (`link` in
 * core/docs/service.md). Being in one is this computer's business and not the
 * song's: it is remembered here, and asked for again whenever an engine is met.
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { unquoteText } from './protocol';

export interface CoreLink {
    /** Whether this engine can be in a session at all: a page's own engine cannot. */
    can: boolean;
    on: boolean;
    /** How many others are in it. */
    others: number;
}

const NONE: CoreLink = { can: false, on: false, others: 0 };

export const useCoreLink = create<CoreLink>(() => NONE);

const KEPT = 'oj-ableton-link';

function remembered(): boolean {
    try {
        return localStorage.getItem(KEPT) === 'on';
    } catch {
        return false;
    }
}

function remember(on: boolean): void {
    try {
        if (on) localStorage.setItem(KEPT, 'on');
        else localStorage.removeItem(KEPT);
    } catch {
        // No storage: it is switched on again the next time.
    }
}

/** Read the words after `link ` in a line of the engine. */
export function parseLinkLine(rest: string): CoreLink & { why: string | null } {
    const on = /^on\b/.test(rest);
    const why = /\bwhy=(".*")$/.exec(rest);
    return {
        // Off with a reason is off for good; on with one is a program that is started again.
        can: on || !why,
        on,
        others: Number(/\bpeers=(\d+)/.exec(rest)?.[1] ?? 0),
        why: why ? unquoteText(why[1]!) : null,
    };
}

/** Follow the engine's place in a session. Returns the function that stops following. */
export function attachCoreLink(session: CoreSession): () => void {
    const ask = async () => {
        const answer = await session.request('link');
        // One that does not know the word cannot be in a session.
        if (!answer.ok) useCoreLink.setState(NONE);
        else if (remembered() && useCoreLink.getState().can && !useCoreLink.getState().on) await session.request('link on');
    };
    const offs = [
        session.on('loaded', () => void ask()),
        session.on('link', (rest) => {
            const { can, on, others } = parseLinkLine(rest);
            useCoreLink.setState({ can, on, others });
        }),
    ];
    if (session.status === 'live') void ask();
    return () => {
        for (const off of offs) off();
        useCoreLink.setState(NONE);
    };
}

/** Join the session, or leave it, and do so again the next time. */
export async function setCoreLink(session: CoreSession, on: boolean): Promise<void> {
    const answer = await session.request(`link ${on ? 'on' : 'off'}`);
    if (answer.ok) remember(on);
}
