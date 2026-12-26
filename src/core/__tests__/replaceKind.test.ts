import { expect, it } from 'vitest';
import type { GraphNode } from '../../engine/types';
import type { Kind } from '../protocol';
import { placeFor } from '../replaceKind';

const kinds = new Map(['instrument.synth', 'instrument.trumpet', 'audio.reverb', 'audio.delay', 'ctl.lfo'].map((id) => [id, { id, in: [], out: [] } as unknown as Kind]));
const binding = { session: { kinds } } as unknown as Parameters<typeof placeFor>[0];
const card = (kind: string, name: string) => ({ id: name, name, type: 'core', data: { coreKind: kind } }) as unknown as GraphNode;

it('puts an instrument in the place of an instrument, an effect in that of an effect, and nothing in its own', () => {
    expect(placeFor(binding, card('instrument.synth', 'Lead'), 'instrument.trumpet')).toBeTruthy();
    expect(placeFor(binding, card('audio.reverb', 'Hall'), 'audio.delay')).toBeTruthy();
    expect(placeFor(binding, card('audio.reverb', 'Hall'), 'instrument.trumpet')).toBeUndefined();
    expect(placeFor(binding, card('instrument.synth', 'Lead'), 'instrument.synth')).toBeUndefined();
    expect(placeFor(binding, card('ctl.lfo', 'Sway'), 'ctl.lfo')).toBeUndefined();
    expect(placeFor(binding, undefined, 'instrument.trumpet')).toBeUndefined();
});
