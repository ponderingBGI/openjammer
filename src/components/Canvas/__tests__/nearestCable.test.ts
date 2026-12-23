import { describe, expect, test } from 'vitest';
import { distanceToLine } from '../nearestCable';

describe('how far a pointer is from a cable', () => {
    const line = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    test('beside it, between two of its points', () => expect(distanceToLine(line, { x: 5, y: 3 })).toBe(3));
    test('past its end', () => expect(distanceToLine(line, { x: 13, y: 14 })).toBe(5));
    test('on it', () => expect(distanceToLine(line, { x: 10, y: 6 })).toBe(0));
    test('two points in one place are no line, and still a place', () => expect(distanceToLine([{ x: 1, y: 1 }, { x: 1, y: 1 }], { x: 4, y: 5 })).toBe(5));
});
