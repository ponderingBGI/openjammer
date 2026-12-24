/** Effects taken out of the sound and put back in, one or several at once. */

import { afterEach, expect, it } from 'vitest';
import { closePatch, openPatch, settled, shown } from '../../../core/__tests__/corePatch';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { faceInputs } from '../../../core/faceInputs';
import { isOn, switchEffects } from '../switchEffects';

afterEach(() => {
    useCoreRuntime.setState({ binding: null });
    closePatch();
});

async function play(lines: string[]) {
    const patch = await openPatch(lines);
    useCoreRuntime.setState({ binding: patch.binding });
    return patch;
}

const WIRES = ['wire s.audio -> f.audio', 'wire f.audio -> v.audio', 'wire v.audio -> o.audio'];
const LINES = ['node s audio.saw', 'node f audio.filter', 'node v audio.reverb', 'node o audio.out', ...WIRES];

it('takes all of them out, and puts them in once all are out', async () => {
    const { engine } = await play([...LINES, 'set v.on 0']);
    const on = () => ['f', 'v'].map((id) => isOn(shown(id)));
    expect(on()).toEqual([true, false]);
    expect(switchEffects(['s', 'f', 'v'])).toBe(true);
    await settled();
    expect(on()).toEqual([false, false]);
    // What makes the sound goes along: silent.
    expect(isOn(shown('s'))).toBe(false);
    expect(engine.heard.map(({ line }) => line).join('\n')).toMatch(/set f\.on 0/);
    expect(switchEffects(['f', 'v'])).toBe(true);
    await settled();
    expect(on()).toEqual([true, true]);
});

it('leaves alone what has no switch, and one that something else switches', async () => {
    await play([...LINES, 'node lfo ctl.lfo', 'wire lfo.value -> f.on']);
    expect(switchEffects(['o', 'f'])).toBe(false);
});

it('is a button of its own and no dial', async () => {
    const { session } = await play(LINES);
    const reverb = session.kinds.get('audio.reverb')!;
    expect(reverb.in.map((port) => port.name)).toContain('on');
    expect([...faceInputs(reverb)]).not.toContain('on');
});
