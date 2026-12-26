/** The name of the pad that presses a button, as the button's hint says it. */

import { expect, it } from 'vitest';
import { pressedBy, useDevices } from '../deviceStore';
import { MINILAB_3 } from '../minilab3';

it('calls a pad by its number, and its second job by what is printed there', () => {
    const state = { ...useDevices.getState(), library: [MINILAB_3], here: ['Minilab3 MIDI'] };
    const card = { name: 'Minilab3 MIDI', does: 'talk=109 record=n36' };
    expect(pressedBy(state, [card])).toEqual({ talk: 'Tap', record: 'Pad 1' });
    expect(pressedBy({ ...state, here: [] }, [card])).toEqual({});
});
