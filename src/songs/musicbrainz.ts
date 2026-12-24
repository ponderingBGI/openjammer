/**
 * Asking MusicBrainz, whose people write down for everybody who made what. Its
 * facts are free of rights (CC0) and need no key. It answers one question a
 * second, and none while many ask: then it is asked again a little later.
 */

const HOME = 'https://musicbrainz.org/ws/2/';
/** Between two questions, in milliseconds. */
const APART = 1100;
const TRIES = 6;

let next = 0;
/** What it answers to `path`. Rejects when it is too busy, away, or says no. */
export async function askMusicBrainz<T>(path: string, signal?: AbortSignal): Promise<T> {
    for (let tried = 1; ; tried++) {
        const wait = next - Date.now();
        next = Math.max(Date.now(), next) + APART;
        if (wait > 0) await new Promise((done) => { setTimeout(done, wait); });
        signal?.throwIfAborted();
        const answer = await fetch(HOME + path, { credentials: 'omit', referrerPolicy: 'no-referrer', signal }).catch((error: unknown) => {
            if (signal?.aborted || !navigator.onLine) throw error;
            return null;
        });
        if (answer?.ok) {
            // While it is busy it may break off in the middle of an answer.
            const said = await answer.json().catch(() => null) as T | null;
            if (said) return said;
        } else if (answer && answer.status !== 503 && answer.status !== 429) throw new Error(`Not answered (${answer.status})`);
        if (tried === TRIES) throw new Error('Busy');
        next = Math.max(next, Date.now() + APART * tried);
    }
}
