/** The song that the first Play begins is no step of undo: the player's own last step is taken back from under it. */

import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { beginSong } from '../../song/beginSong';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { splitSongOps } from '../protocol';
import { closePatch, openPatch, settled, type OpenPatch } from './corePatch';

let open: OpenPatch;
const wires = () => [...open.session.patch.wires].map(([to, from]) => `${from} -> ${to}`).sort();
const nodes = () => [...open.session.patch.nodes].map(([id, { kind }]) => `${id} ${kind}`).sort();
const all = () => ({ nodes: nodes(), wires: wires() });
const until = async (done: () => boolean) => { for (let n = 0; n < 200 && !done(); n++) await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0)))); await settled(); };
const history = () => useHistoryStore.getState();
const step = async (lines: string[]) => { await act(async () => void (await open.binding.applyEdit(() => lines, 'Add'))); await settled(); };
const begin = async () => { act(() => void beginSong()); await until(() => wires().some((wire) => wire.startsWith('track-1.level'))); };
const move = async (way: 'undo' | 'redo') => { act(() => history()[way]()); await settled(); await until(() => true); };

describe('a step from before the song began', () => {
    beforeEach(async () => {
        open = await openPatch(['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']);
        // The song is taken as the engine does: each op is told to every page.
        open.engine.reply = (line) => {
            if (!line.startsWith('song ')) return null;
            for (const op of line.startsWith('song ops ') ? splitSongOps(line.slice('song ops '.length)) : [line.slice('song '.length)]) open.engine.tellAll(`song ${op}`);
            return [];
        };
        useArrangementStore.getState().setArrangement(null);
        history().clear();
    });
    afterEach(() => { closePatch(); useArrangementStore.getState().setArrangement(null); });

    const string = ['node string audio.string', 'wire keys.notes -> string.notes', 'unwire out.audio', 'node mix audio.mix', 'wire synth.audio -> mix.a', 'wire string.audio -> mix.b', 'wire mix.audio -> out.audio'];

    it('is taken back, and done again, with the song still round what is left', async () => {
        await step(string);
        await begin();
        const playing = all();
        expect(playing.wires).toContain('track-1.notes -> string.notes');
        expect(history().entries).toHaveLength(1);
        await move('undo');
        expect(history().cursor).toBe(0);
        expect(nodes()).toEqual(['keys keys.in', 'out audio.out', 'synth audio.poly', 'track-1 timeline.track', 'track-1-gain audio.gain', 'track-1-pan audio.pan', 'transport ctl.transport']);
        expect(wires()).toEqual(expect.arrayContaining(['keys.notes -> track-1.input', 'track-1.notes -> synth.notes', 'track-1-gain.audio -> out.audio']));
        await move('redo');
        expect(all()).toEqual(playing);
        await move('undo');
        expect(nodes()).not.toContain('string audio.string');
    });

    it('leaves the transport and the track the same nodes, and what was wired to them since', async () => {
        await step(['node steps note.steps', 'unwire synth.notes', 'node both note.mix', 'wire keys.notes -> both.a', 'wire steps.notes -> both.b', 'wire both.notes -> synth.notes']);
        await begin();
        await act(async () => void (await open.session.edit(['set track-1.arm 1', 'node rec audio.recorder', 'wire track-1.start -> rec.start'])));
        const heard = open.engine.heard.length;
        await move('undo');
        const said = open.engine.heard.slice(heard).map(({ line }) => line);
        expect(said.filter((line) => /(del|node|set|unset) (track-1|transport)/.test(line))).toEqual([]);
        expect(wires()).toEqual(expect.arrayContaining(['keys.notes -> track-1.input', 'track-1.start -> rec.start']));
        expect(nodes()).not.toContain('steps note.steps');
    });

    it('is taken back also when the song has only begun to put its track in', async () => {
        await step(string);
        act(() => void beginSong());
        await until(() => wires().some((wire) => wire.startsWith('keys.notes -> track-1')));
        await move('undo');
        await until(() => history().cursor === 0);
        expect(nodes()).not.toContain('string audio.string');
        expect(wires()).toEqual(expect.arrayContaining(['keys.notes -> track-1.input', 'track-1.notes -> synth.notes', 'track-1-gain.audio -> out.audio']));
    });

    it('is still held back when somebody else changed it', async () => {
        await step(string);
        await begin();
        await act(async () => void (await open.session.edit(['set string.damping 0.9'])));
        await move('undo');
        expect(history().cursor).toBe(1);
        expect(nodes()).toContain('string audio.string');
    });
});
