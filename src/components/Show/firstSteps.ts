/**
 * What somebody new is shown without asking, once each: how the keys are
 * switched on, that a card can be gone into once it was heard, and where more
 * things come from. Never what they did already, and never anybody who comes
 * with a project of their own: on a stage no hand appears by itself.
 */

import { useGraphStore } from '../../store/graphStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { modeNode, useCoreKeys } from '../../core/coreKeys';
import { useInk } from '../../song/ink';
import { cardClose } from '../Canvas/cardRoom';
import { paper, shownOn, type Shown } from './shown';

export const STEPS = ['play', 'inside', 'add'] as const;
export type Step = typeof STEPS[number];

const KEPT = 'openjammer:shown-once';
/** What the first canvas has on it (`core/examples/start.oj`). */
const FIRST_CANVAS = ['keys', 'out', 'synth'];

function kept(): Set<string> | null {
    try {
        const said = localStorage.getItem(KEPT);
        return said === null ? null : new Set(said.split(' ').filter(Boolean));
    } catch {
        // Nothing can be kept here, so it would be shown at every visit.
        return new Set(STEPS);
    }
}

/** These are not shown any more: they were, or did not need to be. */
export function isKnown(...steps: readonly Step[]): void {
    try {
        localStorage.setItem(KEPT, [...new Set([...(kept() ?? []), ...steps])].join(' '));
    } catch {
        // Said above.
    }
}

const did: Record<Step, () => boolean> = {
    play: () => modeNode() !== null || useInk.getState().phrases.length > 0,
    inside: () => useCanvasNavigationStore.getState().currentViewNodeId !== null || cardClose() !== null,
    add: () => useGraphStore.getState().nodes.size > FIRST_CANVAS.length,
};

const isFirstCanvas = () => [...useGraphStore.getState().nodes.keys()].sort().join() === FIRST_CANVAS.join()
    && !useArrangementStore.getState().arrangement?.tracks.some((track) => track.clips.length > 0);

/** What they do now needs no showing. Asked at each thing they do: a card can be gone into and left again before they rest. */
export function noteDone(): void {
    const seen = kept();
    const done = seen ? STEPS.filter((step) => !seen.has(step) && did[step]()) : [];
    if (done.length) isKnown(...done);
}

/** What is to be shown next, if anything: `false` once there will be nothing any more. */
export function nextStep(): Step | null | false {
    if (!useGraphStore.getState().nodes.size) return null;
    if (!kept()) isKnown(...(isFirstCanvas() ? [] : STEPS));
    noteDone();
    const seen = kept()!;
    const next = STEPS.find((step) => !seen.has(step));
    if (!next) return false;
    // More is shown to somebody who has heard something.
    return next === 'play' || useInk.getState().phrases.length > 0 ? next : null;
}

/** Where the paper is empty beside the first cards, with room for what comes out there. */
const EMPTY = [[0.66, 0.73], [0.16, 0.73], [0.5, 0.14], [0.8, 0.3]] as const;

const cards = () => [...document.querySelectorAll<HTMLElement>('.node-canvas [data-canvas-node-root]')];

/** A step as the hand shows it, on what is in sight now. */
export function showStep(step: Step): Shown | null {
    const on = (element: Element | null | undefined, says: Shown['says']): Shown | null => {
        const box = element?.getBoundingClientRect();
        const point = box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        // Something may lie over it, or it is out of sight.
        if (!point || !element!.contains(document.elementFromPoint(point.x, point.y))) return null;
        return shownOn(element!, point)?.shows.find((one) => one.says === says) ?? null;
    };
    if (step === 'play') return on(cards().find((card) => useCoreKeys.getState().modes.has(card.dataset.canvasNodeRoot!))?.querySelector('[data-core-key]'), 'shownSwitch');
    if (step === 'inside') return on(cards().find((card) => card.querySelector('.sound-picture'))?.querySelector('.oj-node__header'), 'shownInside');
    const { x, y, width, height } = paper();
    for (const [across, down] of EMPTY) {
        const point = { x: x + width * across, y: y + height * down };
        const found = shownOn(document.elementFromPoint(point.x, point.y), point);
        if (found?.thing.matches('.node-canvas')) return found.shows[0] ?? null;
    }
    return null;
}
