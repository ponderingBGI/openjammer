/** Hands on a picture that is played. jsdom gives it no size, so a place on the screen is one in the drawing. */

import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeOn, useHands } from '../useHands';

/** Ten strings, one at each ten; nothing at all below 50. */
type String = { string: number; velocity?: number };
function Strings({ said, passes, velocity }: { said: string[]; passes?: number; velocity?: number }) {
    const { near, on } = useHands<String>({
        width: 100, height: 100, passes,
        same: (a, b) => a.string === b.string,
        under: ([x, y]) => (y < 50 && x % 10 < 3 ? { string: Math.floor(x / 10), velocity } : null),
        land: ({ string }, _, hard) => said.push(`+${string}${velocity === undefined ? '' : `:${hard}`}`),
        lift: ({ string }) => said.push(`-${string}`),
    });
    return <svg data-testid="strings" data-near={near?.string} {...on} />;
}
afterEach(cleanup);

function strings(props: { passes?: number; velocity?: number } = {}) {
    const said: string[] = [];
    const card = vi.fn();
    const view = render(<div onPointerDown={card} onMouseDown={card} onDoubleClick={card}><Strings said={said} {...props} /></div>);
    return { said, card, on: view.getByTestId('strings'), unmount: view.unmount };
}
function finger(id: number, kind: 'pointerDown' | 'pointerMove' | 'pointerUp', on: Element, clientX: number, clientY = 10) {
    // jsdom knows of one pointer alone, and refuses to hold on to any other.
    on.setPointerCapture = () => {};
    fireEvent[kind](on, { clientX, clientY, button: 0, pointerId: id });
}
const at = (clientX: number, clientY = 10, more = {}) => ({ clientX, clientY, pointerId: 1, button: 0, ...more });

describe('a hand', () => {
    it('plays what it comes down on, and the card is not told', () => {
        const { said, card, on } = strings();
        fireEvent.pointerDown(on, at(21));
        fireEvent.mouseDown(on, at(21));
        fireEvent.pointerUp(on, at(21));
        fireEvent.doubleClick(on, at(21));
        expect(said).toEqual(['+2', '-2']);
        expect(card).not.toHaveBeenCalled();
    });

    it('that comes down beside it all takes the card, and with another button plays nothing', () => {
        const { said, card, on } = strings();
        fireEvent.pointerDown(on, at(27));
        fireEvent.mouseDown(on, at(27));
        expect(card).toHaveBeenCalledTimes(2);
        fireEvent.pointerDown(on, at(21, 10, { button: 2 }));
        fireEvent.pointerMove(on, at(51));
        expect(said).toEqual([]);
    });

    it('that is quick plays every string it passes, and only where it is seen if none are asked for', () => {
        const quick = strings({ passes: 2 });
        fireEvent.pointerDown(quick.on, at(1));
        fireEvent.pointerMove(quick.on, at(41));
        fireEvent.pointerUp(quick.on, at(41));
        expect(quick.said).toEqual(['+0', '-0', '+1', '-1', '+2', '-2', '+3', '-3', '+4', '-4']);
        cleanup();
        const slow = strings();
        fireEvent.pointerDown(slow.on, at(1));
        fireEvent.pointerMove(slow.on, at(41));
        expect(slow.said).toEqual(['+0', '-0', '+4']);
    });

    it('goes on after a place with nothing, and each finger is its own', () => {
        const { said, on } = strings();
        finger(1, 'pointerDown', on, 1);
        finger(2, 'pointerDown', on, 91);
        finger(1, 'pointerMove', on, 1, 80);
        finger(1, 'pointerMove', on, 11);
        finger(2, 'pointerUp', on, 91);
        expect(said).toEqual(['+0', '+9', '-0', '+1', '-9']);
    });

    it('lets go of what it holds when the picture goes', () => {
        const { said, on, unmount } = strings();
        fireEvent.pointerDown(on, at(31));
        unmount();
        expect(said).toEqual(['+3', '-3']);
    });

    it('is as hard as the place says', () => {
        const { said, on } = strings({ velocity: 0.6 });
        fireEvent.pointerDown(on, at(1));
        fireEvent.pointerUp(on, at(1));
        expect(said).toEqual(['+0:0.6', '-0']);
    });

    it('is seen near before it plays, until it leaves', () => {
        const { on } = strings();
        fireEvent.pointerMove(on, at(61));
        expect(on.dataset['near']).toBe('6');
        fireEvent.pointerLeave(on, at(61));
        expect(on.dataset['near']).toBeUndefined();
    });
});

it('a place is in the units of the drawing, however large it is on the screen', () => {
    const currentTarget = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 464, height: 208 }) } as unknown as Element;
    expect(placeOn({ clientX: 242, clientY: 72, currentTarget }, 232, 104)).toEqual([116, 26]);
});
