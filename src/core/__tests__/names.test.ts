/** What a card and the track that plays it are called (`names.ts`). */

import { afterEach, describe, expect, it } from 'vitest';
import { nodeName } from '../../engine/registry';
import { useCoreRuntime } from '../coreRuntime';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { playInstrument, renameCard } from '../names';
import { recordedOf, SYNTHS } from '../recorded';
import { closePatch, openPatch, settled } from './corePatch';

const card = (id: string) => useGraphStore.getState().nodes.get(id)!;
const line = (id: string) => useCoreRuntime.getState().binding!.session.patch.nodes.get(id)!;
const kindOf = (id: string) => line(id).kind;
/** What is set on it: a real engine lets go of what its kind has no input for. */
const setsOf = (id: string) => {
    const has = new Set(useCoreRuntime.getState().binding!.session.kinds.get(kindOf(id))!.in.map((port) => port.name));
    return Object.fromEntries([...line(id).sets].filter(([port]) => has.has(port)));
};
const play = async (id: string, name: string) => {
    await playInstrument(id, SYNTHS.find((synth) => synth.name === name) ?? recordedOf(`instrument.${name}`)!);
    await settled();
};

afterEach(closePatch);

describe('an instrument', () => {
    it('that nobody named is called by what it plays, whatever its id says', async () => {
        await openPatch(['node voice audio.voice', 'node voice2 audio.voice family=9', 'node lead audio.voice family=9', 'node bass instrument.violin', 'node low instrument.bass']);
        expect(['voice', 'voice2', 'lead', 'bass', 'low'].map((id) => nodeName(card(id)))).toEqual(['Synth keys', 'Brass', 'Lead', 'Violin', 'Low']);
        await play('voice', 'electric-piano');
        expect(nodeName(card('voice'))).toBe('Electric piano');
        expect(card('voice').named).toBeUndefined();
    });

    it('that is called like what it plays goes on being called so, in one step', async () => {
        await openPatch(['node one audio.voice family=9', 'layout node one place text="Brass"']);
        expect(nodeName(card('one'))).toBe('Brass');
        await play('one', 'electric-piano');
        expect([nodeName(card('one')), kindOf('one'), setsOf('one')]).toEqual(['Electric piano', 'instrument.electric-piano', {}]);
        useHistoryStore.getState().undo();
        await settled();
        expect([nodeName(card('one')), kindOf('one'), setsOf('one')]).toEqual(['Brass', 'audio.voice', { family: '9' }]);
    });

    it('whose id was no name until it became a synth is called like the synth', async () => {
        await openPatch(['node piano instrument.piano']);
        await play('piano', 'Pad');
        expect([nodeName(card('piano')), kindOf('piano'), setsOf('piano')]).toEqual(['Pad', 'audio.voice', { family: '13' }]);
        await play('piano', 'piano');
        expect([nodeName(card('piano')), setsOf('piano')]).toEqual(['Piano', {}]);
    });

    it('keeps the name somebody gave it', async () => {
        await openPatch(['node one audio.voice family=9']);
        await renameCard('one', 'Moonlight');
        await settled();
        await play('one', 'electric-piano');
        expect([nodeName(card('one')), kindOf('one')]).toEqual(['Moonlight', 'instrument.electric-piano']);
    });

    it('that becomes another keeps its cables and what both have, and leaves what only one of them means', async () => {
        await openPatch([
            'node keys keys.in', 'node out audio.out', 'node one audio.voice family=1 attack=0.2 release=3 level=0.5 decay=1', 'wire keys.notes -> one.notes', 'wire keys.bend -> one.bend', 'wire one.audio -> out.audio',
        ]);
        await play('one', 'glockenspiel');
        // Seconds of release are no part of how long a recording rings.
        expect(setsOf('one')).toEqual({ attack: '0.2', level: '0.5', transpose: '24' });
        const { wires } = useCoreRuntime.getState().binding!.session.patch;
        expect([wires.get('one.notes'), wires.get('one.bend'), wires.get('out.audio')]).toEqual(['keys.notes', 'keys.bend', 'one.audio']);
        const steps = useHistoryStore.getState().entries.length;
        await play('one', 'vibraphone');
        expect(setsOf('one')).toEqual({ attack: '0.2', level: '0.5' });
        expect(useHistoryStore.getState().entries).toHaveLength(steps + 1);
        useHistoryStore.getState().undo();
        await settled();
        expect([kindOf('one'), setsOf('one').transpose]).toEqual(['instrument.glockenspiel', '24']);
    });

    it('keeps the octave a person put it in', async () => {
        await openPatch(['node one instrument.flute transpose=12 release=0.5']);
        await play('one', 'violin');
        expect(setsOf('one')).toEqual({ transpose: '12', release: '0.5' });
    });
});
