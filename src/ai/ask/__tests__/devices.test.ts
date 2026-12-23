/** Drawing a device: what is read of an agent's drawing, and what is asked of the person's account and when. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDevices } from '../../../midi/deviceStore';
import { drawUnknownDevices } from '../../unknownDevices';
import { useAccount, type Account } from '../account';
import { readDrawing } from '../devices';

const ACCOUNT: Account = { service: 'openrouter', key: 'k', model: 'm' };
const DRAWN = { name: 'Box One', height: 40, controls: 'knob 74 1 1 9 13 Cutoff\n\nkeys keys36-96 1 20 98 18' };
const BOX = 'Box One MIDI 1';

const sent: Array<{ input: unknown[] }> = [];
/** A service that answers each turn with a call of `devices`, or with words for null. */
function service(...turns: Array<object | null>): void {
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(init.body as string) as (typeof sent)[number]);
        const draw = turns[sent.length - 1];
        const output = draw ? [{ type: 'function_call', call_id: 'c', name: 'devices', arguments: JSON.stringify({ draw }) }] : [{ type: 'message', content: [{ type: 'output_text', text: 'unknown' }] }];
        return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { output } })}\n\n`);
    });
}

describe('reading a drawing', () => {
    it('takes one control a line, its words last', () => {
        expect(readDrawing(DRAWN)).toEqual({ name: 'Box One', height: 40, controls: [['knob', 'Cutoff', '74', 1, 1, 9, 13], ['keys', '', 'keys36-96', 1, 20, 98, 18]] });
    });
    it.each([
        ['slider 74 1 1 9 13', /starts with knob/],
        ['knob x74 1 1 9 13', /a knob does not send x74/],
        ['knob keys36-96 1 1 9 13', /a knob does not send/],
        ['knob 74 Cutoff', /x y width height/],
        ['knob 74 95 1 9 13', /outside the device/],
        ['', /1 to 320 controls/],
    ])('says what is wrong with %s', (controls, why) => {
        expect(readDrawing({ ...DRAWN, controls })).toEqual({ refused: expect.stringMatching(why) as string });
    });
});

describe('a device nobody knows', () => {
    let stop = () => {};
    const later = () => vi.advanceTimersByTimeAsync(5000);
    const key = 'box one midi 1';

    beforeEach(() => {
        vi.useFakeTimers();
        sent.length = 0;
        useDevices.setState({ library: [], here: [BOX], learned: {}, drawn: {} });
        useAccount.setState({ account: ACCOUNT });
        stop = drawUnknownDevices();
    });
    afterEach(() => {
        stop();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        useAccount.setState({ account: null });
    });
    const touch = (source = '74') => useDevices.setState((state) => ({ learned: { [key]: [...(state.learned[key] ?? []), ['knob', '', source]] } }));

    it('is drawn once a hand touched it, with one more try when the drawing cannot be read', async () => {
        service({ ...DRAWN, height: 0 }, DRAWN);
        await later();
        expect(sent).toHaveLength(0);
        touch();
        await later();
        await vi.waitFor(() => expect(useDevices.getState().drawn[key]?.name).toBe('Box One'));
        expect(JSON.stringify(sent[0]!.input)).toContain('knob 74');
        expect(sent).toHaveLength(2);
        touch('75');
        await later();
        expect(sent).toHaveLength(2);
    });

    it('is not asked about again when the model does not know it', async () => {
        service(null);
        touch();
        await later();
        await vi.waitFor(() => expect(useDevices.getState().drawn).toEqual({ [key]: null }));
        touch('75');
        await later();
        expect(sent).toHaveLength(1);
    });

    it('waits, without a word, until there is an account', async () => {
        useAccount.setState({ account: null });
        service(DRAWN);
        touch();
        await later();
        expect(sent).toHaveLength(0);
        useAccount.setState({ account: ACCOUNT });
        await later();
        await vi.waitFor(() => expect(useDevices.getState().drawn[key]?.name).toBe('Box One'));
    });
});
