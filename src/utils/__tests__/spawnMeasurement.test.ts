/** How big a card is, measured where it is drawn. */

import { beforeEach, describe, expect, it } from 'vitest';
import { measureRenderedCards, resetMeasuredCards, spawnCardSize } from '../spawnPlacement';

/** Paint a card of `type` at a given rendered size. */
function paintCard(id: string, width: number, height: number) {
    const card = document.createElement('div');
    card.className = 'oj-node';
    const port = document.createElement('span');
    port.setAttribute('data-node-id', id);
    card.append(port);
    document.body.append(card);
    card.getBoundingClientRect = () => ({ width, height, x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, toJSON: () => ({}) }) as DOMRect;
    return card;
}

describe('spawn measurement', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        resetMeasuredCards();
    });

    it('measures a rendered card instead of believing the registry', () => {
        paintCard('looper-1', 260, 267);
        measureRenderedCards(1, () => 'looper');

        // The registry's stale 120 loses to the 267 the surface reported.
        expect(spawnCardSize('looper', { width: 240, height: 120 })).toEqual({ width: 260, height: 267 });
    });

    it('divides the zoom back out, so a measurement is in canvas px', () => {
        paintCard('sampler-1', 400, 756);
        measureRenderedCards(2, () => 'sampler');
        expect(spawnCardSize('sampler', { width: 200, height: 140 })).toEqual({ width: 200, height: 378 });
    });

    it('remembers a type after its last card is gone', () => {
        paintCard('sampler-1', 300, 378);
        measureRenderedCards(1, () => 'sampler');
        document.body.innerHTML = '';
        measureRenderedCards(1, () => undefined);
        expect(spawnCardSize('sampler', { width: 200, height: 140 }).height).toBe(378);
    });

    it('believes the declaration of a type that was never drawn', () => {
        paintCard('sampler-1', 300, 378);
        measureRenderedCards(1, () => 'sampler');
        expect(spawnCardSize('multiplier', { width: 80, height: 40 })).toEqual({ width: 80, height: 40 });
    });
});
