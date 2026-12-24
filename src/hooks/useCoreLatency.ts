import { useEffect, useRef } from 'react';
import { useAudioStore } from '../store/audioStore';
import { inDesktopCore, inWebCore } from '../core/coreSwitch';
import { useCoreLive } from '../core/coreLiveStore';
import { useCoreRuntime } from '../core/coreRuntime';
import { BUFFER_MS, DIRECT_LATENCY_MS, ENGINE_LATENCY_MS, LOW_LATENCY_MS, changeAudio, loadRemembered, rememberFound, useCoreAudioSettings, type AudioChoice } from '../core/coreAudioSettings';
import type { CoreAudio } from '../core/coreLive';
import type { CoreSession } from '../core/CoreSession';

/** The latencies a sound card is tried at, from the shortest: the next one when it drops out. */
const STEPS = [DIRECT_LATENCY_MS, 2, 3, LOW_LATENCY_MS, 10, BUFFER_MS.interactive, ENGINE_LATENCY_MS];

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

/** How long a longer latency found for a card is kept before the shortest is tried again. */
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
// What was found with the engine of before canari.90 says nothing of this one.
const KEPT = 'oj-latency-found-2';

type Found = Record<string, { ms: number; at: number }>;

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
    return was && STEPS.includes(was.ms) && now - was.at < KEPT_MS ? was.ms : direct ? DIRECT_LATENCY_MS : LOW_LATENCY_MS;
}

function keep(device: string, ms: number): void {
    try {
        localStorage.setItem(KEPT, JSON.stringify({ ...found(), [device]: { ms, at: Date.now() } }));
    } catch {
        // No storage: it is found again the next time.
    }
}

const askedOf = (audio: CoreAudio) => audio.askedMs ?? audio.latencyMs;

/**
 * Whether to bring the card to `ms` now: it runs at a longer latency and
 * nothing sounds, records or rolls, since opening it again is a moment of
 * silence. An engine that cannot say whether it sounds is left alone.
 */
export function mayShorten(audio: CoreAudio, ms: number): boolean {
    return askedOf(audio) > ms && audio.sounding === false && audio.recording === 0 && audio.rolling === 0;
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
 * The latency finds itself: every sound card begins at Low latency, and goes
 * one step longer when it keeps dropping out. A latency the player chose
 * (this session, or one the desktop app remembers) is never touched, and
 * what is found here is kept apart from it. A page's sound is the browser's.
 */
export function useCoreLatency(): void {
    const audio = useCoreLive((s) => s.audio);
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const live = useCoreRuntime((s) => s.status === 'live');
    const userSet = useAudioStore((s) => s.lowLatencyUserSet);
    const remembered = useCoreAudioSettings((s) => s.remembered);
    // A change of the player's in flight (a device just chosen) is still
    // writing what the app remembers, which may be a latency.
    const changing = useCoreAudioSettings((s) => s.changing);
    const tried = useRef(new Set<string>());
    const drops = useRef(new Drops());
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
        // In the desktop app wait for the remembered choice, which may be the player's own.
        if (desktop && remembered === null) return;
        if (changing !== null || userSet || chosen(remembered)) return;
        const longer = drops.current.next(audio);
        if (longer !== null) {
            keep(audio.device, longer);
            void move(session, longer);
            return;
        }
        const begins = beginsAt(audio.device, audio.direct);
        if (askedOf(audio) === begins) void rememberFound(begins);
        if (tried.current.has(audio.device) || !mayShorten(audio, begins)) return;
        tried.current.add(audio.device);
        void move(session, begins);
    }, [desktop, live, session, audio, userSet, remembered, changing]);
}

/** Move the card to a latency found by itself, and begin there the next time. */
async function move(session: CoreSession, ms: number): Promise<void> {
    if (await changeAudio(session, 'latency', ms, null)) await rememberFound(ms);
}

const chosen = (remembered: AudioChoice | null) => remembered?.latencyMs !== undefined;
