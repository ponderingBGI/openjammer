import { describe, expect, it } from 'vitest';
import { namesWithRoom, type FarCard } from '../farNames';

const card = (id: string, x: number, y: number, more: Partial<FarCard> = {}): FarCard => ({ id, name: 'Strings', x, y, width: 260, height: 260, weight: 0, ...more });
const named = (cards: FarCard[], zoom: number) => [...namesWithRoom(cards, zoom)].sort();

describe('the names on a canvas seen from far away', () => {
    it('are all there where there is room, and fewer the further away it is', () => {
        const row = [card('a', 0, 0), card('b', 640, 0), card('c', 1280, 0), card('d', 1920, 0)];
        expect(named(row, 0.1)).toEqual(['a', 'b', 'c', 'd']);
        expect(named(row, 0.04)).toEqual(['a', 'd']);
    });

    it('leaves a card with a lane its name before one without', () => {
        expect(named([card('effect', 0, 0), card('bass', 640, 0, { weight: 1 })], 0.04)).toEqual(['bass']);
    });

    it('lies on no other card, but on its own it may', () => {
        expect(named([card('above', 0, 0), card('below', 0, 300)], 0.1)).toEqual(['above']);
    });

    it('says a long name in the room of a short one, as it ends in dots', () => {
        const long = card('long', 0, 0, { name: 'The whole choir of the cathedral of Cologne' });
        expect(named([long, card('next', 1500, 0)], 0.1)).toEqual(['long', 'next']);
    });
});
