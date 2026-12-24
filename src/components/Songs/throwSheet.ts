/**
 * A sheet in the hand. It comes along when it is pulled, leaning the way it
 * goes, and lies back in its place when it is let go, or in the one it got
 * there. Thrown, or let go over the edge, it flies off the way it was going.
 */

import { prefersReducedMotion, Spring } from '../../motion/spring';

/** From here on it is pulled, not pressed. */
const PULLED = 6;
/** Let go this fast it is thrown, in pixels a second. */
const THROWN = 650;
/** The hand's speed is that of its last moments, in milliseconds. */
const LATELY = 90;

/** What a hand can do with the sheet it holds. */
export interface SheetHand {
    /** It has flown off: whether it is gone. */
    gone: () => Promise<boolean>;
    /** It is held here now, and moves this fast, in pixels a second. */
    held?: (at: { x: number; y: number }, speed: number) => void;
    /** It is let go; not `here` when the hand was taken from it. Whether it got a place, in which it lies now. */
    letGo?: (here: boolean) => boolean;
    /** It was drawn somewhere else than before. */
    moved?: () => void;
}
/** How a sheet goes that no hand threw: down off the table. */
const FALLS = { x: 260, y: 1500 };

const lean = (speed: number) => Math.max(-14, Math.min(14, speed / 90));

export const isLifted = (sheet: HTMLElement): boolean => sheet.popover === 'manual';

/** The list put it elsewhere, and what is taken out of the page is laid down there. */
export const holdUp = (sheet: HTMLElement): void => { if (isLifted(sheet) && !sheet.matches(':popover-open')) sheet.showPopover?.(); };

/** Above everything, where the list it lies in cannot cut it off. */
function lift(sheet: HTMLElement): void {
    if (isLifted(sheet)) return;
    const { left, top } = sheet.getBoundingClientRect();
    sheet.popover = 'manual';
    Object.assign(sheet.style, { inset: 'auto', left: `${left}px`, top: `${top}px`, margin: '0' });
    sheet.showPopover?.();
}

function layDown(sheet: HTMLElement): void {
    if (isLifted(sheet)) sheet.hidePopover?.();
    sheet.popover = null;
    for (const said of ['inset', 'left', 'top', 'margin', 'transform']) sheet.style.removeProperty(said);
}

/** It flies off from where it is; when it cannot go, it lies there again. */
async function flyOff(sheet: HTMLElement, from: { x: number; y: number }, speed: { x: number; y: number }, gone: () => Promise<boolean>): Promise<void> {
    lift(sheet);
    const fast = Math.max(THROWN, Math.hypot(speed.x, speed.y));
    const [towardX, towardY] = Math.hypot(speed.x, speed.y) < 1 ? [0, 1] : [speed.x / Math.hypot(speed.x, speed.y), speed.y / Math.hypot(speed.x, speed.y)];
    const far = Math.hypot(window.innerWidth, window.innerHeight);
    const end = `translate(${from.x + towardX * far}px, ${from.y + towardY * far}px) rotate(${lean(speed.x) * 3}deg)`;
    if (!prefersReducedMotion() && sheet.animate) {
        const start = sheet.style.transform || 'none';
        await sheet.animate([{ transform: start }, { transform: end }], { duration: Math.max(260, Math.min(620, (1000 * far) / fast)), easing: 'cubic-bezier(.2,.4,.6,1)', fill: 'forwards' }).finished.catch(() => undefined);
    }
    await gone();
    for (const animation of sheet.getAnimations?.() ?? []) animation.cancel();
    layDown(sheet);
}

/** Without a hand: the key, the button. */
export const dropSheet = (sheet: HTMLElement, gone: () => Promise<boolean>): Promise<void> => flyOff(sheet, { x: 0, y: 0 }, FALLS, gone);

/** The hand took hold of a sheet. */
export function pullSheet(down: PointerEvent, sheet: HTMLElement, hand: SheetHand): void {
    if (down.button !== 0) return;
    const at = { x: 0, y: 0 };
    let path = [{ x: down.clientX, y: down.clientY, t: down.timeStamp }];
    let pulled = false;
    const turn = new Spring(0, { response: 0.3, damping: 0.7, onFrame: draw });
    function draw(): void {
        sheet.style.transform = `translate(${at.x}px, ${at.y}px) rotate(${turn.value}deg)`;
        hand.moved?.();
    }
    const heldNow = () => {
        const { x, y } = path.at(-1)!;
        const speed = speedNow(performance.now());
        hand.held?.({ x, y }, Math.hypot(speed.x, speed.y));
    };
    let rests: ReturnType<typeof setInterval> | undefined;
    const speedNow = (now: number) => {
        // Where it was that long ago is the last place known by then: a slow computer says few.
        const first = path.filter(({ t }) => now - t >= LATELY).at(-1) ?? path[0]!;
        const last = path.at(-1)!;
        const seconds = (now - first.t) / 1000;
        return seconds > 0 ? { x: (last.x - first.x) / seconds, y: (last.y - first.y) / seconds } : { x: 0, y: 0 };
    };
    const move = (event: PointerEvent) => {
        if (event.pointerId !== down.pointerId) return;
        [at.x, at.y] = [event.clientX - down.clientX, event.clientY - down.clientY];
        if (!pulled) {
            if (Math.hypot(at.x, at.y) < PULLED) return;
            pulled = true;
            lift(sheet);
            sheet.dataset.pulled = '';
            sheet.setPointerCapture?.(down.pointerId);
        }
        path = [...path.slice(-20), { x: event.clientX, y: event.clientY, t: event.timeStamp }];
        turn.to(lean(speedNow(event.timeStamp).x));
        draw();
        heldNow();
        // A hand that stands still says nothing more: it is asked.
        clearInterval(rests);
        rests = setInterval(heldNow, LATELY + 10);
    };
    const over = (event: PointerEvent) => {
        if (event.pointerId !== down.pointerId) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', over);
        window.removeEventListener('pointercancel', over);
        clearInterval(rests);
        if (!pulled) return;
        delete sheet.dataset.pulled;
        // The press that ends a pull opens nothing.
        const swallow = (click: Event) => { click.preventDefault(); click.stopPropagation(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, true));
        turn.stop();
        const speed = speedNow(event.timeStamp);
        const lies = hand.letGo?.(event.type === 'pointerup');
        const outside = event.clientX < 0 || event.clientY < 0 || event.clientX > window.innerWidth || event.clientY > window.innerHeight;
        if (!lies && event.type === 'pointerup' && (outside || Math.hypot(speed.x, speed.y) > THROWN)) return void flyOff(sheet, at, Math.hypot(speed.x, speed.y) < 1 ? at : speed, hand.gone);
        // Its place may be another one by now.
        const place = sheet.parentElement!.getBoundingClientRect();
        const [toX, toY] = [place.left - Number.parseFloat(sheet.style.left), place.top - Number.parseFloat(sheet.style.top)];
        const [fromX, fromY, leaning] = [at.x - toX, at.y - toY, turn.value];
        const back = new Spring(1, {
            response: 0.38, damping: 0.8, rest: 0.002,
            onFrame: (t) => {
                sheet.style.transform = `translate(${toX + fromX * t}px, ${toY + fromY * t}px) rotate(${leaning * t}deg)`;
                hand.moved?.();
            },
            onRest: () => {
                layDown(sheet);
                hand.moved?.();
            },
        });
        back.to(0);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', over);
    window.addEventListener('pointercancel', over);
}
