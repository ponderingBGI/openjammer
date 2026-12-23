import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CableBundle, type CableBundleWire } from './CableBundle';
import { createRef } from 'react';
import type { CableHandle } from './cableLook';
import { bundleGeometry, cableHang, type CableHang } from './cablePath';

/** Three rows from a keyboard's sockets (x 100) to a group's (x 400). */
const ROWS: CableBundleWire[] = [
    { id: 'g.row1', start: { x: 100, y: 100 }, end: { x: 400, y: 200 } },
    { id: 'g.row2', start: { x: 100, y: 124 }, end: { x: 400, y: 224 } },
    { id: 'g.row3', start: { x: 100, y: 148 }, end: { x: 400, y: 248 } },
];

function renderInSvg(node: React.ReactNode) {
    return render(<svg>{node}</svg>);
}

describe('CableBundle', () => {
    it('draws one rope with its count on it, and a strand to every socket at each end', () => {
        const { container } = renderInSvg(<CableBundle wires={ROWS} kind="control" ropeKey="keys>g>control" />);
        const group = container.querySelector('[data-cable-rope="keys>g>control"]')!;
        expect(group.getAttribute('data-cable-count')).toBe('3');
        expect(container.querySelectorAll('.oj-bundle__body')).toHaveLength(1);
        expect(container.querySelector('.oj-bundle__body')!.getAttribute('class')).toContain('oj-cable--control');
        expect(container.querySelectorAll('.oj-bundle__strand')).toHaveLength(6);
        expect(container.querySelector('.oj-bundle__count text')!.textContent).toBe('3');
        // No native tooltip: words on hover go through the app's hints.
        expect(container.querySelector('title')).toBeNull();
    });

    it('lets each strand meet its own socket, and the rope run between the middles', () => {
        const { ropeStart, ropeEnd, one } = bundleGeometry(ROWS);
        expect(one).toBe(false);
        expect(ropeStart.y).toBe(124);
        expect(ropeEnd.y).toBe(224);
        expect(ropeStart.x).toBeGreaterThan(100);
        expect(ropeEnd.x).toBeLessThan(400);
        const { container } = renderInSvg(<CableBundle wires={ROWS} kind="control" />);
        const strands = [...container.querySelectorAll('.oj-bundle__strand')].map((p) => p.getAttribute('d')!);
        expect(strands[0]).toMatch(/^M 100 100 /);
        expect(strands[5]).toMatch(/^M 400 248 /);
    });

    it('draws a look on the rope, its strands run into it where it swings, and its count goes with it', () => {
        const rope = createRef<CableHandle>();
        const { container } = renderInSvg(<CableBundle ref={rope} wires={ROWS} kind="control" />);
        const { ropeStart, ropeEnd } = bundleGeometry(ROWS);
        const strands = () => [...container.querySelectorAll('.oj-bundle__strand')].map((p) => p.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number));
        /** A strand's last control point, where it joins, and the rope's control point there lie on one line, in that order. */
        const straight = (hang: CableHang) => strands().forEach((d, i) => {
            const [bx, by, jx, jy] = d.slice(4) as [number, number, number, number];
            const [join, toward] = i < ROWS.length ? [ropeStart, hang.a] : [ropeEnd, hang.b];
            expect([jx, jy]).toEqual([join.x, join.y]);
            expect(Math.atan2(jy - by, jx - bx)).toBeCloseTo(Math.atan2(toward.y - jy, toward.x - jx));
        });
        straight(cableHang(ropeStart, ropeEnd));
        const hang = { a: { x: 200, y: 60 }, b: { x: 310, y: 300 } };
        rope.current!.draw({ line: 'M 0 0 L 1 1', wire: 'M 0 0 L 2 2', signal: 0.5, hang, middle: { x: 7, y: 9 } });
        straight(hang);
        expect(container.querySelector('.oj-bundle__hit')!.getAttribute('d')).toBe('M 0 0 L 1 1');
        expect(container.querySelector('.oj-bundle__body')!.getAttribute('d')).toBe('M 0 0 L 2 2');
        expect(container.querySelector('.oj-bundle__count')!.getAttribute('transform')).toBe('translate(7 9)');
        // What it carries is the rope's: a single wire of the fan never says it carries it.
        expect(container.querySelector('.oj-bundle__fan')!.closest('[style]')).toBeNull();
    });

    it('never runs the rope backwards between two nodes close together', () => {
        const near = ROWS.map((w) => ({ ...w, end: { x: 160, y: w.end.y } }));
        const { ropeStart, ropeEnd } = bundleGeometry(near);
        expect(ropeStart.x).toBeCloseTo(120);
        expect(ropeEnd.x).toBeCloseTo(140);
    });

    it('is one plain cable while all its wires share their two sockets', () => {
        const same = ROWS.map((wire) => ({ ...wire, start: ROWS[0]!.start, end: ROWS[0]!.end }));
        const { container } = renderInSvg(<CableBundle wires={same} kind="control" />);
        expect(container.querySelectorAll('.oj-bundle__strand')).toHaveLength(0);
        const body = container.querySelector('.oj-bundle__body')!;
        expect(body.getAttribute('d')).toMatch(/^M 100 100 .*400 200$/);
        expect(body.getAttribute('class')).not.toContain('is-bundled');
    });

    it('keeps the single wires folded until it is pointed at or chosen', () => {
        const { container, rerender } = renderInSvg(<CableBundle wires={ROWS} kind="audio" />);
        const group = () => container.querySelector('.oj-bundle')!.getAttribute('class')!;
        expect(group()).not.toContain('is-open');
        expect(container.querySelectorAll('[data-cable-wire]')).toHaveLength(3);
        rerender(<svg><CableBundle wires={ROWS} kind="audio" selectedIds={['g.row2']} /></svg>);
        expect(group()).toContain('is-open');
        expect(group()).not.toContain('is-selected');
        expect(container.querySelector('[data-cable-wire="g.row2"]')!.getAttribute('class')).toContain('is-selected');
        rerender(<svg><CableBundle wires={ROWS} kind="audio" selectedIds={ROWS.map((w) => w.id)} /></svg>);
        expect(group()).toContain('is-selected');
        expect(container.querySelector('.oj-bundle__body')!.getAttribute('class')).toContain('is-selected');
    });

    it('chooses every wire from the rope, one from its fanned-out wire, and reports a press on the rope', () => {
        const all = vi.fn();
        const one = vi.fn();
        const down = vi.fn();
        const { container } = renderInSvg(<CableBundle wires={ROWS} kind="control" open onSelectAll={all} onSelectWire={one} onRopeMouseDown={down} />);
        const rope = container.querySelector('.oj-bundle__hit')!;
        fireEvent.mouseDown(rope);
        fireEvent.click(rope);
        expect(down).toHaveBeenCalledTimes(1);
        expect(all).toHaveBeenCalledTimes(1);
        fireEvent.click(container.querySelector('[data-cable-wire="g.row3"] .oj-cable__hit')!);
        expect(one).toHaveBeenCalledWith('g.row3');
        expect(all).toHaveBeenCalledTimes(1);
        // The count takes the whole cable, whatever wire runs under it.
        const count = container.querySelector('.oj-bundle__count')!;
        fireEvent.mouseDown(count);
        fireEvent.click(count);
        expect(down).toHaveBeenCalledTimes(2);
        expect(all).toHaveBeenCalledTimes(2);
    });

    it('draws a rope in hand with nothing to click', () => {
        const ends = ROWS.map((w) => ({ ...w, end: { x: 300, y: 300 } }));
        const { container } = renderInSvg(<CableBundle wires={ends} kind="control" temp />);
        expect(container.querySelector('.oj-bundle')!.getAttribute('class')).toContain('is-temp');
        expect(container.querySelector('.oj-bundle__body')!.getAttribute('class')).toContain('is-temp');
        // Its count rides by the pointer, where the eye is.
        const { ropeEnd } = bundleGeometry(ends);
        expect(container.querySelector('.oj-bundle__count')!.getAttribute('transform')).toBe(`translate(${ropeEnd.x} ${ropeEnd.y})`);
    });

    it('draws a cable being moved faint where it was', () => {
        const { container } = renderInSvg(<CableBundle wires={ROWS} kind="control" lifted />);
        expect(container.querySelector('.oj-bundle')!.getAttribute('class')).toContain('is-lifted');
    });

    it('a count of two digits gets a wider pill', () => {
        const many = Array.from({ length: 12 }, (_, i) => ({ id: `w${i}`, start: { x: 0, y: i * 10 }, end: { x: 300, y: i * 10 } }));
        const { container } = renderInSvg(<CableBundle wires={many} kind="control" />);
        expect(container.querySelector('.oj-bundle__count text')!.textContent).toBe('12');
        expect(Number(container.querySelector('.oj-bundle__count rect')!.getAttribute('width'))).toBe(24);
    });
});
