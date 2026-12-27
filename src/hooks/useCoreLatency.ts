import { useEffect, useRef } from 'react';
import { inDesktopCore, inWebCore } from '../core/coreSwitch';
import { useCoreLive } from '../core/coreLiveStore';
import { useCoreRuntime } from '../core/coreRuntime';
import { DIRECT_LATENCY_MS, ENGINE_LATENCY_MS, LOW_LATENCY_MS, changeAudio, loadRemembered, rememberFound, useCoreAudioSettings } from '../core/coreAudioSettings';
import type { CoreAudio } from '../core/coreLive';
import type { CoreSession } from '../core/CoreSession';

/** The latencies a sound card is tried at, from the shortest: the next one when it drops out. */
const STEPS = [DIRECT_LATENCY_MS, 2, 3, LOW_LATENCY_MS, 10, 20, ENGINE_LATENCY_MS];

/** This many moments of silence within this long are a card that cannot keep up; one alone is a hiccup. */
const DROPS = 3;
const DROPS_WITHIN_MS = 20_000;

/**
 * A card played directly goes longer without stopping, with a dip as short as
 * a dropout: so the second one in ten minutes is reason enough.
 */
const DIRECT_DROPS = 2;
const DIRECT_WITHIN_MS = 10 * 60_000;

/** What drops out this soon after a card opened, or an engine started, is a set being loaded. */
const SETTLES_MS = 5_000;

/**
 * How long a longer latency found for a card is kept before the shortest is
 * tried again: a few busy minutes of the computer's say nothing of the rest of
 * the day. Each time the shortest fails again it is kept four times as long, up
 * to a day, so a card that cannot do it is soon left alone.
 */
const KEPT_MS = 10 * 60 * 1000;
const KEPT_MOST_MS = 24 * 60 * 60 * 1000;

/** A song that rolls on with nobody heard for so long is not being played. */
const QUIET_MS = 20_000;
// What was found before says nothing of this engine: it no longer drops out as an instrument comes in.
const KEPT = 'oj-latency-found-4';

type Found = Record<string, { ms: number; at: number; times?: number }>;

function found(): Found {
    try {
        return (JSON.parse(localStorage.getItem(KEPT) ?? '{}') as Found | null) ?? {};
    } catch {
        return {};
    }
}

/** The latency a device begins at: the one it was last found to need, else the shortest of its sort. */
export function beginsAt(device: string, direct = false, now = Date.now()): number {
    const was = found()[device];
    return was && STEPS.includes(was.ms) && now - was.at < Math.min(KEPT_MOST_MS, KEPT_MS * 4 ** ((was.times ?? 1) - 1)) ? was.ms : direct ? DIRECT_LATENCY_MS : LOW_LATENCY_MS;
}

function keep(device: string, ms: number): void {
    try {
        const was = found()[device];
        // One step after another is one time that it failed.
        const again = was && Date.now() - was.at > QUIET_MS ? 1 : 0;
        const times = was && Date.now() - was.at < KEPT_MOST_MS ? (was.times ?? 1) + again : 1;
        localStorage.setItem(KEPT, JSON.stringify({ ...found(), [device]: { ms, at: Date.now(), times } }));
    } catch {
        // No storage: it is found again the next time.
    }
}

const askedOf = (audio: CoreAudio) => audio.askedMs ?? audio.latencyMs;

/**
 * Whether to bring the card to `ms` now: it runs at a longer latency and
 * nothing sounds, records or rolls, since opening it again is a moment of
 * silence. What rolls and was not heard for `quietMs` rolls for nobody. An
 * engine that cannot say whether it sounds is left alone.
 */
export function mayShorten(audio: CoreAudio, ms: number, quietMs = 0): boolean {
    return askedOf(audio) > ms && audio.sounding === false && audio.recording === 0 && (audio.rolling === 0 || quietMs >= QUIET_MS);
}

/** Counts the moments a card was given silence, and says when it needs a longer latency. */
export class Drops {
    private of = '';
    private counted = 0;
    private since = 0;
    private at: number[] = [];

    /** The next latency when `audio` shows that this one does not hold, else `null`. */
    next(audio: CoreAudio, now = Date.now()): number | null {
        const of = `${audio.device} ${askedOf(audio)}`;
        if (of !== this.of || audio.underruns < this.counted) {
            // Another card or latency: what it dropped as it opened says nothing.
            [this.of, this.counted, this.since, this.at] = [of, audio.underruns, now, []];
            return null;
        }
        if (audio.underruns === this.counted) return null;
        this.counted = audio.underruns;
        if (now - this.since < SETTLES_MS) return null;
        const [most, within] = audio.direct ? [DIRECT_DROPS, DIRECT_WITHIN_MS] : [DROPS, DROPS_WITHIN_MS];
        this.at = [...this.at.filter((at) => now - at < within), now];
        if (this.at.length < most) return null;
        this.at = [];
        return STEPS.find((ms) => ms > askedOf(audio)) ?? null;
    }
}

/**
 * The latency finds itself, and there is no choice of it anywhere: every sound
 * card begins at the shortest, and goes one step longer when it keeps dropping
 * out. A page's sound is the browser's.
 */
export function useCoreLatency(): void {
    const audio = useCoreLive((s) => s.audio);
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const live = useCoreRuntime((s) => s.status === 'live');
    const remembered = useCoreAudioSettings((s) => s.remembered);
    // A change of the player's in flight (a device just chosen) is still
    // writing what the app remembers.
    const changing = useCoreAudioSettings((s) => s.changing);
    const tried = useRef(new Set<string>());
    const drops = useRef(new Drops());
    /** Since when nothing was heard. */
    const quiet = useRef<number | null>(null);
    const desktop = inDesktopCore();

    useEffect(() => {
        if (desktop) void loadRemembered();
    }, [desktop]);

    // An engine started again, after a crash too, begins anew.
    useEffect(() => {
        if (live) return;
        tried.current.clear();
        drops.current = new Drops();
    }, [live]);

    useEffect(() => {
        if (!live || !session || !audio || inWebCore() || audio.device === 'null') return;
        // In the desktop app wait for what it remembers: a latency chosen before this was no choice is taken out of it.
        if (desktop && remembered === null) return;
        if (changing !== null) return;
        const longer = drops.current.next(audio);
        if (longer !== null) {
            keep(audio.device, longer);
            void move(session, longer);
            return;
        }
        if (audio.sounding !== false || audio.recording > 0) quiet.current = null;
        else quiet.current ??= Date.now();
        const begins = beginsAt(audio.device, audio.direct);
        // One chosen when that could be is from now on one that was found.
        if (askedOf(audio) === begins || remembered?.latencyMs !== undefined) void rememberFound(askedOf(audio));
        // Once for each time a longer one was found: a card may have one of its own that nobody moves.
        const once = `${audio.device} ${found()[audio.device]?.at ?? ''}`;
        if (tried.current.has(once) || !mayShorten(audio, begins, quiet.current === null ? 0 : Date.now() - quiet.current)) return;
        tried.current.add(once);
        void move(session, begins);
    }, [desktop, live, session, audio, remembered, changing]);
}

/** Move the card to a latency found by itself, and begin there the next time. */
async function move(session: CoreSession, ms: number): Promise<void> {
    if (await changeAudio(session, 'latency', ms, null)) await rememberFound(ms);
}
