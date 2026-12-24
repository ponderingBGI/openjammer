/** The desktop app's songs that were taken off the table: remembered by this computer, their folders left alone. */

import { beforeEach, describe, expect, it } from 'vitest';
import { putAway, takeBack, usePutAway } from '../putAway';

const names = () => usePutAway.getState().away.map(({ name }) => name);

beforeEach(() => usePutAway.setState({ away: [] }));

describe('a project put away', () => {
    it('is the first of them, once, until it is taken back', () => {
        putAway({ id: '/songs/a/a.oj', name: 'A' });
        putAway({ id: '/songs/b/b.oj', name: 'B' });
        putAway({ id: '/songs/a/a.oj', name: 'A' });
        expect(names()).toEqual(['A', 'B']);
        takeBack('/songs/a/a.oj');
        takeBack('/songs/c/c.oj');
        expect(names()).toEqual(['B']);
        expect(localStorage.getItem('openjammer:projects-put-away')).toBe('[{"id":"/songs/b/b.oj","name":"B"}]');
    });
});
