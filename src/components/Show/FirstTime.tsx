/**
 * The hand comes by itself, for somebody new and once for each step
 * (`firstSteps.ts`): when they have done nothing for a while, it does the next
 * thing twice and is gone. Whatever they do, it is out of their way.
 */

import { lazy, Suspense, useEffect, useState } from 'react';
import { useArrangementStore } from '../../store/arrangementStore';
import { useInk } from '../../song/ink';
import { isKnown, nextStep, noteDone, showStep } from './firstSteps';
import { TURN_MS, type Shown } from './shown';

const Hand = lazy(() => import('./GhostHand').then((m) => ({ default: m.Hand })));

/** Nothing was done for so long: they look for what to do. */
const STILL_MS = 4500;
const TURNS = 2;
/** What they are in the middle of. */
const OPEN = '.oj-help, .oj-beside, .ask-box, [role="menu"], [role="dialog"]';

export function FirstTime() {
    const [now, setNow] = useState<{ shown: Shown; turn: number } | null>(null);
    useEffect(() => {
        let next: ReturnType<typeof setTimeout>;
        let shows = false;
        const wait = () => {
            clearTimeout(next);
            next = setTimeout(look, STILL_MS);
        };
        const look = () => {
            const step = nextStep();
            if (step === false) return stop();
            if (document.hidden || useArrangementStore.getState().isPlaying || document.querySelector(OPEN)) return wait();
            const shown = step && showStep(step);
            // Until something else is done there is nothing to show.
            if (!shown) return;
            shows = true;
            const play = (turn: number) => {
                // Seen once, it does not come again.
                if (turn) isKnown(step);
                shows = turn < TURNS;
                setNow(shows ? { shown, turn } : null);
                if (shows) next = setTimeout(play, TURN_MS, turn + 1);
            };
            play(0);
        };
        const act = () => {
            if (shows) setNow(null);
            shows = false;
            noteDone();
            wait();
        };
        // A hand that only looks around does not send the other one away.
        const move = () => { if (!shows) wait(); };
        const events = ['pointerdown', 'keydown', 'wheel'] as const;
        const played = useInk.subscribe(act);
        const stop = () => {
            clearTimeout(next);
            played();
            for (const event of events) window.removeEventListener(event, act, true);
            window.removeEventListener('pointermove', move);
        };
        for (const event of events) window.addEventListener(event, act, { passive: true, capture: true });
        window.addEventListener('pointermove', move, { passive: true });
        wait();
        return stop;
    }, []);
    return now && <Suspense fallback={null}><Hand {...now} /></Suspense>;
}
