/** Cards that turn into tiles and back (`turnCards.ts`), with frames given by hand. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GraphNode } from '../../../engine/types';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { holdTile } from '../stepAside';
import { showTiles, turnCards } from '../turnCards';

const layer = document.createElement('div');
let turning: ReturnType<typeof turnCards>;
let letGo: Array<() => void> = [];
const frames = (count: number) => vi.advanceTimersByTime(count * 16);
/** `count` cards in a row, 100 apart, each with a tile. */
function cards(count: number): void {
    const ids = Array.from({ length: count }, (_, i) => `n${i}`);
    useGraphStore.setState({ nodes: new Map(ids.map((id, i) => [id, { id, position: { x: i * 100, y: 0 } } as unknown as GraphNode])) });
    layer.replaceChildren(...ids.map((id) => Object.assign(document.createElement('div'), { id })));
    for (const root of layer.children) root.setAttribute('data-canvas-node-root', root.id);
    letGo = ids.map((id) => holdTile(id, Object.assign(document.createElement('span'), { id: `tile-${id}` })));
}
const looks = () => [...layer.children].map((root) => (root as HTMLElement).dataset.afar ?? '');
const { zoomTo } = useCanvasStore.getState();

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    document.body.append(layer);
    useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, flight: null, tiled: false });
    turning = turnCards(layer);
});
afterEach(() => {
    turning.stop();
    for (const go of letGo) go();
    layer.remove();
    vi.useRealTimers();
});

it('turns them a few with each frame, those nearest to the hand first', () => {
    cards(20);
    turning.meet();
    expect(new Set(looks())).toEqual(new Set(['']));
    // The hand is over the last of them.
    zoomTo(0.1, { x: 1900, y: 0 });
    expect(useCanvasStore.getState().tiled).toBe(true);
    expect(looks()).not.toContain('tile');
    frames(1);
    expect(looks().slice(14)).toEqual(Array(6).fill('tile'));
    expect(looks().slice(0, 14)).not.toContain('tile');
    frames(3);
    expect(new Set(looks())).toEqual(new Set(['tile']));
});

it('is done with the tiles only when the last card has turned back', () => {
    cards(20);
    useCanvasStore.setState({ zoom: 0.1 });
    turning.meet();
    // New on the canvas, they come as what they are from there, all at once.
    expect(new Set(looks())).toEqual(new Set(['tile']));
    expect(useCanvasStore.getState().tiled).toBe(true);
    zoomTo(0.6, { x: 0, y: 0 });
    frames(3);
    expect(looks().filter((look) => look === 'tile')).toHaveLength(2);
    expect(useCanvasStore.getState().tiled).toBe(true);
    frames(1);
    expect(new Set(looks())).toEqual(new Set(['1']));
    expect(useCanvasStore.getState().tiled).toBe(false);
});

it('turns back what had turned when the hand changes its mind', () => {
    cards(20);
    turning.meet();
    zoomTo(0.1, { x: 0, y: 0 });
    frames(1);
    zoomTo(1, { x: 0, y: 0 });
    frames(2);
    expect(new Set(looks())).toEqual(new Set(['']));
    expect(useCanvasStore.getState().tiled).toBe(false);
});

it('draws those a flight comes to from its beginning, under tiles that go half way, and the others after it', () => {
    cards(20);
    const tile = document.createElement('span');
    letGo.push(holdTile('n3', tile));
    useCanvasStore.setState({ zoom: 0.1 });
    turning.meet();
    showTiles();
    expect(tile.hasAttribute('data-open')).toBe(false);
    useCanvasStore.setState({ flight: { near: 1, far: 0.1, ids: new Set(['n3']) }, zoom: 0.1 });
    expect(looks()[3]).toBe('');
    expect(tile.hasAttribute('data-open')).toBe(false);
    useCanvasStore.setState({ zoom: 0.5 });
    expect(tile.hasAttribute('data-open')).toBe(true);
    frames(5);
    expect(looks().filter((look) => look === 'tile')).toHaveLength(19);
    useCanvasStore.setState({ zoom: 1, flight: null });
    expect(looks().filter((look) => look === 'tile')).toHaveLength(19);
    frames(5);
    expect(new Set(looks())).toEqual(new Set(['']));
});
