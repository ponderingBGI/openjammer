/**
 * Going inside a node, and out again.
 *
 * The inside is really in there: it lies in the window on the node's card, very
 * small. Going in moves one camera into that window until the inside is as large
 * as life, and going out moves the same camera back, so the card you come out of
 * is the card you went into. One spring moves it, from wherever it is and with
 * the speed it has: turning round half way needs no waiting. A pinch holds the
 * same spring in the hand.
 *
 * Only the level in view is drawn by React. The one being left stays as a still
 * picture of itself until the camera has arrived.
 */

import { useCanvasNavigationStore, pathTo } from '../../store/canvasNavigationStore';
import { useCanvasStore } from '../../store/canvasStore';
import { openSongs } from '../Songs/door';
import { prefersReducedMotion, Spring } from '../../motion/spring';
import { between, css, drawPaper, inverse, STILL, through, type Camera } from './camera';
import { fitLevel, wholeZoom } from './levelBounds';
import { putBack } from './liveCables';
import { AWAY } from './zoomBy';
import { insideOf, miniatureCamera, rememberSizes, WINDOW } from './miniature';

/** The parts of a level on screen: what cuts it off, its paper, and what the camera moves. */
interface Stage { clip: HTMLElement; paper: HTMLElement; world: HTMLElement }

interface Trip {
    outer: string | null;
    inner: string;
    /** The window, on the outer level. */
    hole: Camera;
    /** Where the inside lies on the outer level. */
    small: Camera;
    /** Each level's own view, at either end of the way. */
    rest: { outer: Camera; inner: Camera };
    ghost: Stage & { level: 'outer' | 'inner' };
}

interface Leaving { from: string | null; to: string | null; view: Camera; ghost: Stage; hole: Camera | null; before: Trip | null }

let stage: Stage | null = null;
let leaving: Leaving | null = null;
let trip: Trip | null = null;
/** The windows gone through, for a way out over several levels at once. */
const holes = new Map<string, Camera>();

/** Whether a level is being gone into or come out of. */
export const inFlight = (): boolean => trip !== null || leaving !== null;

const viewNow = (): Camera => {
    const { pan, zoom } = useCanvasStore.getState();
    return { x: pan.x, y: pan.y, k: zoom };
};
const ease = (t: number, from: number, to: number): number => {
    const part = Math.min(1, Math.max(0, (t - from) / (to - from)));
    return part * part * (3 - 2 * part);
};

const spring = new Spring(0, { response: 0.62, rest: 0.0008, onFrame: draw, onRest: () => { if (!hand) arrive(); } });

/** Show a level as this camera sees it. `rest` is its own view, `drawn` the one its cards are drawn with. */
function put({ paper, world }: Stage, camera: Camera, rest: Camera, drawn = rest): void {
    const moved = through(camera, inverse(rest));
    world.style.transform = css(moved);
    drawPaper(paper, through(moved, drawn));
}

function draw(t: number): void {
    if (!trip || !stage) return;
    const { rest, small, hole, ghost } = trip;
    const live = ghost.level === 'outer' ? 'inner' : 'outer';
    const outer = between(rest.outer, through(rest.inner, inverse(small)), t);
    const views = { outer, inner: through(outer, small) };
    // The live level follows its own view, so a hand that pans on the way in is not lost.
    put(stage, views[live], rest[live], viewNow());
    put(ghost, views[ghost.level], rest[ghost.level]);

    const inside = live === 'inner' ? stage.clip : ghost.clip;
    const edge = through(outer, hole);
    const { width, height } = useCanvasStore.getState().canvasRect;
    inside.style.clipPath = `inset(${edge.y}px ${width - edge.x - WINDOW.width * edge.k}px ${height - edge.y - WINDOW.height * edge.k}px ${edge.x}px round ${8 * edge.k}px)`;
    // From afar it is the little picture on the card, close up the thing itself.
    inside.style.opacity = String(ease(t, 0.06, 0.5));
}

function still(which: Stage): void {
    which.clip.style.clipPath = '';
    which.clip.style.opacity = '';
    which.world.style.transform = '';
    delete which.clip.dataset.flying;
}

function arrive(): void {
    trip?.ghost.clip.remove();
    trip = null;
    if (!stage) return;
    still(stage);
    drawPaper(stage.paper, viewNow());
}

/** A still picture of the level, with nothing in it that could be found, pressed or read out. */
function picture(of: Stage): Stage {
    const clip = of.clip.cloneNode(true) as HTMLElement;
    const drawn = clip.querySelectorAll('canvas');
    of.clip.querySelectorAll('canvas').forEach((canvas, index) => {
        if (canvas.width > 0 && canvas.height > 0) drawn[index]?.getContext('2d')?.drawImage(canvas, 0, 0);
    });
    for (const element of clip.querySelectorAll<HTMLElement>('[data-node-id], [data-canvas-node-root], [data-testid]')) {
        element.removeAttribute('data-node-id');
        element.removeAttribute('data-canvas-node-root');
        element.removeAttribute('data-testid');
    }
    // A window leans towards the pointer; the copy has no pointer on it and starts from where the lean was.
    const leaning = of.clip.querySelector('.porthole:hover .porthole__inside');
    if (leaning) {
        const copy = clip.querySelectorAll<SVGElement>('.porthole__inside')[[...of.clip.querySelectorAll('.porthole__inside')].indexOf(leaning)];
        if (copy) copy.style.transform = getComputedStyle(leaning).transform;
    }
    clip.inert = true;
    clip.setAttribute('aria-hidden', 'true');
    clip.dataset.ghost = '';
    return { clip, paper: clip.querySelector<HTMLElement>('.node-canvas-grid')!, world: clip.querySelector<HTMLElement>('.node-canvas-world')! };
}

function leanBack(ghost: HTMLElement): void {
    const leaning = ghost.querySelector<SVGElement>('.porthole__inside[style]');
    if (!leaning) return;
    void leaning.getBoundingClientRect();
    leaning.style.transform = '';
}

/** The window on a card that is on screen, in the canvas's own pixels. */
function holeOf(nodeId: string): Camera | null {
    const content = stage?.world.firstElementChild as HTMLElement | null | undefined;
    const pane = content?.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(nodeId)}"] .porthole`);
    if (!content || !pane) return null;
    const on = content.getBoundingClientRect();
    const box = pane.getBoundingClientRect();
    const k = on.width / content.offsetWidth;
    if (!(box.width > 0) || !(k > 0)) return null;
    const hole = { x: (box.left - on.left) / k, y: (box.top - on.top) / k, k: 1 };
    holes.set(nodeId, hole);
    return hole;
}

/** Called the moment the level changes, while the old one is still drawn. */
function depart(from: string | null, to: string | null): void {
    if (!stage || prefersReducedMotion()) return;
    rememberSizes(stage.clip);
    putBack();
    const before = trip;
    const going = before && from === (before.ghost.level === 'outer' ? before.inner : before.outer);
    leaving = {
        from,
        to,
        view: viewNow(),
        ghost: picture(stage),
        hole: to === null ? null : holeOf(to),
        // Turning round: the way back is the way there.
        before: going && to === (before.ghost.level === 'outer' ? before.outer : before.inner) ? before : null,
    };
}

/** Called once the new level is drawn, before it is painted. */
export function land(): void {
    const from = leaving;
    leaving = null;
    if (!from || !stage) return;
    const nav = useCanvasNavigationStore.getState();
    if (nav.currentViewNodeId !== from.to) return;
    if (from.to !== null && !nav.views.has(from.to)) fitLevel();

    const at = from.before ? spring.value : null;
    const speed = spring.velocity;
    spring.stop();
    trip?.ghost.clip.remove();
    trip = null;
    still(stage);
    drawPaper(stage.paper, viewNow());

    const inward = from.from === null || pathTo(from.to).some((node) => node.id === from.from);
    const inner = inward ? from.to : from.from;
    const outer = inward ? from.from : from.to;
    if (inner === null) return;
    const path = pathTo(inner);
    const above = path.findIndex((node) => node.id === outer);
    // From one side of the patch to another there is no way through a window.
    if (above === -1 && outer !== null) return;
    const doors = path.slice(above + 1);

    // Where the inside lies on the outer level, through every window between them.
    let hole: Camera | null = null;
    let small: Camera = STILL;
    for (const node of doors) {
        const window = node === doors[0] ? (inward ? from.hole : holeOf(node.id)) : holes.get(node.id);
        const lies = miniatureCamera(insideOf(node.id));
        if (!window || !lies) return;
        const seenThrough = through(small, window);
        hole = seenThrough;
        small = through(seenThrough, lies);
    }
    // The node you were in is gone, and its window with it: you are there at once.
    if (!hole) return;
    const here = viewNow();
    const level = inward ? 'outer' : 'inner';
    trip = {
        outer,
        inner,
        hole,
        small,
        rest: inward ? { outer: from.view, inner: here } : { outer: here, inner: from.view },
        ghost: { ...from.ghost, level },
    };
    if (inward) stage.clip.before(from.ghost.clip);
    else stage.clip.after(from.ghost.clip);
    from.ghost.clip.dataset.flying = '';
    leanBack(from.ghost.clip);
    stage.clip.dataset.flying = '';
    spring.jump(at ?? (inward ? 0 : 1));
    if (hand) spring.to(inward ? 0.08 : 0.92);
    else spring.to(inward ? 1 : 0, { velocity: at === null ? 0 : speed });
}

/** The canvas hands over its level; from here on every change of level is a way in or out. */
export function attachStage(parts: Stage): () => void {
    stage = parts;
    drawPaper(parts.paper, viewNow());
    const stopLevel = useCanvasNavigationStore.subscribe((state, before) => {
        if (state.currentViewNodeId !== before.currentViewNodeId) depart(before.currentViewNodeId, state.currentViewNodeId);
    });
    const stopView = useCanvasStore.subscribe((state, before) => {
        if (!trip && !leaving && (state.pan !== before.pan || state.zoom !== before.zoom)) drawPaper(parts.paper, viewNow());
    });
    return () => {
        stopLevel();
        stopView();
        spring.stop();
        leaving = null;
        arrive();
        if (stage === parts) stage = null;
    };
}

// ── In the hand ─────────────────────────────────────────────────────────────

/** A pinch that is on its way in or out: which way it last went, whether it meant to, and what lets go of it. */
let hand: { inward: boolean; sure: boolean; release: ReturnType<typeof setTimeout> } | null = null;
/** A notch of a wheel, in doublings of size: nobody turns one by accident, and the next may come much later. */
const NOTCH = 0.14;
/** How far the fingers go for the whole way, in doublings of size. */
const REACH = 1.6;
/** A card this wide on the screen is one you are looking into. */
const NEAR = 0.24;
/** This much smaller than it needs to be to be seen whole, and you are on your way out. */
const FAR = 0.62;

function letGo(): void {
    if (!hand) return;
    const { inward, sure } = hand;
    hand = null;
    if (!trip) return;
    // A light pinch springs back, a notch goes all the way.
    const goal = sure ? Number(inward) : inward ? (spring.goal > 0.2 ? 1 : 0) : spring.goal < 0.8 ? 0 : 1;
    const live = trip.ghost.level === 'outer' ? 1 : 0;
    if (goal === live) spring.to(goal);
    else useCanvasNavigationStore.getState().goToLevel(goal === 1 ? trip.inner : trip.outer);
}

function hold(step: number): void {
    if (hand) clearTimeout(hand.release);
    const inward = step > 0;
    hand = { inward, sure: Math.abs(step) >= NOTCH || (hand?.inward === inward && hand.sure), release: setTimeout(letGo, 160) };
}

/**
 * A pinch over `target`, `factor` times larger. True when it took you further
 * in or out, false when it is an ordinary zoom.
 */
export function pinchThrough(factor: number, target: EventTarget | null): boolean {
    if (!stage || prefersReducedMotion()) return false;
    const step = Math.log2(factor);
    if (step === 0) return trip !== null;
    if (trip || leaving) {
        const live = trip?.ghost.level === 'outer' ? 1 : 0;
        if (trip && Math.abs(spring.value - live) < 0.01 && (step > 0) === (live === 1)) {
            // There already: the same pinch goes on as an ordinary zoom.
            if (hand) clearTimeout(hand.release);
            hand = null;
            spring.jump(live);
            arrive();
            return false;
        }
        hold(step);
        spring.to(Math.min(1, Math.max(0, spring.goal + step / REACH)));
        return true;
    }
    const nav = useCanvasNavigationStore.getState();
    if (step > 0) {
        const pane = target instanceof Element ? target.closest('[data-canvas-node-root]') : null;
        const nodeId = pane?.querySelector('.porthole')?.closest<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot;
        const { width } = useCanvasStore.getState().canvasRect;
        if (!nodeId || WINDOW.width * viewNow().k < NEAR * width || insideOf(nodeId).length === 0) return false;
        hold(step);
        nav.enterNode(nodeId);
        return true;
    }
    const wanted = useCanvasStore.getState().zoom * factor;
    const top = nav.currentViewNodeId === null;
    // At the top it is a step back to all the songs. The cards are only measured from where it could come.
    const out = top ? AWAY : FAR;
    if (wanted > out || wanted > wholeZoom() * out) return false;
    if (top) {
        if (!openSongs()) return false;
        fitLevel();
        return true;
    }
    hold(step);
    nav.exitToParent();
    return true;
}
