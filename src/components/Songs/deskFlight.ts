/**
 * Stepping back from a song until it is a sheet among the others, and going
 * into one of them.
 *
 * The open song is not a picture: its canvas, its timeline and its bar are
 * the ones it is played on, made as small as their sheet, and they go on
 * moving while it plays. One camera looks at the sheets, and all of the app
 * lies on its own; going in moves that camera into a sheet until it fills the
 * window. One spring moves it, from wherever it is and with the speed it has.
 */

import { nextPageAfter } from '../../core/nextPage';
import { Spring } from '../../motion/spring';
import { between, css, drawPaper, STILL, through, type Camera } from '../Canvas/camera';

interface Desk {
    /** What the camera moves: the sheets, and the fresh ones at the foot. */
    world: HTMLElement;
    paper: HTMLElement;
    /** The sheet the open song lies on. */
    here: () => HTMLElement | null;
    /** The camera came to the sheets, or into the one it went to. */
    onRest: (into: HTMLElement | null) => void;
}

/** The corners of a sheet, in its own pixels (`--radius-lg`). */
const ROUND = 14;

let stage: HTMLElement | null = null;
let desk: Desk | null = null;
/** The sheet the camera goes into, or came out of. */
let into: HTMLElement | null = null;
/** It is where it was going. */
let landed = (): void => {};
/** Where it looks from when it is not in a sheet. */
let away: Camera = STILL;
/** How far the sheet of the open song still is from its place, on its way there. */
let drift = { x: 0, y: 0 };

const spring = new Spring(0, { response: 0.62, rest: 0.0008, onFrame: draw, onRest: (t) => desk?.onRest(t === 0 ? into : null) });

/** What the app is drawn in: all of what a song is seen and played on. */
export function attachStage(element: HTMLElement | null): void {
    stage = element;
}

/** Where a sheet lies as it is seen from afar. What a hand does to it does not count. */
function placeOf(sheet: HTMLElement): { x: number; y: number; width: number } {
    let x = 0;
    let y = 0;
    for (let at: HTMLElement | null = sheet; at && at !== desk?.world; at = at.offsetParent as HTMLElement | null) {
        x += at.offsetLeft - at.scrollLeft;
        y += at.offsetTop - at.scrollTop;
    }
    return { x, y, width: sheet.offsetWidth };
}

/** The camera for which a sheet is the whole window. */
function inside(sheet: HTMLElement): Camera {
    const { x, y, width } = placeOf(sheet);
    const k = window.innerWidth / Math.max(1, width);
    return { x: -x * k, y: -y * k, k };
}

function draw(t: number): void {
    if (!desk) return;
    const camera = into?.isConnected ? between(inside(into), away, t) : away;
    desk.world.style.transform = css(camera);
    drawPaper(desk.paper, camera);
    // The rest of the way is not seen.
    if (t < 0.02) landed();
    // The corners are gone by the time a sheet is the window.
    const round = ROUND * Math.min(1, t / 0.3);
    desk.world.style.setProperty('--sheet-round', `${round}px`);
    const here = desk.here();
    if (!stage || !here) return;
    const { x, y, width } = placeOf(here);
    const small = { x: x + drift.x, y: y + drift.y, k: width / window.innerWidth };
    stage.style.transform = css(through(camera, small));
    stage.style.borderRadius = `${round / small.k}px`;
}

/** The sheet of the open song goes to another place, and the song on it along. */
export function driftHere(by: { x: number; y: number }): void {
    if (by.x === drift.x && by.y === drift.y) return;
    drift = by;
    drawDesk();
}

/** Drawn again where it is: the sheets were scrolled, or lie differently. */
export const drawDesk = (): void => draw(spring.value);

/** The sheets are there, under the song: step back from it. */
export function stepBackToDesk(next: Desk): () => void {
    desk = next;
    into = next.here();
    away = STILL;
    if (stage) stage.dataset.away = '';
    spring.jump(0);
    spring.to(1);
    return () => {
        spring.stop();
        landed();
        desk = null;
        into = null;
        drift = { x: 0, y: 0 };
        if (!stage) return;
        delete stage.dataset.away;
        stage.style.transform = '';
        stage.style.borderRadius = '';
        // What measured itself meanwhile did it on something small.
        window.dispatchEvent(new Event('resize'));
    };
}

/** Into a sheet, from wherever the camera is; without one, back to all of them. */
export function flyInto(sheet: HTMLElement | null): void {
    if (!desk) return;
    if (!sheet) {
        landed();
        away = STILL;
        spring.to(1);
        return;
    }
    if (sheet !== into && spring.value < 1) {
        // On its way elsewhere: from here on this is where it comes from.
        away = into?.isConnected ? between(inside(into), away, spring.value) : away;
        spring.jump(1);
    }
    into = sheet;
    nextPageAfter(new Promise((over) => { landed = over; }));
    spring.to(0);
}

/** Whether the camera stands still before the sheets. */
export const atDesk = (): boolean => desk !== null && !spring.moving && spring.value === 1;
