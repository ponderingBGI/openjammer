/**
 * The words for a version that starts a song. A song started from nothing (a
 * starter, an empty track) clears the edit history, so the history has no
 * words for it: its version is named by what it started, once the song's
 * first ops come. A song read from the engine (on open, or a version put
 * back) is no song started: `webCore.ts` does not call `began` for it
 * (`songBeingRead`), so an edit soon after it keeps its own words.
 */

/** How long a song just started waits for its ops. */
export const START_MS = 3_000;

export class SongStart {
    private started: { words: string; until: number } | null = null;
    private readonly now: () => number;

    constructor(now: () => number = Date.now) {
        this.now = now;
    }

    /** A song named `name` was started where there was none. */
    began(name: string | undefined): void {
        const shown = name?.trim();
        const words = shown && shown !== 'Untitled song' ? `Started ${shown}` : 'Started a song';
        this.started = { words, until: this.now() + START_MS };
    }

    /** The words for the song's first ops, once; nothing when no song was just started. */
    take(): string | undefined {
        const started = this.started;
        this.started = null;
        return started && this.now() <= started.until ? started.words : undefined;
    }
}
