import { describe, expect, it } from 'vitest';
import { cableSides, namesWithRoom, type FarCard } from '../farNames';

const card = (id: string, x: number, y: number, more: Partial<FarCard> = {}): FarCard => ({ id, name: 'Strings', x, y, width: 260, height: 260, weight: 0, ...more });
const places = (cards: FarCard[], zoom: number) => Object.fromEntries(namesWithRoom(cards, zoom));
const named = (cards: FarCard[], zoom: number) => Object.keys(places(cards, zoom)).sort();

describe('the names on a canvas seen from far away', () => {
    it('are all there where there is room, and fewer the further away it is', () => {
        const row = [card('a', 0, 0), card('b', 640, 0), card('c', 1280, 0), card('d', 1920, 0)];
        expect(named(row, 0.1)).toEqual(['a', 'b', 'c', 'd']);
        expect(named(row, 0.04)).toEqual(['a', 'b', 'd']);
    });

    it('leaves a card with a lane its name before one without', () => {
        // Shut in from above and below, one name fits between the two.
        const walls = [card('over', 0, -300, { width: 900, name: '' }), card('under', 0, 300, { width: 900, name: '' })];
        const between = [card('effect', 0, 0, { cables: new Set(['left']) }), card('bass', 640, 0, { weight: 1, cables: new Set(['right']) })];
        expect(places([...walls, ...between], 0.18)).toMatchObject({ bass: 'left' });
        expect(places([...walls, ...between], 0.18)).not.toHaveProperty('effect');
    });

    it('lies on no other card, but on its own it may', () => {
        expect(places([card('one', 0, 0), card('two', 0, 300), card('three', 0, 600)], 0.1)).toEqual({ one: 'above', two: 'right', three: 'below' });
    });

    it('does not lie under a cable: they go out on the right and come in on the left', () => {
        const chain = [card('bass', 0, 300), card('echo', 0, 0), card('out', 0, 600)];
        const cables = cableSides([{ sourceNodeId: 'bass', targetNodeId: 'echo' }, { sourceNodeId: 'bass', targetNodeId: 'out' }]);
        expect(cables.get('echo')).toEqual(new Set(['left']));
        const at = places(chain.map((one) => ({ ...one, cables: cables.get(one.id) })), 0.1);
        expect(at.bass).toBe('left');
    });

    it('says a long name in the room of a short one, as it ends in dots', () => {
        const long = card('long', 0, 0, { name: 'The whole choir of the cathedral of Cologne' });
        expect(named([long, card('next', 1500, 0)], 0.1)).toEqual(['long', 'next']);
    });
});
