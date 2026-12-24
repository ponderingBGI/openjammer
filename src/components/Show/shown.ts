/**
 * What a hand can do with the thing under the pointer, as a drawing of that
 * hand can do it: where it presses, where it lets go, and what comes along.
 * Found from what is on the screen, so it is shown on the very thing, and what
 * is shown is what happens (`e2e/core-shown.spec.ts` does each with the mouse).
 */

import { cableHang, cablePath, type CablePoint } from '@openjammer/oj-ui';
import { keysNow, modeNode, useCoreKeys } from '../../core/coreKeys';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { cablesFor, inACable } from '../Canvas/intoCable';
import { landsFrom } from '../Nodes/landing';

type Point = CablePoint;

export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Shown {
    /** Its name in `HINTS`, for the card in the corner. */
    says: 'shownWire' | 'shownTurn' | 'shownMove' | 'shownInside' | 'shownAdd' | 'shownPlay' | 'shownSwitch' | 'shownLevel' | 'shownRepeat' | 'shownJump' | 'shownRoom' | 'shownDock' | 'shownCount' | 'shownOut' | 'shownShake' | 'shownLay' | 'shownKey';
    /** The key that does it, and on what it is drawn. */
    key?: { cap: string; on: Box };
    /** Where the hand presses, unless it is only a key. */
    at?: Point;
    /** Where it lets go, when it pulls. */
    to?: Point;
    /** The way between the two, when that is not straight. */
    way?: string;
    /** It presses twice, holds still before it pulls, or shakes what it holds along `way`. */
    press?: 'twice' | 'long' | 'shake';
    /** What the cable carries that it pulls along its way. */
    cable?: string;
    /** This one comes out of its input with the hand: how it hangs before, when it is taken, and after. */
    loose?: { cable: string; plugged: string; taken: string; pulled: string };
    /** This goes along with the hand. */
    carries?: HTMLElement;
    /** This turns with the hand, one way or the other. */
    turns?: { dial: HTMLElement; by: number };
    /** This grows until it fills the room it is in. */
    opens?: { card: HTMLElement; room: Box };
    /** This grows sideways with the hand, from its left edge. */
    widens?: Box;
    /** The things to add come out here. */
    brings?: Point;
}

/** One gesture, from the hand's coming to its going. */
export const TURN_MS = 2400;
/** How far a pull goes that has no goal of its own. */
const PULL = 72;
/** The way of what is shaken, from where it is taken: to and fro, and off. */
export const SHAKES = `h 34 h -68 h 68 h -68 l 34 ${PULL}`;

const boxOf = (element: Element): Box => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
};
const middle = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });
const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
/** The way to that side with more room: the pull stays in sight. */
const sideways = (from: Point, by: number, room: Box): Point => ({ x: from.x + (from.x + by < room.x + room.width - 24 ? by : -by), y: from.y });

const canvas = () => boxOf(document.querySelector('.node-canvas') ?? document.body);
/** The canvas as far as nothing stands over it. */
export const paper = (): Box => {
    const room = canvas();
    const dock = document.querySelector('.oj-dock-edge')?.getBoundingClientRect().top ?? Infinity;
    return { ...room, height: Math.min(room.height, dock - room.y) };
};
const holds = (room: Box, { x, y }: Point) => x > room.x && y > room.y && x < room.x + room.width && y < room.y + room.height;

/** The cable to the nearest card that takes it, one that is not there yet before one that is. */
function wire(socket: HTMLElement): Shown[] {
    const { nodeId = '', portId = '', portType = '' } = socket.dataset;
    const { nodes, connections } = useGraphStore.getState();
    const out = nodes.get(nodeId)?.ports.find((port) => port.id === portId)?.direction !== 'input';
    const at = middle(boxOf(socket));
    const room = paper();
    const goals = [...document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')].flatMap((card) => {
        const node = nodes.get(card.dataset.canvasNodeRoot!);
        const port = node && node.id !== nodeId ? landsFrom({ nodeId, portId }, node) : null;
        const goal = port && card.querySelector(`[data-port-id="${CSS.escape(port)}"]`);
        if (!goal) return [];
        const to = middle(boxOf(goal));
        const there = [...connections.values()].some((one) => (out
            ? one.sourceNodeId === nodeId && one.sourcePortId === portId && one.targetNodeId === node!.id
            : one.targetNodeId === nodeId && one.targetPortId === portId && one.sourceNodeId === node!.id));
        return holds(room, to) ? [{ to, far: far(at, to) + (there ? 1e4 : 0) }] : [];
    });
    const goal = goals.sort((a, b) => a.far - b.far)[0];
    return goal ? [{ says: 'shownWire', at, to: goal.to, way: cablePath(at, goal.to), cable: portType }] : [];
}

/** Where a cable is on the screen, so far along it. By the canvas's own measure: WebKit's `getScreenCTM` leaves out how far it is zoomed. */
const onScreen = (line: SVGPathElement, along: number): Point => useCanvasStore.getState().canvasToScreen(line.getPointAtLength(along));

/** A cable that is taken anywhere, and hangs from the hand by its output then. */
function pullOut(cable: Element, at: Point): Shown[] {
    // Onto the free paper: let go on a card it could go in again.
    const goals = [24, -24, 0].map((aside) => ({ x: at.x + aside, y: at.y + PULL }));
    const to = goals.find(({ x, y }) => !document.elementFromPoint(x, y)?.closest('[data-canvas-node-root]')) ?? goals[0]!;
    const line = cable.querySelector<SVGPathElement>('.oj-cable__hit');
    const kind = /oj-cable--(\w+)/.exec(cable.querySelector('.oj-cable')?.getAttribute('class') ?? '')?.[1];
    if (!line || !kind) return [{ says: 'shownOut', at, to }];
    const [out, into] = [0, line.getTotalLength()].map((along) => onScreen(line, along));
    // One curve each, so that the one turns into the other.
    const from = out!;
    const hangs = (end: Point) => cablePath(from, end, { ...cableHang(from, end), along: undefined });
    return [{ says: 'shownOut', at, to, loose: { cable: kind, plugged: hangs(into!), taken: hangs(at), pulled: hangs(to) } }];
}

/** A dial, a fader, a line: along the way it moves, and back into its range from either end. */
function turn(dial: HTMLElement): Shown[] {
    // A cable or the song turns it: a hand cannot.
    if (dial.getAttribute('aria-disabled') === 'true') return [];
    const box = boxOf(dial);
    const upright = dial.getAttribute('aria-orientation') === 'vertical';
    const [now, low, high] = ['aria-valuenow', 'aria-valuemin', 'aria-valuemax'].map((name) => Number(dial.getAttribute(name)));
    const by = now! > (low! + high!) / 2 ? -1 : 1;
    const at = middle(box);
    // The end of a clip fades out over more of it the further left its handle is.
    const along = dial.matches('.arrangement-clip-shape__fade.is-out') ? -by : by;
    const handle = dial instanceof HTMLElement && Math.min(box.width, box.height) < 14;
    return [{
        says: 'shownTurn', at,
        to: upright ? { x: at.x, y: at.y - (by * PULL) / 2 } : { x: at.x + (along * PULL) / 2, y: at.y },
        ...(dial.matches('.oj-knob') ? { turns: { dial, by } } : handle && { carries: dial }),
    }];
}

/** The bead of a picture that is nearest to the pointer. */
function bead(picture: Element, pointer: Point): Shown[] {
    const beads = [...picture.querySelectorAll('[data-bead]:not(.is-driven)')].map((one) => middle(boxOf(one)));
    const at = beads.sort((a, b) => far(a, pointer) - far(b, pointer))[0];
    if (!at) return [];
    const box = boxOf(picture);
    const centre = middle(box);
    return [{
        says: 'shownTurn', at,
        to: { x: at.x + (at.x > centre.x ? -1 : 1) * box.width * 0.22, y: at.y + (at.y > centre.y ? -1 : 1) * box.height * 0.24 },
    }];
}

/** An effect comes out of its cable when it is shaken; out of one, it goes into the nearest that it is laid on. */
function effect(id: string, body: Element, at: Point): Shown[] {
    const node = useGraphStore.getState().nodes.get(id);
    if (!node) return [];
    if (inACable(node)) {
        const to = { x: at.x, y: at.y + PULL };
        return [{ says: 'shownShake', at, to, way: `M ${at.x} ${at.y} ${SHAKES}`, press: 'shake', carries: body as HTMLElement }];
    }
    const [box, room] = [boxOf(body), paper()];
    const centre = middle(box);
    const middles = (cablesFor(node)?.cables ?? []).flatMap(({ line }) => {
        const on = onScreen(line, line.getTotalLength() / 2);
        return holds(room, on) ? [on] : [];
    });
    const goal = middles.sort((a, b) => far(a, centre) - far(b, centre))[0];
    // The card's middle comes to lie on it.
    return goal ? [{ says: 'shownLay', at, to: { x: at.x + goal.x - centre.x, y: at.y + goal.y - centre.y }, carries: body as HTMLElement }] : [];
}

/** Into it and, with the hand, somewhere else. */
function card(frame: HTMLElement, pointer: Point): Shown[] {
    const body = frame.querySelector<HTMLElement>('.oj-node') ?? frame;
    const room = paper();
    const head = boxOf(frame.querySelector('.oj-node__header') ?? frame);
    // Taken by its head: what is on the rest of it may be there to be turned.
    const at = { x: within(pointer.x, head.x + 12, head.x + head.width - 12), y: head.y + head.height / 2 };
    const to = sideways(at, PULL, room);
    return [
        { says: 'shownInside', key: { cap: keysNow('E'), on: boxOf(body) }, opens: { card: body, room } },
        { says: 'shownMove', at, to: { x: to.x, y: to.y + 18 }, carries: body },
        ...effect(frame.dataset.canvasNodeRoot!, body, at),
    ];
}

/** The number that switches a keyboard on, and its keys. */
function keys(frame: HTMLElement, key: Element | null): Shown[] {
    const node = frame.dataset.canvasNodeRoot!;
    const number = useCoreKeys.getState().modes.get(node);
    return [
        ...(number !== undefined && modeNode() !== node ? [{ says: 'shownSwitch' as const, key: { cap: String(number), on: boxOf(frame.querySelector('[data-core-keys-on]') ?? frame) } }] : []),
        ...(key ? [{ says: 'shownPlay' as const, at: middle(boxOf(key)) }] : []),
    ];
}

function clip(element: HTMLElement, pointer: Point): Shown[] {
    const box = boxOf(element);
    const all = boxOf(element.closest('.arrangement-scroll') ?? element);
    const heads = document.querySelector('.arrangement-track__header')?.getBoundingClientRect().right ?? all.x;
    const lanes = { ...all, x: heads, width: all.x + all.width - heads };
    const left = Math.max(box.x, lanes.x);
    const right = Math.min(box.x + box.width, lanes.x + lanes.width);
    // Below its middle, where the line of its level is not.
    const at = { x: within(pointer.x, left + 14, right - 14), y: box.y + box.height * 0.8 };
    return [
        { says: 'shownMove', at, to: sideways(at, PULL, lanes), carries: element },
        { says: 'shownInside', at, press: 'twice', opens: { card: element, room: lanes } },
    ];
}

function ruler(element: Element, pointer: Point): Shown[] {
    const box = boxOf(element);
    const dock = boxOf(element.closest('.arrangement-scroll') ?? element);
    const at = { x: pointer.x, y: box.y + box.height - 8 };
    const to = { x: at.x + PULL, y: at.y };
    const line = { x: at.x, y: box.y, width: PULL, height: dock.y + dock.height - box.y };
    return [
        { says: 'shownJump', at },
        ...(to.x < box.x + box.width ? [{ says: 'shownRoom' as const, at, to, press: 'long' as const, widens: line }] : []),
    ];
}

function dock(edge: Element, pointer: Point): Shown[] {
    const box = boxOf(edge);
    const at = { x: pointer.x, y: box.y + box.height / 2 };
    return [{ says: 'shownDock', at, to: { x: at.x, y: at.y + (at.y > window.innerHeight * 0.6 ? -PULL : PULL) } }, { says: 'shownDock', key: { cap: 'Tab', on: box } }];
}

/** The things that show something, the innermost first. One that does nothing but be pressed says so with its words. */
const THINGS: ReadonlyArray<readonly [selector: string, shows: (element: HTMLElement, pointer: Point) => Shown[]]> = [
    ['[data-port-id][data-node-id]', wire],
    ['.arrangement-clip__level:not([aria-disabled])', (line, pointer) => {
        const clip = middle(boxOf(line.parentElement!));
        return [{ says: 'shownLevel', at: pointer, to: { x: pointer.x, y: pointer.y + (pointer.y < clip.y ? PULL : -PULL) / 4 }, carries: line }];
    }],
    ['[role="slider"]', turn],
    ['.sound-picture', (element, pointer) => {
        const shown = bead(element, pointer);
        return shown.length ? shown : card(element.closest<HTMLElement>('[data-canvas-node-root]')!, pointer);
    }],
    ['.arrangement-clip', clip],
    ['.arrangement-clip-roll', (element) => {
        const at = middle(boxOf(element));
        return [{ says: 'shownRepeat', at, to: { x: at.x + PULL * 1.5, y: at.y }, widens: { ...boxOf(element), x: at.x, width: PULL * 1.5 } }];
    }],
    ['.arrangement-ruler-viewport', ruler],
    ['.arrangement-track__header', (element, pointer) => {
        const box = boxOf(element);
        const at = { x: within(pointer.x, box.x + 20, box.x + box.width - 20), y: pointer.y };
        return element.querySelector('.arrangement-track__volume') ? [{ says: 'shownLevel', at, to: sideways(at, PULL / 2, box) }] : [];
    }],
    ['.oj-dock-edge__grip', dock],
    ['[data-core-key]', (element) => keys(element.closest<HTMLElement>('[data-canvas-node-root]')!, element)],
    ['[data-cable]', pullOut],
    // To the left, as what comes before the song is.
    ['.oj-transport__click', (element) => {
        const at = middle(boxOf(element));
        return [{ says: 'shownCount', at, to: { x: at.x - 24, y: at.y } }];
    }],
    // Onto a key that does nothing yet, where there is one near.
    ['.keyboard-picture__key.does:not([data-key="Escape"])', (element) => {
        const at = middle(boxOf(element));
        const others = [...element.parentElement!.querySelectorAll<HTMLElement>('[data-key]:not([data-key="Escape"])')].filter((one) => one !== element);
        const panel = element.closest('.oj-beside');
        const goal = others.map((one) => ({ to: middle(boxOf(one)), taken: one.matches('.does') ? 1e4 : 0 })).filter(({ to }) => far(at, to) > PULL / 2 && (!panel || holds(boxOf(panel), to)))
            .sort((a, b) => a.taken + far(at, a.to) - b.taken - far(at, b.to))[0];
        return goal ? [{ says: 'shownKey', at, to: goal.to, carries: element }] : [];
    }],
    ['button, input, select, textarea, a', () => []],
    ['[data-canvas-node-root]', (element, pointer) => [...keys(element, null), ...card(element, pointer)]],
    ['.node-canvas', (_, pointer) => [{ says: 'shownAdd', at: pointer, press: 'twice', brings: pointer }]],
];

/** The thing under the pointer that shows something, and what: `null` when there is none. */
export function shownOn(under: Element | null, pointer: Point): { thing: HTMLElement; shows: Shown[] } | null {
    for (let element = under; element; element = element.parentElement) {
        const found = THINGS.find(([selector]) => element.matches(selector));
        if (found) return { thing: element as HTMLElement, shows: found[1](element as HTMLElement, pointer) };
    }
    return null;
}

