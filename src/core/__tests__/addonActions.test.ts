import { describe, expect, it } from 'vitest';
import { addonActions } from '../addonActions';
import type { Addon } from '../protocol';

const addon = (id: string, more: Partial<Addon> = {}): Addon => ({ id, title: id, says: '', on: false, start: false, stays: false, desktop: false, kinds: [], plugins: [], surface: null, opens: [], needs: [], ...more });
const titles = (addons: Addon[], inPage = false, always = false) => addonActions({ addons, always }, inPage).map((action) => action.title);

describe('add-ons in the palette', () => {
    it('takes out whatever is in, but not the core', () => {
        expect(titles([addon('core', { on: true, stays: true }), addon('timeline', { on: true, surface: 'timeline' }), addon('looper', { on: true, kinds: ['audio.looper'] })])).toEqual(['Take out timeline', 'Take out looper']);
    });

    it('adds what brings no node of its own; a node brings its add-on by being picked', () => {
        const out = [addon('timeline', { surface: 'timeline', kinds: ['timeline.track'] }), addon('clap', { plugins: ['clap'], desktop: true }), addon('looper', { kinds: ['audio.looper'] })];
        expect(titles(out)).toEqual(['Add timeline', 'Add clap']);
        expect(titles(out, true)).toEqual(['Add timeline']);
    });

    it('offers to ask again once files bring what they need by themselves', () => {
        expect(titles([], false, true)).toEqual(['Ask before adding']);
    });
});
