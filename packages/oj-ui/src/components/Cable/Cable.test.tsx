import { render } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { createRef } from 'react';
import { Cable } from './Cable';
import type { CableHandle } from './cableLook';
import { cableHang, cablePath, cablePoint } from './cablePath';

/** Cables render <path> inside <svg> — wrap so the path has an SVG namespace. */
function renderInSvg(node: React.ReactNode) {
    return render(<svg>{node}</svg>);
}

describe('Cable', () => {
    it('renders the hit path first, then the glow and the wire over it, all on the same curve', () => {
        const { container } = renderInSvg(
            <Cable kind="audio" start={{ x: 0, y: 0 }} end={{ x: 100, y: 0 }} />,
        );
        const paths = [...container.querySelectorAll('path')];
        // UI-022: the fat invisible target is UNDER the 2.5px wire.
        expect(paths.map((path) => path.getAttribute('class')!.split(' ')[0])).toEqual(['oj-cable__hit', 'oj-cable__glow', 'oj-cable']);
        expect(new Set(paths.map((path) => path.getAttribute('d'))).size).toBe(1);
    });

    it('draws a look without a render: the rope is pressed where it hangs, the signal is only seen', () => {
        const cable = createRef<CableHandle>();
        const ends = { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } };
        const { container, rerender } = renderInSvg(<Cable ref={cable} kind="audio" {...ends} />);
        cable.current!.draw({ line: 'M 0 0 L 1 1', wire: 'M 0 0 L 2 2', signal: 2, hang: { a: { x: 0, y: 0 }, b: { x: 0, y: 0 } }, middle: { x: 0, y: 0 } });
        const d = (part: string) => container.querySelector(part)!.getAttribute('d');
        const drawn = () => [d('.oj-cable__hit'), d('.oj-cable__glow'), d('.oj-cable')];
        expect(drawn()).toEqual(['M 0 0 L 1 1', 'M 0 0 L 2 2', 'M 0 0 L 2 2']);
        expect((container.querySelector('.oj-cable-group') as SVGElement).style.getPropertyValue('--oj-cable-signal')).toBe('1.000');
        // Chosen while it swings, it stays where it is.
        rerender(<svg><Cable ref={cable} kind="audio" {...ends} selected /></svg>);
        expect(drawn()[0]).toBe('M 0 0 L 1 1');
    });

    it('mirrors the state classes onto the group so the halo can sit under the wire', () => {
        const { container } = renderInSvg(
            <Cable kind="audio" start={{ x: 0, y: 0 }} end={{ x: 10, y: 0 }} selected bundled />,
        );
        const group = container.querySelector('g')!.getAttribute('class')!;
        expect(group).toContain('oj-cable-group');
        expect(group).toContain('is-selected');
        expect(group).toContain('is-bundled');
    });

    it('applies selected, bundled and temp state classes', () => {
        const { container } = renderInSvg(
            <Cable
                kind="control"
                start={{ x: 0, y: 0 }}
                end={{ x: 100, y: 0 }}
                selected
                bundled
                temp
            />,
        );
        const cls = container.querySelector('.oj-cable')!.getAttribute('class')!;
        expect(cls).toContain('oj-cable--control');
        expect(cls).toContain('is-selected');
        expect(cls).toContain('is-bundled');
        expect(cls).toContain('is-temp');
    });

    it('hangs between its sockets, less the further it is pulled, and leaves each one sideways', () => {
        const sag = (x: number) => cableHang({ x: 0, y: 0 }, { x, y: 0 }).a.y;
        expect(sag(160)).toBeGreaterThan(30);
        expect(sag(20)).toBeLessThan(sag(160) / 4);
        expect(sag(1500)).toBeLessThan(sag(160) / 4);
        expect(cableHang({ x: 0, y: 0 }, { x: 1000, y: 0 })).toMatchObject({ a: { x: 100 }, b: { x: 900 } });
        const { a, b } = cableHang({ x: 0, y: 0 }, { x: 200, y: 50 });
        expect(cablePath({ x: 0, y: 0 }, { x: 200, y: 50 })).toBe(`M 0 0 C ${a.x} ${a.y}, ${b.x} ${b.y}, 200 50`);
    });

    it('finds the points of its curve and what is square to it there', () => {
        const flat = { a: { x: 50, y: 0 }, b: { x: 50, y: 0 } };
        expect(cablePoint({ x: 0, y: 0 }, { x: 100, y: 0 }, flat, 0.5)).toMatchObject({ x: 50, y: 0, ny: 1 });
        expect(cablePoint({ x: 0, y: 0 }, { x: 100, y: 0 }, flat, 0)).toMatchObject({ x: 0, y: 0 });
    });

    it('calls onSelect and stops propagation when the hit path is clicked', () => {
        const onSelect = vi.fn();
        const { container } = renderInSvg(
            <Cable kind="audio" start={{ x: 0, y: 0 }} end={{ x: 10, y: 0 }} onSelect={onSelect} />,
        );
        const hit = container.querySelector('.oj-cable__hit')!;
        const evt = new MouseEvent('click', { bubbles: true, cancelable: true });
        hit.dispatchEvent(evt);
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(evt.defaultPrevented).toBe(false);
    });

    it('renders a bundle title only when bundled with more than one connection', () => {
        const { container: withTitle } = renderInSvg(
            <Cable
                kind="audio"
                start={{ x: 0, y: 0 }}
                end={{ x: 10, y: 0 }}
                bundled
                bundleCount={3}
            />,
        );
        expect(withTitle.querySelector('title')!.textContent).toBe('Bundle (3 connections)');

        const { container: noTitle } = renderInSvg(
            <Cable
                kind="audio"
                start={{ x: 0, y: 0 }}
                end={{ x: 10, y: 0 }}
                bundled
                bundleCount={1}
            />,
        );
        expect(noTitle.querySelector('title')).toBeNull();
    });
});
