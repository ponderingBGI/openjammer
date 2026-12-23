/** What a card and the track that plays it are called (`names.ts`). */

import { afterEach, describe, expect, it } from 'vitest';
import { nodeName } from '../../engine/registry';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { playVoice, renameCard } from '../names';
import { closePatch, openPatch, settled } from './corePatch';

const card = (id: string) => useGraphStore.getState().nodes.get(id)!;
const family = (id: string) => Number((card(id).data as { family?: number }).family ?? 0);

afterEach(closePatch);

describe('a voice', () => {
    it('that nobody named is called by what it plays, whatever its id says', async () => {
        await openPatch(['node voice audio.voice', 'node voice2 audio.voice family=9', 'node lead audio.voice family=9']);
        expect(['voice', 'voice2', 'lead'].map((id) => nodeName(card(id)))).toEqual(['Synth keys', 'Brass', 'Lead']);
        await playVoice('voice', 2);
        await settled();
        expect(nodeName(card('voice'))).toBe('Electric piano');
        expect(card('voice').named).toBeUndefined();
    });

    it('that is called like what it plays goes on being called so, in one step', async () => {
        await openPatch(['node one audio.voice family=9', 'layout node one place text="Brass"']);
        expect(nodeName(card('one'))).toBe('Brass');
        await playVoice('one', 2);
        await settled();
        expect([nodeName(card('one')), family('one')]).toEqual(['Electric piano', 2]);
        useHistoryStore.getState().undo();
        await settled();
        expect([nodeName(card('one')), family('one')]).toEqual(['Brass', 9]);
    });

    it('keeps the name somebody gave it', async () => {
        await openPatch(['node one audio.voice family=9']);
        await renameCard('one', 'Moonlight');
        await settled();
        await playVoice('one', 2);
        await settled();
        expect([nodeName(card('one')), family('one')]).toEqual(['Moonlight', 2]);
    });
});
