/** One action per kind the engine has, grouped by the id's prefix, in the registry the ask field searches. */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { firstCommands, fittingCommands } from '../../components/Ask/commands';
import { buildMenuCtx, buildPaletteCtx } from '../../store/actionContext';
import { _resetForTests, registerAll, searchCommands } from '../../store/commandRegistry';
import { JOINT_KINDS } from '../joins';
import { goesOnAWire, kindActionId, kindActions, kindGroup } from '../kindActions';
import shipped from './fixtures/kinds';
import { parseKind, type Kind } from '../protocol';

const kinds: Kind[] = shipped
    .map((raw) => parseKind(JSON.stringify(raw)))
    .filter((kind): kind is Kind => kind !== null);

afterEach(_resetForTests);

describe('kind actions', () => {
    it('groups by the id prefix, in a fixed order, sorted by name within a group', () => {
        const actions = kindActions(kinds, () => {});
        // What stands on a cable is no card to pick, nor a track, which the timeline makes, and one that another replaced, or an instrument that ships, only runs where a patch has it.
        expect(kinds.map((kind) => kindActionId(kind.id)).filter((id) => !actions.some((action) => action.id === id))).toEqual(['audio.drums', 'audio.level', 'audio.mix', 'audio.poly', 'audio.send', 'audio.voice', 'ctl.sway', 'ctl.trigger', 'ctl.vibrato', 'note.colour', 'note.mix', 'note.number', 'note.trigger', 'picture.comfyui', 'timeline.track'].map(kindActionId));
        const groups = [...new Set(actions.map((a) => a.group))];
        // Families the table does not know come last, their prefix title-cased.
        expect(groups).toEqual(['Sound', 'Instruments', 'Play', 'Notes', 'Control', 'Text', 'Colour', 'Picture', 'Video', 'Light', 'Caption', 'Dataset', 'Lora']);
        expect(actions.filter((a) => a.group === 'Play').map((a) => a.title)).toEqual(['Add Keys', 'Add MIDI in', 'Add MIDI out']);
        const sound = actions.filter((a) => a.group === 'Sound' && !a.from).map((a) => a.title);
        expect(sound).toEqual([...sound].sort((a, b) => a.localeCompare(b)));
        expect(actions.find((a) => a.id === kindActionId('audio.filter'))).toMatchObject({ title: 'Add Filter', surfaces: ['palette', 'menu'] });
        expect(kindGroup('synth.fm')).toBe('Synth');
    });

    it('groups plugins by their format, and finds one by its maker and by what it is', () => {
        const plugin = (id: string, format: string, name: string, features: string[]): Kind => ({
            id, dir: null, in: [], out: [],
            plugin: { format, id: id.slice(format.length + 1), name, vendor: 'Acme', instrument: false, installed: true, features },
        });
        const actions = kindActions([plugin('vst3.acme.mid', 'vst3', 'Mid', []), plugin('clap.com.acme.mid', 'clap', 'Mid', ['reverb']), ...kinds], () => {});
        // One name in two formats: the group tells them apart.
        expect(actions.filter((a) => a.title === 'Add Mid').map((a) => a.group)).toEqual(['CLAP', 'VST3']);
        // One that a song plays without, for it is not on this computer, is no card to pick.
        const gone = plugin('clap.com.acme.gone', 'clap', 'Gone', []);
        expect(kindActions([{ ...gone, plugin: { ...gone.plugin!, installed: false } }], () => {})).toEqual([]);
        registerAll(actions);
        expect(searchCommands('acme').map((a) => a.title)).toEqual(['Add Mid', 'Add Mid']);
        expect(searchCommands('reverb').map((a) => a.id)).toContain(kindActionId('clap.com.acme.mid'));
    });

    it('has what comes ready set by its own name, and says what it is one of', () => {
        const add = vi.fn();
        registerAll(kindActions(kinds, add));
        const first = (words: string) => fittingCommands(words, buildPaletteCtx())[0]?.action;
        expect(first('telephone')).toMatchObject({ title: 'Add Telephone', from: 'Filter', kind: 'audio.filter' });
        expect(first('cut the lows')?.title).toBe('Add Low cut');
        expect(first('radio voice')?.title).toBe('Add Telephone');
        expect(first('filter')?.title).toBe('Add Filter');
        void first('low cut')?.run({ targetKinds: [], selectedIds: [] });
        expect(add).toHaveBeenCalledExactlyOnceWith('audio.filter', expect.anything(), expect.objectContaining({ id: 'x.low-cut', sets: { mode: 1, cutoff: 100 } }));
    });

    it('says which kinds go on a sound wire', () => {
        const goes = (id: string) => goesOnAWire(kinds.find((kind) => kind.id === id)!);
        expect(goes('audio.filter')).toBe(true);
        expect(goes('keys.in')).toBe(false);
        expect(goes('audio.out')).toBe(false);
    });

    it('is found by the kind id and its ports, like the palette searches', () => {
        registerAll(kindActions(kinds, () => {}));
        expect(searchCommands('audio.reverb').map((a) => a.id)).toEqual([kindActionId('audio.reverb')]);
        expect(searchCommands('cutoff').map((a) => a.id)).toContain(kindActionId('audio.lowpass'));
    });

    it('fills what the canvas offers where a hand points, and the kind is added there', () => {
        const add = vi.fn();
        registerAll(kindActions(kinds, add));
        const ctx = buildMenuCtx({ point: { x: 120, y: 80 } });
        const offered = firstCommands(ctx).map(({ action }) => action);
        // Not one that another replaced, nor the parts every patch is made of, but for those on the shelf, nor the timeline's own tracks.
        expect(kinds.map(({ id }) => id).filter((id) => !JOINT_KINDS.has(id) && !offered.some((action) => action.id === kindActionId(id)))).toEqual(['audio.cue', 'audio.drums', 'audio.gain', 'audio.mono', 'audio.out', 'audio.poly', 'audio.switch', 'audio.voice', 'audio.widen', 'ctl.print', 'ctl.probe', 'ctl.transport', 'ctl.vibrato', 'picture.comfyui', 'timeline.track']);
        for (const title of ['Add Print', 'Add Probe', 'Add Mono', 'Add Widen']) {
            expect(searchCommands(title.slice(4)).some((action) => action.title === title), title).toBe(true);
        }
        expect(searchCommands('Track').map((action) => action.title)).not.toContain('Add Track');
        offered.find((action) => action.title === 'Add Filter')!.run(ctx);
        expect(add).toHaveBeenCalledWith('audio.filter', expect.objectContaining({ point: { x: 120, y: 80 } }));
    });
});
