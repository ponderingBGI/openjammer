/**
 * The cables that move, on one canvas under the others.
 *
 * All cables lie in one drawing, and a cable is as wide as the way it takes: one that
 * moves has every other that crosses its box painted anew, and with sound in them that
 * is the whole window for every picture, by the processor. So one that moves is taken
 * out of that drawing and is put on a canvas instead, the same line in the same colour,
 * width and light, as sharp at every zoom: the canvas is as large as the window and is
 * drawn anew with every step of the camera. Once nothing has moved for a moment they all
 * go back, at once, so a song that stands still has no canvas.
 *
 * What a hand has to do with stays in the drawing, whose style says how that looks: one
 * that is pointed at, chosen, held or parted. All of them can be pressed there.
 */

import type { CableCurve, CableHandle, CableLook, CableProps } from '@openjammer/oj-ui';
import { useCanvasStore } from '../../store/canvasStore';
import { inFlight } from './flight';

type Kind = CableProps['kind'];

export interface Drawn {
    handle: () => CableHandle | null;
    kind: Kind;
}

/** This long after the last one moved they go back into the drawing. */
const QUIET_MS = 1000;

const live = new Map<Drawn, CableLook>();
let canvas: HTMLCanvasElement | null = null;
let context: CanvasRenderingContext2D | null = null;
let layerRoot: HTMLElement | null = null;
let hoveredTarget: Element | null = null;
let asked = false;
let quiet: ReturnType<typeof setTimeout> | null = null;
let movedAt = 0;
/** Read once, and again when the theme or how far away the canvas is seen from is another. */
let styles: { far: string | undefined; wider: number; colours: Record<Kind, string> } | null = null;

function isByHand(root: Element | null | undefined): boolean {
    if (!root) return false;
    if (hoveredTarget !== null && (root === hoveredTarget || root.contains(hoveredTarget))) return true;
    const cls = root.classList;
    if (cls.contains('is-selected') || cls.contains('is-open') || cls.contains('is-temp')) return true;
    for (let parent = root.parentElement; parent && parent !== layerRoot; parent = parent.parentElement) {
        if (parent.classList.contains('is-parted')) return true;
    }
    return false;
}

/** Draw a cable as it looks now. `moves`: it is soon to look different. */
export function drawAmongLive(cable: Drawn, look: CableLook, moves: boolean): void {
    if (!live.has(cable) && !(moves && context && !inFlight() && !useCanvasStore.getState().ghostMode)) {
        cable.handle()?.draw(look);
        return;
    }
    live.set(cable, look);
    movedAt = performance.now();
    quiet ??= setTimeout(rest, QUIET_MS);
    lookAgain();
}

/** It is gone from the canvas of cards. */
export function leaveLive(cable: Drawn): void {
    if (live.delete(cable)) lookAgain();
}

/** Something about how they are drawn may have changed. They are painted once, before the window is. */
export function lookAgain(): void {
    if (asked || !live.size) return;
    asked = true;
    queueMicrotask(() => {
        asked = false;
        paint();
    });
}

function rest(): void {
    quiet = null;
    const left = movedAt + QUIET_MS - performance.now();
    if (left > 1) quiet = setTimeout(rest, left);
    else putBack();
}

/** All of them into the drawing again. */
export function putBack(): void {
    if (quiet !== null) clearTimeout(quiet);
    quiet = null;
    for (const [cable, look] of live) cable.handle()?.draw(look);
    live.clear();
    paint();
}

/** Lay a curve on the canvas as `cablePath` and `smoothPath` write it. */
function trace(on: CanvasRenderingContext2D, curve: CableCurve): void {
    on.beginPath();
    if (!(curve instanceof Float64Array)) {
        const { start, a, b, end } = curve;
        on.moveTo(start.x, start.y);
        on.bezierCurveTo(a.x, a.y, b.x, b.y, end.x, end.y);
        return;
    }
    on.moveTo(curve[0]!, curve[1]!);
    const last = curve.length - 2;
    for (let i = 2; i < last; i += 2) {
        const [x, y, nextX, nextY] = [curve[i]!, curve[i + 1]!, curve[i + 2]!, curve[i + 3]!];
        if (i + 2 === last) on.quadraticCurveTo(x, y, nextX, nextY);
        else on.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
    }
}

function paint(): void {
    if (!canvas || !context) return;
    canvas.hidden = !live.size;
    if (!live.size) return;
    const { pan, zoom, canvasRect } = useCanvasStore.getState();
    const ratio = window.devicePixelRatio || 1;
    const [across, up] = [Math.round(canvasRect.width * ratio), Math.round(canvasRect.height * ratio)];
    if (canvas.width !== across || canvas.height !== up) {
        [canvas.width, canvas.height] = [across, up];
        [canvas.style.width, canvas.style.height] = [`${across / ratio}px`, `${up / ratio}px`];
    }
    // It lies in what the camera moves, and stays where the window is.
    canvas.style.transform = `scale(${1 / zoom}) translate(${-pan.x}px, ${-pan.y}px)`;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, across, up);
    context.setTransform(zoom * ratio, 0, 0, zoom * ratio, pan.x * ratio, pan.y * ratio);
    context.lineCap = context.lineJoin = 'round';
    const { wider, colours } = stylesOf(canvas);
    for (const [{ handle, kind }, look] of live) {
        const cable = handle();
        if (!cable) continue;
        if (isByHand(cable.root)) {
            cable.draw(look);
            continue;
        }
        context.strokeStyle = colours[kind];
        let traced: CableCurve | null = null;
        for (const { line, width, opacity } of cable.lend(look, wider)) {
            if (opacity === 0) continue;
            context.globalAlpha = opacity;
            context.lineWidth = width;
            if (typeof line === 'string') {
                context.stroke(new Path2D(line));
                continue;
            }
            // Its glow lies along the same line as the cable: that is laid once.
            if (line !== traced) trace(context, line);
            traced = line;
            context.stroke();
        }
    }
}

function stylesOf(element: HTMLElement): NonNullable<typeof styles> {
    const { far } = element.parentElement?.dataset ?? {};
    if (styles && styles.far === far) return styles;
    const style = getComputedStyle(element);
    const colour = (kind: Kind) => style.getPropertyValue(`--${kind}-connection`).trim();
    return (styles = {
        far,
        wider: Number(style.getPropertyValue('--oj-cable-far')) || 1,
        colours: { audio: colour('audio'), control: colour('control'), universal: colour('universal') },
    });
}

/** The canvas they are drawn on. Returns what to do when it goes. */
export function attachLive(element: HTMLCanvasElement): () => void {
    canvas = element;
    // By the graphics card in the desktop app on Linux too (`keepCanvases.ts`): it is painted again and again, and is not there when it is not.
    context = element.getContext('2d', { willReadFrequently: false });
    const stop = useCanvasStore.subscribe((state, before) => {
        if (state.ghostMode && !before.ghostMode) putBack();
        else if (state.pan !== before.pan || state.zoom !== before.zoom || state.canvasRect !== before.canvasRect) lookAgain();
    });
    const theme = new MutationObserver(() => {
        styles = null;
        lookAgain();
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] });
    // One that is pointed at goes into the drawing, also while none moves.
    const layer = element.parentElement;
    layerRoot = layer;
    const onOver = (event: Event) => {
        hoveredTarget = event.target instanceof Element ? event.target : null;
        lookAgain();
    };
    const onOut = (event: PointerEvent) => {
        const next = event.relatedTarget instanceof Element && layer?.contains(event.relatedTarget) ? event.relatedTarget : null;
        if (next !== hoveredTarget) {
            hoveredTarget = next;
            lookAgain();
        }
    };
    const onLeave = () => {
        if (hoveredTarget !== null) {
            hoveredTarget = null;
            lookAgain();
        }
    };
    layer?.addEventListener('pointerover', onOver);
    layer?.addEventListener('pointerout', onOut);
    layer?.addEventListener('pointerleave', onLeave);
    return () => {
        putBack();
        stop();
        theme.disconnect();
        layer?.removeEventListener('pointerover', onOver);
        layer?.removeEventListener('pointerout', onOut);
        layer?.removeEventListener('pointerleave', onLeave);
        canvas = context = styles = layerRoot = hoveredTarget = null;
    };
}
