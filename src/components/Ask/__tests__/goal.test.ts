/** Where a thing from the shelf goes when it is let go, and what lights up for it. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useCoreRuntime } from '../../../core/coreRuntime';
import type { Kind } from '../../../core/protocol';
import type { Action } from '../../../store/commandRegistry';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useGraphStore } from '../../../store/graphStore';
import { choose, goalAt, useTrackAwaited } from '../goal';

const port = (name: string) => ({ name, flow: 'stream', type: 'audio' });
const kinds = new Map([['audio.reverb', { id: 'audio.reverb', in: [port('audio')], out: [port('audio')] }], ['ctl.lfo', { id: 'ctl.lfo', in: [], out: [] }]]) as unknown as Map<string, Kind>;
const action = (kind: string, plays = false) => ({ id: kind, title: kind, group: '', kind, plays, targets: ['global'], run: () => {} }) as Action;
const [reverb, wave, piano] = [action('audio.reverb'), action('ctl.lfo'), action('instrument.piano', true)];
const AT = { x: 5, y: 5 };
const chosen = () => useEditingContextStore.getState().viewports.arrangement.selection;

const before = useCoreRuntime.getState().binding;
let under: string;
beforeEach(() => {
    useCoreRuntime.setState({ binding: { session: { kinds } } as never });
    document.body.innerHTML = `<div class="node-canvas"></div>
        <div class="arrangement-surface"><div class="arrangement-track" data-track-id="t1"><i></i><div class="arrangement-clip" data-clip-id="c1"></div></div><p></p></div><nav></nav>`;
    document.elementFromPoint = () => document.querySelector(under);
});
afterEach(() => {
    choose(undefined, { on: 'lane', trackId: '' });
    useCoreRuntime.setState({ binding: before });
    document.body.innerHTML = '';
});
const goal = (where: string, what: Action) => {
    under = where;
    return goalAt(AT, what);
};

describe('where a thing from the shelf goes', () => {
    it('is the canvas, and nothing beside it', () => {
        expect(goal('.node-canvas', wave)).toEqual({ on: 'canvas' });
        expect(goal('nav', piano)).toBeUndefined();
    });

    it('is a track of its own for what plays, wherever on the timeline', () => {
        for (const place of ['i', '.arrangement-clip', 'p']) expect(goal(place, piano)).toEqual({ on: 'track' });
        expect(goal('p', action('audio.in'))).toEqual({ on: 'track' });
    });

    it('is the lane or the clip under it for an effect, and never the bare ground', () => {
        expect(goal('i', reverb)).toEqual({ on: 'lane', trackId: 't1' });
        expect(goal('.arrangement-clip', reverb)).toEqual({ on: 'clip', clipId: 'c1' });
        expect(goal('p', reverb)).toBeUndefined();
        expect(goal('i', wave)).toBeUndefined();
    });
});

describe('what it goes on', () => {
    it('is chosen while the hand is over it, and let go of when that moves on', () => {
        choose({ on: 'lane', trackId: 't1' }, undefined);
        expect(chosen().trackIds).toEqual(['t1']);
        choose({ on: 'clip', clipId: 'c1' }, { on: 'lane', trackId: 't1' });
        expect([chosen().trackIds, chosen().clipIds]).toEqual([[], ['c1']]);
        choose({ on: 'wire', wire: 'w' }, { on: 'clip', clipId: 'c1' });
        expect(chosen().clipIds).toEqual([]);
        expect([...useGraphStore.getState().selectedConnectionIds]).toEqual(['w']);
        choose({ on: 'track' }, { on: 'wire', wire: 'w' });
        expect(useGraphStore.getState().selectedConnectionIds.size).toBe(0);
        expect(useTrackAwaited.getState().awaited).toBe(true);
        choose(undefined, { on: 'track' });
        expect(useTrackAwaited.getState().awaited).toBe(false);
    });
});
