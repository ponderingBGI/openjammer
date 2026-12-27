import { readFileSync } from 'node:fs';
import { CABLE_LINES, strokeOf } from '../../../../packages/oj-ui/src/components/Cable/cableLook';
import type { CableHandle, CableLook } from '@openjammer/oj-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '../../../store/canvasStore';
import { attachLive, drawAmongLive, leaveLive, type Drawn } from '../liveCables';

const look = (wire: string, signal = 0.5): CableLook => ({ line: 'M 0 0 L 9 0', wire, signal, curve: new Float64Array(4), hang: { a: { x: 0, y: 0 }, b: { x: 9, y: 0 } }, middle: { x: 4, y: 0 } });

let strokes: Array<{ d: string; width: number; alpha: number; zoom: number }> = [];
let clears = 0;
let context: { globalAlpha: number; lineWidth: number };
let detach = () => {};
const canvas = () => document.querySelector('canvas')!;

function cable(root: Element = document.createElementNS('http://www.w3.org/2000/svg', 'g')) {
    const drawn: string[] = [];
    const handle: CableHandle = {
        draw: ({ wire }) => { drawn.push(wire); },
        lend: ({ wire, signal }, far) => [strokeOf('glow', wire, signal), strokeOf('wire', wire, signal, far)],
        root: root as SVGGElement,
    };
    return { drawn, one: { handle: () => handle, kind: 'audio' } satisfies Drawn, root };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    strokes = [];
    clears = 0;
    let zoom = 1;
    context = Object.assign({ globalAlpha: 1, lineWidth: 1 }, { clearRect: () => { clears++; strokes = []; }, setTransform: (k: number) => { zoom = k; }, stroke: (path?: { d: string }) => strokes.push({ d: path?.d ?? '', width: context.lineWidth, alpha: context.globalAlpha, zoom }) });
    vi.stubGlobal('Path2D', class { d: string; constructor(d: string) { this.d = d; } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    document.body.innerHTML = '<div><canvas hidden></canvas></div>';
    useCanvasStore.setState({ zoom: 1, pan: { x: 0, y: 0 }, ghostMode: false });
    detach = attachLive(canvas());
});
afterEach(() => {
    detach();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('the cables that move', () => {
    it('are on the canvas while they do, and go back into the drawing together once all are quiet', async () => {
        const [still, a, b] = [cable(), cable(), cable()];
        drawAmongLive(still.one, look('still'), false);
        drawAmongLive(a.one, look('a1'), true);
        drawAmongLive(b.one, look('b1'), true);
        await Promise.resolve();
        expect(still.drawn).toEqual(['still']);
        expect([a.drawn, b.drawn]).toEqual([[], []]);
        expect(canvas().hidden).toBe(false);
        // One picture for all of them.
        expect(clears).toBe(1);
        expect(strokes.map(({ d }) => d)).toEqual(['a1', 'a1', 'b1', 'b1']);
        // One that has come to rest waits for the others.
        vi.advanceTimersByTime(700);
        drawAmongLive(a.one, look('a2'), false);
        vi.advanceTimersByTime(700);
        expect(b.drawn).toEqual([]);
        vi.advanceTimersByTime(700);
        expect([a.drawn, b.drawn]).toEqual([['a2'], ['b1']]);
        expect(canvas().hidden).toBe(true);
    });

    it('follow the camera', async () => {
        const { one } = cable();
        drawAmongLive(one, look('a'), true);
        useCanvasStore.setState({ zoom: 2, pan: { x: 30, y: 40 } });
        await Promise.resolve();
        expect(strokes[0]!.zoom).toBe(2);
        expect(canvas().style.transform).toBe('scale(0.5) translate(-30px, -40px)');
        useCanvasStore.setState({ zoom: 4 });
        await Promise.resolve();
        expect(strokes[0]!.zoom).toBe(4);
    });

    it('stay in the drawing under a hand, and in ghost mode', async () => {
        const chosen = cable();
        chosen.root.classList.add('is-selected');
        drawAmongLive(chosen.one, look('a'), true);
        await Promise.resolve();
        expect(chosen.drawn).toEqual(['a']);
        expect(strokes).toEqual([]);
        chosen.root.classList.remove('is-selected');
        drawAmongLive(chosen.one, look('b'), true);
        await Promise.resolve();
        expect(strokes.map(({ d }) => d)).toEqual(['b', 'b']);
        useCanvasStore.setState({ ghostMode: true });
        expect(chosen.drawn).toEqual(['a', 'b']);
        drawAmongLive(chosen.one, look('c'), true);
        expect(chosen.drawn).toEqual(['a', 'b', 'c']);
    });

    it('are gone with their card', async () => {
        const { one, drawn } = cable();
        drawAmongLive(one, look('a'), true);
        await Promise.resolve();
        leaveLive(one);
        vi.advanceTimersByTime(2000);
        expect(drawn).toEqual([]);
        expect(canvas().hidden).toBe(true);
    });

    it('lay their line once for the glow and the cable, as the drawing has it', async () => {
        const laid: string[] = [];
        const say = (what: string) => (...at: number[]) => { laid.push(`${what} ${at.join(' ')}`); };
        Object.assign(context, { beginPath: say('begin'), moveTo: say('M'), bezierCurveTo: say('C'), quadraticCurveTo: say('Q') });
        const { one } = cable();
        const lent = (curve: CableLook['curve']) => ({ ...one, handle: () => ({ ...one.handle(), lend: (_: CableLook, far: number) => [strokeOf('glow', curve, 0.5), strokeOf('wire', curve, 0.5, far)] }) });
        drawAmongLive(lent({ start: { x: 0, y: 0 }, a: { x: 40, y: 20 }, b: { x: 60, y: 20 }, end: { x: 100, y: 0 } }), look(''), true);
        await Promise.resolve();
        expect(laid).toEqual(['begin ', 'M 0 0', 'C 40 20 60 20 100 0']);
        expect(strokes.length).toBe(2);
        laid.length = 0;
        // Through points: `smoothPath` of the same ones is M 0 0 Q 10 10 15 5 Q 20 0 30 0.
        drawAmongLive(lent(Float64Array.of(0, 0, 10, 10, 20, 0, 30, 0)), look(''), true);
        await Promise.resolve();
        expect(laid.slice(-4)).toEqual(['begin ', 'M 0 0', 'Q 10 10 15 5', 'Q 20 0 30 0']);
    });

    it('are as wide and as bright as the style sheet has the others', () => {
        const css = readFileSync('packages/oj-ui/src/components/Cable/Cable.css', 'utf8');
        const rule = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split('}')[0]!;
        const { wire, bundled, strand, glow } = CABLE_LINES;
        const measure = ([still, more]: readonly [number, number]) => `calc((${still}px + var(--oj-cable-signal, 0) * ${more}px) * var(--oj-cable-far, 1))`;
        expect(rule('.oj-cable')).toContain(measure(wire.width));
        expect(rule('.oj-cable')).toContain(`calc(${wire.opacity[0]} + var(--oj-cable-signal, 0) * ${wire.opacity[1]})`);
        expect(rule('.oj-cable.is-bundled')).toContain(measure(bundled.width));
        expect(rule('.oj-bundle__strand')).toContain(`stroke-width: ${strand.width[0]}px`);
        expect(rule('.oj-cable__glow')).toContain(`calc(${glow.width[0]}px + var(--oj-cable-signal, 0) * ${glow.width[1]}px)`);
        expect(rule('.oj-cable__glow')).toContain(`calc(var(--oj-cable-signal, 0) * ${glow.opacity[1]})`);
    });
});
