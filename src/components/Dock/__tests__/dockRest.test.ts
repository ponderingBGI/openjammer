import { describe, expect, it } from 'vitest';
import { DOCK_SIZE } from '../../../store/uiViewStore';
import { settleDock } from '../dockRest';

const WINDOW = 1000;
const TALLEST = 954;
const USUAL = WINDOW * DOCK_SIZE;

describe('settleDock', () => {
    it('let go low it shuts, near the usual height it takes it, near the top it is full', () => {
        expect(settleDock(100, 0, WINDOW, TALLEST)).toBe(0);
        expect(settleDock(USUAL + 30, 0, WINDOW, TALLEST)).toBe(USUAL);
        expect(settleDock(900, 0, WINDOW, TALLEST)).toBe(TALLEST);
        expect(settleDock(600, 0, WINDOW, TALLEST)).toBe(600);
    });

    it('a throw carries it on: down shuts it, up opens it', () => {
        expect(settleDock(USUAL, -2000, WINDOW, TALLEST)).toBe(0);
        expect(settleDock(60, 1800, WINDOW, TALLEST)).toBe(USUAL);
    });
});
