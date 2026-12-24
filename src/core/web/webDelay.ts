/**
 * How long the page's sound takes from the engine to the ear, as the browser
 * says it. The song's playhead stands where the sound is heard by it, and
 * Audio health shows it.
 */

/** How often a running page asks again, in ms: a browser knows it only once the sound runs, and another output has another. */
const ASK_EVERY = 1000;

/** A change smaller than this, in ms, is not passed on: no eye sees the playhead move by it. */
const WORTH_SAYING = 4;

/** The first Firefox that can be asked at any time. */
const FIREFOX_MENDED = 164;

/** What a Firefox that must not be asked is taken to need, in ms: an estimate, from the 34 to 42 that Firefox 162 answered on Linux. */
const FIREFOX_GUESS = 40;

/**
 * Whether asking may freeze the page for good. Firefox before 164 holds a lock
 * its own sound thread needs while it asks its sound server, and the sound of
 * every other tab stops with it (https://bugzilla.mozilla.org/show_bug.cgi?id=2087988).
 */
function freezesWhenAsked(userAgent: string): boolean {
    const version = /\bFirefox\/(\d+)/.exec(userAgent)?.[1];
    return version !== undefined && Number(version) < FIREFOX_MENDED;
}

type Sound = Pick<AudioContext, 'baseLatency' | 'outputLatency' | 'state'>;

/** The delay now, in ms. */
export function soundDelay(context: Sound, userAgent = navigator.userAgent): number {
    const base = (context.baseLatency ?? 0) * 1000;
    return base + (freezesWhenAsked(userAgent) ? FIREFOX_GUESS : (context.outputLatency ?? 0) * 1000);
}

/** Call `changed` whenever the delay of a running sound is another than `said`, the last one passed on. Returns how to stop. */
export function watchDelay(context: Sound, said: () => number, changed: () => void, userAgent = navigator.userAgent): () => void {
    if (freezesWhenAsked(userAgent)) return () => {};
    const timer = setInterval(() => {
        if (context.state === 'running' && Math.abs(soundDelay(context, userAgent) - said()) >= WORTH_SAYING) changed();
    }, ASK_EVERY);
    return () => clearInterval(timer);
}
