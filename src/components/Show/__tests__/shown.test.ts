/** What a hand shows for the thing under the pointer, and which way it pulls. */

import { afterEach, describe, expect, it } from 'vitest';
import { useCoreKeys } from '../../../core/coreKeys';
import { useCanvasStore } from '../../../store/canvasStore';
import { shownOn } from '../shown';

const AT = { x: 100, y: 60 };

/** This on the page; every thing in it stands where its `data-box` says. */
function stand(html: string): void {
    document.body.innerHTML = html;
    for (const one of document.querySelectorAll<HTMLElement>('[data-box]')) {
        const [x, y, width, height] = one.dataset.box!.split(' ').map(Number) as [number, number, number, number];
        one.getBoundingClientRect = () => new DOMRect(x, y, width, height);
    }
}
const shows = (selector: string) => shownOn(document.querySelector(selector), AT)?.shows ?? [];
const slider = (says: string, box = '80 40 40 40') => {
    stand(`<div id="it" role="slider" aria-valuemin="0" aria-valuemax="10" data-box="${box}" ${says}></div>`);
    return shows('#it')[0];
};

afterEach(() => {
    document.body.innerHTML = '';
    useCanvasStore.getState().resetView();
    useCoreKeys.setState({ modes: new Map() });
});

describe('what the hand shows', () => {
    it('pulls a dial to where there is more of it, along the way it moves', () => {
        expect(slider('class="oj-knob" aria-valuenow="2"')).toMatchObject({ says: 'shownTurn', at: { x: 100, y: 60 }, to: { x: 136, y: 60 }, turns: { by: 1 } });
        expect(slider('class="oj-knob" aria-valuenow="9"')).toMatchObject({ to: { x: 64, y: 60 }, turns: { by: -1 } });
        expect(slider('aria-orientation="vertical" aria-valuenow="2"')?.to).toEqual({ x: 100, y: 24 });
    });

    it('takes a handle along, and pulls the end of a clip to the left to fade it out', () => {
        const fade = slider('class="arrangement-clip-shape__fade is-out" aria-valuenow="0"', '95 55 10 10');
        expect(fade).toMatchObject({ to: { x: 64, y: 60 } });
        expect(fade?.carries).toBe(document.querySelector('#it'));
        expect(slider('class="arrangement-clip-shape__fade is-in" aria-valuenow="0"', '95 55 10 10')?.to).toEqual({ x: 136, y: 60 });
    });

    it('shows nothing on what a hand cannot turn, and on what is only pressed', () => {
        expect(slider('aria-disabled="true" aria-valuenow="2"')).toBeUndefined();
        stand('<div class="node-canvas"><button id="it">Undo</button></div>');
        expect(shows('#it')).toEqual([]);
        expect(shownOn(document.body, AT)).toBeNull();
    });

    it('pulls what a key does onto the nearest that does nothing, and leaves Escape alone', () => {
        stand(`<div class="keyboard-picture">
            <button id="it" class="keyboard-picture__key does" data-key="l" data-box="90 50 20 20"></button>
            <button class="keyboard-picture__key does" data-key="k" data-box="140 50 20 20"></button>
            <button class="keyboard-picture__key" data-key=";" data-box="190 50 20 20"></button>
            <button id="esc" class="keyboard-picture__key does" data-key="Escape" data-box="0 0 20 20"></button>
        </div>`);
        expect(shows('#it')).toMatchObject([{ says: 'shownKey', at: { x: 100, y: 60 }, to: { x: 200, y: 60 } }]);
        expect(shows('#esc')).toEqual([]);
    });

    it('shows a card going into the room it fills, then moved by its head', () => {
        stand('<div class="node-canvas" data-box="0 0 1000 800"><div data-canvas-node-root="a"><div class="oj-node" data-box="60 40 200 120"><div class="oj-node__header" data-box="60 40 200 30"></div><p id="it"></p></div></div></div>');
        const [inside, move] = shows('#it');
        expect(inside).toMatchObject({ says: 'shownInside', key: { cap: 'E' }, opens: { room: { width: 1000, height: 800 } } });
        expect(move).toMatchObject({ says: 'shownMove', at: { x: 100, y: 55 }, to: { x: 172, y: 73 } });
        expect(move!.carries).toBe(document.querySelector('.oj-node'));
    });

    it('shows a keyboard its number while it is off, and its keys either way', () => {
        stand('<div data-canvas-node-root="keys"><span id="it" data-core-key="60" data-box="90 40 20 60"></span></div>');
        useCoreKeys.setState({ modes: new Map([['keys', 2]]) });
        expect(shows('#it').map(({ says, key }) => [says, key?.cap])).toEqual([['shownSwitch', '2'], ['shownPlay', undefined]]);
        useCoreKeys.setState({ modes: new Map() });
        expect(shows('#it').map(({ says }) => says)).toEqual(['shownPlay']);
    });

    it('pulls the other way where there is no room, so the hand stays in sight', () => {
        stand('<div class="arrangement-scroll" data-box="0 0 150 400"><div class="arrangement-clip" id="it" data-box="20 40 120 50"></div></div>');
        const [move, inside] = shows('#it');
        expect(move).toMatchObject({ says: 'shownMove', at: { x: 100, y: 80 }, to: { x: 28, y: 80 } });
        expect(inside).toMatchObject({ says: 'shownInside', press: 'twice' });
    });

    it('pulls the line across a clip to where there is more room, not the clip', () => {
        stand('<div class="arrangement-clip" data-box="20 40 400 80"><span class="arrangement-clip__level" id="it" data-box="20 55 400 9"></span></div>');
        expect(shows('#it')).toMatchObject([{ says: 'shownLevel', at: AT, to: { x: 100, y: 78 } }]);
    });

    it('pulls a cable out of its input onto free paper, and it hangs from the hand by its output', () => {
        stand('<svg><g data-cable="out.audio" id="it"><path class="oj-cable__hit"></path><path class="oj-cable oj-cable--audio"></path></g></svg><div data-canvas-node-root="out"></div>');
        const line = document.querySelector('.oj-cable__hit')!;
        // On the screen it is twice as large as in the canvas.
        useCanvasStore.setState({ zoom: 2, pan: { x: 0, y: 0 } });
        Object.assign(line, { getTotalLength: () => 100, getPointAtLength: (along: number) => ({ x: along, y: 20 }) });
        document.elementFromPoint = (x) => document.querySelector(x > 100 ? '[data-canvas-node-root]' : 'svg');
        const [out] = shows('#it');
        expect(out).toMatchObject({ says: 'shownOut', at: AT, to: { x: 76, y: 132 }, loose: { cable: 'audio' } });
        const ends = [out!.loose!.plugged, out!.loose!.taken, out!.loose!.pulled].map((way) => [/^M 0 40 C /.test(way), way.split(', ').at(-1)]);
        expect(ends).toEqual([[true, '200 40'], [true, '100 60'], [true, '76 132']]);
    });

    it('pulls the metronome back, one bar', () => {
        stand('<button class="oj-transport__click" id="it" data-box="86 46 28 28"></button><button id="other"></button>');
        expect(shows('#it')).toEqual([{ says: 'shownCount', at: AT, to: { x: 76, y: 60 } }]);
        expect(shows('#other')).toEqual([]);
    });

    it('shows on empty paper that two presses bring something', () => {
        stand('<div class="node-canvas"><div id="it"></div></div>');
        expect(shows('#it')).toEqual([{ says: 'shownAdd', at: AT, press: 'twice', brings: AT }]);
    });
});
