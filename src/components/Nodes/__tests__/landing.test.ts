/** Where a cable goes that is let go anywhere on a card, or on one of its sockets. */

import { act } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { closePatch, openPatch, settled, shown } from '../../../core/__tests__/corePatch';
import type { Kind } from '../../../core/protocol';
import { useCanvasStore } from '../../../store/canvasStore';
import { beginConnectionFrom, completeConnectionAt } from '../connectionVerbs';
import { dialUnder, fitting, landings } from '../landing';

afterEach(() => {
    useCanvasStore.getState().stopConnecting();
    closePatch();
});

/** A patch with these lines, and a cable in the hand from a socket of it. */
async function hold(lines: string[], node: string, socket: string) {
    const patch = await openPatch(lines);
    beginConnectionFrom(shown(node), socket);
    return patch;
}
const goes = (node: string, socket?: string) => landings(shown(node), socket).map(({ to }) => to);

const INSTRUMENTS = ['audio.poly', 'audio.voice', 'audio.string', 'audio.drums', 'audio.sampler', 'audio.soundfont', 'audio.pluck', 'note.arp'];

describe('a cable let go on a card', () => {
    it.each(INSTRUMENTS)('of notes finds the notes of %s', async (kind) => {
        await hold(['node m midi.in', `node s ${kind}`], 'm', 'notes');
        expect(goes('s')).toEqual(['notes']);
    });

    it('finds the notes and the sound of a plugin, whichever comes first, and never its plumbing', async () => {
        const { session } = await hold(['node m midi.in', 'node saw audio.saw', 'node lfo ctl.lfo', 'node s audio.voice'], 'm', 'notes');
        const voice = session.kinds.get('audio.voice')!;
        session.kinds.set('audio.voice', {
            ...voice,
            in: [{ name: 'audio', flow: 'stream', type: 'audio' }, voice.in[0]!, { name: 'ramp', flow: 'value', type: 'number', default: 0, min: 0, max: 1 }, { name: 'tone', flow: 'value', type: 'number', default: 0, min: 0, max: 1 }],
            plugin: { id: 'x', name: 'Synth', vendor: 'x', format: 'clap', instrument: true, installed: true },
        } as Kind);
        expect(goes('s')).toEqual(['notes']);
        useCanvasStore.getState().stopConnecting();
        beginConnectionFrom(shown('saw'), 'audio');
        expect(goes('s')).toEqual(['audio']);
        useCanvasStore.getState().stopConnecting();
        beginConnectionFrom(shown('lfo'), 'value');
        expect(goes('s')).toEqual(['tone']);
    });

    it('takes a dial for how much before one that chooses, and a free one before one that is taken', async () => {
        await hold(['node lfo ctl.lfo', 'node two ctl.lfo', 'node fx audio.filter', 'wire two.value -> fx.cutoff'], 'lfo', 'value');
        expect(goes('fx')).toEqual(['resonance']);
        // On a socket that takes it, taken or not, it goes there.
        expect(goes('fx', 'cutoff')).toEqual(['cutoff']);
        expect(goes('fx', 'mode')).toEqual(['mode']);
        expect(goes('fx', 'audio')).toEqual(['resonance']);
        expect(fitting(shown('fx')).opens).toBe(true);
    });

    it('goes into the dial it is let go on, taken or not, when that speaks what it carries', async () => {
        await hold(['node lfo ctl.lfo', 'node two ctl.lfo', 'node keys keys.in', 'node fx audio.filter', 'wire two.value -> fx.cutoff'], 'lfo', 'value');
        const dial = document.createElement('span');
        dial.dataset.dial = 'cutoff';
        const knob = dial.appendChild(document.createElement('b'));
        expect(dialUnder(shown('fx'), knob)).toBe('cutoff');
        expect(dialUnder(shown('fx'), document.createElement('b'))).toBeUndefined();
        // Notes go by, as over the rest of the card.
        useCanvasStore.getState().stopConnecting();
        beginConnectionFrom(shown('keys'), 'notes');
        expect(dialUnder(shown('fx'), knob)).toBeUndefined();
        useCanvasStore.getState().stopConnecting();
        expect(dialUnder(shown('fx'), knob)).toBeUndefined();
    });

    it('of notes goes nowhere on an effect but on the very socket of a dial', async () => {
        await hold(['node keys keys.in', 'node fx audio.filter'], 'keys', 'notes');
        expect(goes('fx')).toEqual([null]);
        expect(goes('fx', 'cutoff')).toEqual(['cutoff']);
        expect(completeConnectionAt(shown('fx'))).toEqual({ ok: false, reason: expect.stringContaining('has no input for') });
        expect(useCanvasStore.getState().isConnecting).toBe(true);
    });

    it('pulled from an input finds the output that fits', async () => {
        await hold(['node m midi.in', 'node s audio.poly', 'node fx audio.filter'], 's', 'notes');
        expect(goes('m')).toEqual(['notes']);
        expect(goes('m', 'bend')).toEqual(['notes']);
        expect(goes('fx')).toEqual([null]);
    });

    it('that was plugged in goes back where it was, or is moved', async () => {
        const { session } = await hold(['node saw audio.saw', 'node out audio.out', 'node fx audio.filter', 'wire saw.audio -> out.audio'], 'out', 'audio');
        expect(goes('out')).toEqual(['audio']);
        act(() => void completeConnectionAt(shown('fx')));
        await settled();
        expect([...session.patch.wires]).toEqual([['fx.audio', 'saw.audio']]);
    });
});
