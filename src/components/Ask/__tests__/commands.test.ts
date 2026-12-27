/** A name is a command, a sentence is an ask. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMenuCtx, buildPaletteCtx } from '../../../store/actionContext';
import { _resetForTests, register, registerAll } from '../../../store/commandRegistry';
import { usePaletteLearningStore } from '../../../store/paletteLearningStore';
import { PASTE } from '../../Canvas/canvasVerbs';
import { buildAppCommands, projectCommands } from '../useCommandSources';
import { useInk } from '../../../song/ink';
import { arrangementLengthTicks } from '../../../song/time';
import { sectionCommands, songCommands, trackCommands } from '../songCommands';
import { SONG } from '../../PianoRoll/__tests__/inside';
import { useSettingsPanel } from '../../Settings/settingsOpen';
import { useCoreLibraryPanel } from '../../../core/coreLibraryPanel';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useSetList } from '../../../core/setList';
import { useHistoryStore } from '../../../store/historyStore';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import type { ShelfRow } from '../../Library/shelf';
import { commandNamed, firstCommands, fittingCommands, pickCommand, soundsFor, whyOf } from '../commands';

const run = vi.fn();
const add = (id: string, title: string, more: { keywords?: string[]; aka?: string[]; plays?: boolean; goodFor?: Record<string, number>; disabledReason?: string } = {}) => register({ id, title, group: 'Nodes', targets: ['global'], run, ...more });
const fitting = (words: string) => fittingCommands(words, buildPaletteCtx()).map(({ action, named }) => [action.title, named]);

beforeEach(() => {
    _resetForTests();
    usePaletteLearningStore.getState().resetAll();
    run.mockClear();
    useArrangementStore.setState(useArrangementStore.getInitialState(), true);
    useEditingContextStore.setState(useEditingContextStore.getInitialState(), true);
    useTrackLaneViewStore.setState(useTrackLaneViewStore.getInitialState(), true);
    add('reverb', 'Add Reverb', { keywords: ['room'] });
    add('recorder', 'Add Recorder');
    add('undo', 'Undo');
    add('soon', 'Add Reverser', { disabledReason: 'later' });
});
afterEach(() => _resetForTests());

describe('the commands that fit', () => {
    it('are those whose name begins so, never one that cannot be used', () => {
        expect(fitting('rev')).toEqual([['Add Reverb', true]]);
        expect(fitting('undo')).toEqual([['Undo', true]]);
    });

    it('are found by another word for them, but that does not name them', () => {
        expect(fitting('room')).toEqual([['Add Reverb', false]]);
    });

    it('are named by what people call them too, after what is called so itself', () => {
        add('room', 'Add Room');
        add('delay', 'Add Delay', { aka: ['echo', 'room echo'] });
        expect(fitting('echo')).toEqual([['Add Delay', true]]);
        expect(fitting('room').map(([title]) => title)).toEqual(['Add Room', 'Add Delay', 'Add Reverb']);
        // One letter is no name yet, or most of them would be what Enter adds.
        expect(fitting('e')).toEqual([]);
    });

    it('mean the one to fetch by the first word of its name, where that word is said of no other', () => {
        const away = (name: string, by: string, keywords: string[] = []) => register({ id: name, title: `Add ${name}`, group: by, targets: ['global'], run, away: true, keywords: [by, ...keywords] });
        away('Surge XT', 'Surge Synth Team');
        away('Monique', 'Surge Synth Team');
        away('Noise Mender', 'Somebody');
        away('Quiet Gate', 'Somebody', ['noise']);
        away('Six Sines', 'Somebody');
        expect(fitting('surge')).toEqual([['Add Surge XT', true], ['Add Monique', false]]);
        expect(fitting('surg').map(([, named]) => named)).not.toContain(true);
        expect(fitting('noise').map(([, named]) => named)).toEqual([false, false]);
        expect(fitting('six')).toEqual([['Add Six Sines', false]]);
        // What is here is meant before it.
        add('surger', 'Add Surger');
        expect(fitting('surge')[0]).toEqual(['Add Surger', true]);
        expect(fitting('surge').slice(1).map(([, named]) => named)).toEqual([false, false]);
    });

    it('of a family of plugins, begin with the one that plays, then the plainest name', () => {
        for (const title of ['Add Surge Filter Mono', 'Add Surge XT Effects', 'Add Dragonfly Early Reflections', 'Add Dragonfly Hall Reverb']) add(title, title);
        add('surge', 'Add Surge XT', { plays: true });
        expect(fitting('surge').map(([title]) => title)).toEqual(['Add Surge XT', 'Add Surge XT Effects', 'Add Surge Filter Mono']);
        expect(fitting('dragon')[0]).toEqual(['Add Dragonfly Hall Reverb', true]);
    });

    it('come before what would be fetched first, of which only a whole name is meant', () => {
        for (const name of ['Reverence', 'Room Reverb', 'Reverb One', 'Reverb Two']) register({ id: name, title: `Add ${name}`, group: 'Somebody', targets: ['global'], run, away: true });
        expect(fitting('re').map(([title]) => title)).toEqual(['Add Reverb', 'Add Recorder']);
        const some = fitting('reverb');
        expect(some[0]).toEqual(['Add Reverb', true]);
        expect(some).toHaveLength(4);
        expect(some.slice(1).every(([, named]) => !named)).toBe(true);
        expect(fitting('reveren')).toEqual([['Add Reverence', false]]);
        expect(fitting('reverence')).toEqual([['Add Reverence', true]]);
    });

    it('are found by several words together, in any order and spelling', () => {
        add('dexed', 'Add Dexed', { keywords: ['Digital Suburban', 'fm', 'synth'] });
        add('crush', 'Add Crusher', { keywords: ['lo-fi', 'pipe-organ'] });
        for (const words of ['fm synth', 'synth fm', 'dexed fm', 'FM  Syn']) expect(fitting(words), words).toEqual([['Add Dexed', false]]);
        for (const words of ['lofi', 'lo fi', 'Lo-Fi', 'organ']) expect(fitting(words), words).toEqual([['Add Crusher', false]]);
        // Every word has to be one of its own: a sentence is still an ask.
        for (const words of ['a warm fm synth', 'fm drums']) expect(fitting(words), words).toEqual([]);
    });

    it('that would be fetched first begin with the best for what is said', () => {
        const away = (name: string, keywords: string[], goodFor?: Record<string, number>) => register({ id: name, title: `Add ${name}`, group: 'Somebody', targets: ['global'], run, away: true, keywords, goodFor });
        away('Tape Toy', ['tape']);
        away('Echo Box', ['tape echo', 'eq'], { 'tape echo': 0 });
        away('Old Reel', ['tape'], { tape: 10 });
        away('Late Reel', ['tape'], { tape: 11 });
        expect(fitting('tape').map(([title]) => title)).toEqual(['Add Old Reel', 'Add Late Reel', 'Add Echo Box']);
        expect(fitting('tape e').map(([title]) => title)).toEqual(['Add Echo Box']);
        // Its whole name still means it, and two letters are enough where they are the word.
        expect(fitting('tape toy')).toEqual([['Add Tape Toy', true]]);
        expect(fitting('eq')).toEqual([['Add Echo Box', false]]);
        expect(fitting('ta')).toEqual([]);
    });

    it('begin with the best of the plugins that are here too, and what the app has by that name before them', () => {
        add('tape', 'Add Tape');
        add('toy', 'Add Toy', { keywords: ['tape'], plays: true });
        add('reel', 'Add Old Reel', { keywords: ['tape'], goodFor: { tape: 10 } });
        expect(fitting('tape').map(([title]) => title)).toEqual(['Add Tape', 'Add Old Reel', 'Add Toy']);
    });

    it('are the other projects and the examples too, by name', () => {
        const open = vi.fn();
        registerAll(projectCommands([{ id: '1', name: 'Late Train', open }], [{ id: 'loop-station', name: 'Loop station', open: run }]));
        expect(fitting('late')).toEqual([['Open Late Train', true]]);
        expect(fitting('open')).toEqual([['Open Late Train', true]]);
        expect(fitting('example')).toEqual([['New from Loop station', false]]);
        commandNamed('Open Late Train.', buildPaletteCtx())!.run(buildPaletteCtx());
        expect(open).toHaveBeenCalledOnce();
    });

    it('go on in the set or back, where it has such a song', () => {
        registerAll(projectCommands([], []));
        expect(fitting('next song')).toEqual([]);
        useSetList.setState({ songs: [{ id: 'a.oj', name: 'A' }, { id: 'b.oj', name: 'B' }] });
        useCoreRuntime.setState({ engine: { state: 'starting', patch: 'b.oj', attempt: 1 } });
        expect(fitting('next song')).toEqual([]);
        expect(fitting('previous song')).toEqual([['Previous song', true]]);
        useCoreRuntime.setState({ engine: { state: 'starting', patch: 'a.oj', attempt: 1 } });
        expect(fitting('skip')).toEqual([['Next song', true]]);
        useCoreRuntime.setState({ engine: undefined });
        useSetList.setState({ songs: [] });
    });

    it('bring back a song that was thrown away', () => {
        const bringBack = vi.fn();
        registerAll(projectCommands([], [], [{ id: '1', name: 'Late Train', bringBack }]));
        expect(fitting('restore')).toEqual([['Bring back Late Train', false]]);
        commandNamed('bring back late train', buildPaletteCtx())!.run(buildPaletteCtx());
        expect(bringBack).toHaveBeenCalledOnce();
    });

    it('do to the song what a hand does, by the names people have for it', () => {
        registerAll(songCommands());
        const ctx = buildPaletteCtx();
        expect(fitting('undo')[0]).toEqual(['Undo', true]);
        expect(fitting('metro')[0]).toEqual(['Metronome', true]);
        expect(fitting('import')[0]).toEqual(['Open file…', true]);
        expect(fitting('stop')).toEqual([['Stop all sound', true]]);
        expect(fitting('panic')).toEqual([['Stop all sound', true]]);
        expect(fitting('record')[0]).toEqual(['Record', true]);
        // With no song yet, one begins under the marker.
        commandNamed('marker', ctx)!.run(ctx);
        expect(useArrangementStore.getState().arrangement!.locations).toMatchObject([{ name: 'Marker 1', kind: 'mark', startTick: 0 }]);
        // Said out loud, by another name for it too, and only in full.
        expect(commandNamed('Import.', ctx)?.title).toBe('Open file…');
        expect(commandNamed('Imp', ctx)).toBeUndefined();
        const told = vi.fn();
        window.addEventListener('openjammer:tempo', (event) => told((event as CustomEvent).detail));
        for (const words of ['90 bpm', 'Tempo 90', 'set the tempo to 90', '90BPM.']) commandNamed(words, ctx)!.run(ctx);
        expect(told.mock.calls).toEqual([[90], [90], [90], [90]]);
        // From the 120 there is.
        const quicker = (words: string) => { told.mockClear(); commandNamed(words, ctx)?.run(ctx); return told.mock.calls[0]?.[0]; };
        expect(['faster', 'a bit slower', 'speed up', 'slow it down a lot', 'bpm up', 'tempo down 3', 'turn the tempo up a little', '10 bpm faster'].map(quicker)).toEqual([125, 118, 125, 105, 125, 117, 122, 130]);
        // No tempo there is, and an ask.
        expect(commandNamed('tempo 900', ctx)).toBeUndefined();
        expect(fitting('90 bpm house beat')).toEqual([]);
        // The place in the song, by its bar.
        const at = () => useArrangementStore.getState().playheadTick;
        for (const [words, tick] of [['bar 9', 8 * 3840], ['next bar', 9 * 3840], ['Go to bar 3.', 2 * 3840], ['previous bar', 3840]] as const) {
            commandNamed(words, ctx)!.run(ctx);
            expect(at(), words).toBe(tick);
        }
        // By the song's own, and never out of what can be said.
        told.mockClear();
        for (const words of ['half time', 'double time']) commandNamed(words, ctx)!.run(ctx);
        expect(told.mock.calls).toEqual([[60], [240]]);
        useArrangementStore.getState().apply({ kind: 'setTempo', tempoBpm: 170 });
        expect(commandNamed('double time', ctx)).toBeUndefined();
    });

    it('change the tempo along the song, and make it one again', () => {
        registerAll(songCommands());
        const ctx = buildPaletteCtx();
        const say = (words: string) => commandNamed(words, ctx)!.run(ctx);
        const store = () => useArrangementStore.getState();
        const tempos = () => store().arrangement!.tempos?.map(({ tick, bpm, glide }) => [tick / 3840 + 1, bpm, ...(glide ? ['glides'] : [])]);
        store().setArrangement({ ...structuredClone(SONG), tempoBpm: 120 });
        const end = Math.ceil(arrangementLengthTicks(store().arrangement!) / 3840) + 1;
        expect(commandNamed('steady tempo', ctx)).toBeUndefined();
        say('slow down at the end');
        const slow = [...(end > 3 ? [[1, 120]] : []), [Math.max(1, end - 2), 120, 'glides'], [end, 84]];
        expect(tempos()).toEqual(slow);
        // Said once more, it gets no slower.
        say('ritardando');
        expect(tempos()).toEqual(slow);
        say('one tempo');
        expect(tempos()).toBeUndefined();
        store().undo();
        expect(tempos()).toEqual(slow);
        say('steady tempo');
        // From where the song stands, and from a bar.
        store().seek(9 * 3840 + 500);
        say('90 bpm from here');
        expect(tempos()).toEqual([[1, 120], [10, 90]]);
        say('Tempo 100 from bar 5.');
        expect(tempos()).toEqual([[1, 120], [5, 100], [10, 90]]);
        expect(commandNamed('tempo 900 from bar 5', ctx)).toBeUndefined();
        expect(commandNamed('drums from here', ctx)).toBeUndefined();
    });

    it('let the song fade out, as one step, and show how', () => {
        registerAll(songCommands());
        const ctx = buildPaletteCtx();
        const store = () => useArrangementStore.getState();
        store().setArrangement(structuredClone(SONG));
        const lines = () => store().arrangement!.tracks.map((track) => track.automation?.length ?? 0);
        const before = lines();
        commandNamed('fade out at the end', ctx)!.run(ctx);
        const played = store().arrangement!.tracks.filter(({ clips }) => clips.length);
        expect(played.length).toBeGreaterThan(0);
        for (const track of played) expect(useTrackLaneViewStore.getState().automationLaneByTrack[track.id ?? track.ref]).toBe(track.automation!.at(-1)!.id!);
        store().undo();
        expect(lines()).toEqual(before);
    });

    it('change the meter along the song, for one bar, and make it one again', () => {
        registerAll(songCommands());
        const ctx = buildPaletteCtx();
        const store = () => useArrangementStore.getState();
        const say = (words: string) => commandNamed(words, ctx)!.run(ctx);
        const meters = () => store().arrangement!.meters?.map(({ tick, beats, unit }) => `${tick / 960} ${beats}/${unit}`);
        store().setArrangement({ ...structuredClone(SONG), timeSignature: [4, 4] });
        store().seek(9 * 3840 + 500);
        say('7/8 from here');
        expect(meters()).toEqual(['0 4/4', '36 7/8']);
        say('In 3 from bar 5.');
        expect(meters()).toEqual(['0 4/4', '16 3/4', '37 7/8']);
        store().undo();
        // The bar the song stands in, and the bars behind it are what they were.
        say('one bar of 2/4');
        expect(meters()).toEqual(['0 4/4', '36 2/4', '38 7/8']);
        store().undo();
        expect(meters()).toEqual(['0 4/4', '36 7/8']);
        // With more than one, a meter from the list is the one where the song stands.
        say('3/4');
        expect(meters()).toEqual(['0 4/4', '36 3/4']);
        say('6/8 all through');
        expect([meters(), store().arrangement!.timeSignature]).toEqual([undefined, [6, 8]]);
        say('a bar of 5 at bar 2');
        expect(meters()).toEqual(['0 6/8', '3 5/8', '5.5 6/8']);
        for (const words of ['0/4 from here', '7/7 from here', 'in 3', 'in 40 from here', 'bar 7']) expect(commandNamed(words, ctx)?.title ?? '', words).not.toContain('/');
    });

    it('loop when it is said, and only the word for it ends the loop', () => {
        registerAll(songCommands());
        const ctx = buildPaletteCtx();
        useInk.setState({ phrases: [], looked: {} });
        useArrangementStore.getState().setArrangement(null);
        // With no song and nothing played there is nothing to loop: it is an ask.
        expect(commandNamed('loop this', ctx)).toBeUndefined();
        useArrangementStore.getState().setArrangement(structuredClone(SONG));
        useArrangementStore.setState({ loopEnabled: false });
        const on = () => useArrangementStore.getState().loopEnabled;
        for (const words of ['loop this', 'loop']) {
            commandNamed(words, ctx)!.run(ctx);
            expect(on(), words).toBe(true);
        }
        commandNamed('stop looping', ctx)!.run(ctx);
        expect(on()).toBe(false);
        expect(commandNamed('loop off', ctx)).toBeUndefined();
    });

    it('let a chosen sound come in and go out, for a bar or half of a shorter one', () => {
        registerAll(songCommands());
        const ctx = buildPaletteCtx();
        const song = structuredClone(SONG);
        song.sources!.rain = { id: 'rain', kind: 'audio', name: 'Rain', assetId: 'a', frames: 960_000, sampleRate: 48_000, channels: 2 };
        song.tracks.push({ ref: 'rain', id: 'rain', name: 'Rain', clips: [{ id: 'long', sourceId: 'rain', startTick: 0, sourceStart: 0, lengthTick: 38_400 }, { id: 'short', sourceId: 'rain', startTick: 38_400, sourceStart: 0, lengthTick: 960 }] });
        useArrangementStore.getState().setArrangement(song);
        const { setSelection } = useEditingContextStore.getState();
        // Notes do not fade.
        setSelection('arrangement', { clipIds: ['line-1'] });
        expect(commandNamed('fade out', ctx)).toBeUndefined();
        setSelection('arrangement', { clipIds: ['line-1', 'long', 'short'] });
        for (const words of ['fade out', 'fade in']) commandNamed(words, ctx)!.run(ctx);
        const { tracks } = useArrangementStore.getState().arrangement!;
        expect(tracks.at(-1)!.clips.map(({ fadeIn, fadeOut }) => [fadeIn?.lengthTick, fadeOut?.lengthTick])).toEqual([[3840, 3840], [480, 480]]);
        expect(tracks[0]!.clips[0]!.fadeOut).toBeUndefined();
    });

    it('set the meter, whichever it is', () => {
        registerAll(songCommands());
        useArrangementStore.getState().setArrangement(structuredClone(SONG));
        const ctx = buildPaletteCtx();
        expect(fitting('time signature').map(([title]) => title)).toEqual(['4/4 time', '3/4 time', '6/8 time', '5/4 time', '7/8 time']);
        for (const [words, meter] of [['Waltz', [3, 4]], ['11/8.', [11, 8]], ['time signature 6/8', [6, 8]]] as const) {
            commandNamed(words, ctx)!.run(ctx);
            expect(useArrangementStore.getState().arrangement!.timeSignature).toEqual(meter);
        }
        expect(commandNamed('0/4', ctx)).toBeUndefined();
    });

    it('say what key the song is in, and move its tunes to another', () => {
        registerAll(songCommands());
        const pitches = () => Object.values(useArrangementStore.getState().arrangement!.sources!).flatMap((source) => (source.kind === 'midi' && source.id === 'line' ? source.notes.map(({ pitch }) => pitch) : []));
        useArrangementStore.getState().setArrangement(structuredClone(SONG));
        const were = pitches();
        for (const [said, key] of [['a minor', 'A minor'], ['key of e flat major', 'E♭ major'], ['in bb min', 'B♭ minor'], ['f# dorian', 'F♯ dorian']] as const) {
            expect(fitting(said)).toEqual([[`Key ${key}`, true]]);
            commandNamed(said, buildPaletteCtx())!.run(buildPaletteCtx());
            expect(useArrangementStore.getState().arrangement!.key).toBe(key);
        }
        expect(pitches()).toEqual(were);
        commandNamed('c major', buildPaletteCtx())!.run(buildPaletteCtx());

        // The shorter way: B is one below C. The same mode is meant where none is said.
        expect(fitting('change key to b')).toEqual([['Move the song to B major', true]]);
        commandNamed('change key to b', buildPaletteCtx())!.run(buildPaletteCtx());
        expect(pitches()).toEqual(were.map((pitch) => pitch - 1));
        expect(useArrangementStore.getState().arrangement!.key).toBe('B major');
        // The key goes along with every semitone.
        commandNamed('semitone up', buildPaletteCtx())!.run(buildPaletteCtx());
        expect(pitches()).toEqual(were);
        expect(useArrangementStore.getState().arrangement!.key).toBe('C major');
        // The same notes under another name do not move, and minor is not made by moving major.
        expect(fitting('change key to a minor')).toEqual([['Key A minor', true]]);
        expect(fitting('change key to c minor')).toEqual([]);
        expect(fitting('a')).not.toContainEqual([expect.stringMatching(/^Key/), true]);
    });

    it('go back to the start of the song, and turn the click on or off, by either word', () => {
        registerAll(songCommands());
        const ctx = buildPaletteCtx();
        expect(commandNamed('from the top', ctx)).toBeUndefined();
        const { getState } = useArrangementStore;
        getState().setArrangement(structuredClone(SONG));
        getState().seek(1920);
        for (const words of ['rewind', 'go to the start']) expect(commandNamed(words, ctx)?.title).toBe('Go to the start');
        commandNamed('rewind', ctx)!.run(ctx);
        expect(getState().playheadTick).toBe(0);
        for (const words of ['from the top', 'start over', 'play from the start']) expect(commandNamed(words, ctx)?.title).toBe('Play from the start');
        expect(commandNamed('metronome off', ctx)).toBeUndefined();
        for (const words of ['metronome on', 'click off', 'metronome', 'metronome']) commandNamed(words, ctx)!.run(ctx);
        expect(getState().clickEnabled).toBe(false);
    });

    it('silence a track, or play it alone, by its name', () => {
        const tracks = () => useArrangementStore.getState().arrangement!.tracks;
        useArrangementStore.getState().setArrangement(structuredClone(SONG));
        registerAll(trackCommands(tracks()));
        const ctx = buildPaletteCtx();
        expect(fitting('mute')).toEqual([['Mute Bass', true], ['Mute Drums', true]]);
        commandNamed('Mute drums.', ctx)!.run(ctx);
        commandNamed('Solo bass', ctx)!.run(ctx);
        expect(tracks().map(({ mute, solo }) => [mute, solo])).toEqual([[undefined, true], [true, undefined]]);
        registerAll(trackCommands(tracks()));
        commandNamed('unmute drums', ctx)!.run(ctx);
        expect(tracks()[1]!.mute).toBeUndefined();
    });

    it('have a track come in and go out by its name, said the way one says it', () => {
        const song = useArrangementStore.getState();
        const muted = () => useArrangementStore.getState().arrangement!.tracks.map(({ mute }) => mute ?? false);
        const say = (words: string) => {
            _resetForTests();
            registerAll(trackCommands(useArrangementStore.getState().arrangement!.tracks));
            const ctx = buildPaletteCtx();
            commandNamed(words, ctx)!.run(ctx);
            return muted();
        };
        song.setArrangement(structuredClone(SONG));
        expect(say('drop the bass')).toEqual([true, false]);
        expect(say('bring in the bass')).toEqual([false, false]);
        expect(say('Drop drums.')).toEqual([false, true]);
        expect(say('bring the drums in')).toEqual([false, false]);
        // Back from where it was: on the bar while the song plays, and else it is unmuted.
        const first = (playing: boolean) => {
            _resetForTests();
            registerAll(trackCommands([{ id: 'low', ref: 'low', name: 'Bass', clips: [], mute: true }], playing));
            return commandNamed('bring back the bass', buildPaletteCtx())?.title;
        };
        expect([first(true), first(false)]).toEqual(['Bring in Bass', 'Unmute Bass']);
    });

    it('put a track to a side by its name, or the chosen ones', () => {
        const pans = () => useArrangementStore.getState().arrangement!.tracks.map(({ pan }) => pan ?? 0);
        useArrangementStore.getState().setArrangement(structuredClone(SONG));
        const ctx = buildPaletteCtx();
        const say = (words: string) => { commandNamed(words, ctx)!.run(ctx); return pans(); };
        expect(commandNamed('pan drums left', ctx)?.title).toBe('Pan Drums 30% left');
        expect(say('pan the drums left')).toEqual([0, -0.3]);
        expect(say('Drums a bit to the left.')).toEqual([0, -0.45]);
        expect(say('put bass hard right')).toEqual([1, -0.45]);
        expect(say('drums to the right')).toEqual([1, 0.3]);
        expect(say('drums in the middle')).toEqual([1, 0]);
        // Nothing is chosen, and nobody is called that.
        for (const words of ['pan left', 'left', 'pan violin left']) expect(commandNamed(words, ctx)).toBeUndefined();
        useEditingContextStore.getState().setSelection('arrangement', { trackIds: useArrangementStore.getState().arrangement!.tracks.map(({ id, ref }) => id ?? ref) });
        expect(say('pan centre')).toEqual([0, 0]);
        useArrangementStore.getState().undo();
        expect(pans()).toEqual([1, 0]);
    });

    it('go to a part of the song by its name, with its number or without', () => {
        const { getState } = useArrangementStore;
        const part = (name: string, startTick: number) => ({ id: name, name, kind: 'section' as const, startTick });
        getState().setArrangement({ ...structuredClone(SONG), locations: [part('Verse', 0), part('Chorus 1', 3840), part('Bridge', 7680), part('Chorus 2', 11520)] });
        registerAll(sectionCommands(getState().arrangement!.locations));
        const ctx = buildPaletteCtx();
        const went = (words: string) => { commandNamed(words, ctx)!.run(ctx); return getState().currentTick(); };
        expect(['Go to the chorus.', 'back to the verse', 'chorus 2', 'chorus'].map(went)).toEqual([3840, 0, 11520, 3840]);
        // Nothing plays yet, so there is no "now".
        expect(fitting('chorus now').some(([, whole]) => whole)).toBe(false);
    });

    it('do to a part of the song what is said with its name', () => {
        const { getState } = useArrangementStore;
        const part = (name: string, startTick: number, endTick: number) => ({ id: name, name, kind: 'section' as const, startTick, endTick });
        getState().setArrangement({ ...structuredClone(SONG), locations: [part('Verse', 0, 3840), part('Chorus', 3840, 7680)] });
        registerAll([...songCommands(), ...sectionCommands(getState().arrangement!.locations)]);
        const ctx = buildPaletteCtx();
        const say = (words: string) => commandNamed(words, ctx)!.run(ctx);
        const parts = () => getState().arrangement!.locations!.filter(({ kind }) => kind === 'section').map(({ name, startTick }) => [name, startTick]);
        say('next section');
        expect(getState().currentTick()).toBe(3840);
        say('double the chorus');
        expect(parts()).toEqual([['Verse', 0], ['Chorus', 3840], ['Chorus', 7680]]);
        say('remove the verse');
        expect(parts()).toEqual([['Chorus', 0], ['Chorus', 3840]]);
        getState().undo();
        getState().undo();
        expect(parts()).toEqual([['Verse', 0], ['Chorus', 3840]]);
        say('loop the verse');
        expect([getState().currentTick(), getState().loopEnabled, getState().arrangement!.locations!.find(({ kind }) => kind === 'loop')?.endTick]).toEqual([0, true, 3840]);
    });

    it('leave one track alone, and bring all of them back', () => {
        const { getState } = useArrangementStore;
        getState().setArrangement(structuredClone(SONG));
        const say = (words: string) => {
            registerAll([...songCommands(), ...trackCommands(getState().arrangement!.tracks)]);
            commandNamed(words, buildPaletteCtx())!.run(buildPaletteCtx());
            return getState().arrangement!.tracks.map(({ mute, solo }) => `${mute ? 'm' : ''}${solo ? 's' : ''}`);
        };
        expect(say('only drums')).toEqual(['', 's']);
        // The one and not both.
        expect(say('just the bass')).toEqual(['s', '']);
        expect(say('drums off')).toEqual(['s', 'm']);
        expect(say('unmute everything')).toEqual(['', '']);
        getState().undo();
        expect(getState().arrangement!.tracks.map(({ mute, solo }) => [mute, solo])).toEqual([[undefined, true], [true, undefined]]);
    });

    it('turn a track up or down, and take it away, by its name', () => {
        const { getState } = useArrangementStore;
        getState().setArrangement(structuredClone(SONG));
        registerAll(trackCommands(getState().arrangement!.tracks));
        const ctx = buildPaletteCtx();
        // Chosen together or not, the one that is named is meant.
        useEditingContextStore.getState().setSelection('arrangement', { trackIds: ['bass', 'drums'] });
        for (const words of ['turn up the drums', 'drums louder', 'louder drums', 'turn down bass']) commandNamed(words, ctx)!.run(ctx);
        expect(getState().arrangement!.tracks.map(({ gainDb }) => gainDb)).toEqual([-3, 9]);
        commandNamed('delete track drums', ctx)!.run(ctx);
        expect(getState().arrangement!.tracks.map(({ name }) => name)).toEqual(['Bass']);
    });

    it('take a complaint as what helps against it', () => {
        const { getState } = useArrangementStore;
        getState().setArrangement({ ...structuredClone(SONG), tempoBpm: 120 });
        registerAll([...songCommands(), ...trackCommands(getState().arrangement!.tracks)]);
        const ctx = buildPaletteCtx();
        const does = (words: string) => commandNamed(words, ctx)?.title;
        for (const words of ['the drums are too loud', 'Drums too loud.', 'too much drums', 'the drums sound way too loud']) expect(does(words), words).toBe('Turn down Drums');
        for (const words of ['the bass is too quiet', 'not enough bass', 'can you give me more bass', 'I need more bass']) expect(does(words), words).toBe('Turn up Bass');
        expect(does("it's too slow")).toBe(does('faster'));
        expect(does('this is a bit too fast')).toBe(does('slower'));
        expect(does('too late')).toBeUndefined();
    });

    it('do to the chosen clips or notes what their tools do', () => {
        registerAll(songCommands());
        useArrangementStore.getState().setArrangement(structuredClone(SONG));
        const { setSelection } = useEditingContextStore.getState();
        const line = () => useArrangementStore.getState().arrangement!.sources!.line as { notes: Array<{ tick: number }> };
        expect(fitting('quantize')).toEqual([['Quantize', true]]);
        line().notes[1]!.tick = 1930;
        // Both clips play these notes: they are moved once.
        setSelection('arrangement', { clipIds: ['line-1', 'line-2'] });
        expect(fitting('delete')).toEqual([['Remove clip', true]]);
        fittingCommands('quantize', buildPaletteCtx())[0]!.action.run(buildPaletteCtx());
        expect(line().notes.map(({ tick }) => tick)).toEqual([0, 1920, 3840]);
        // Named with what it is done to, by any of its names.
        for (const words of ['cut clip', 'delete clip']) expect(commandNamed(words, buildPaletteCtx())).toBeDefined();
        // Both play the same notes here as well: they go up once.
        const pitches = () => (line() as unknown as { notes: Array<{ pitch: number }> }).notes.map(({ pitch }) => pitch);
        const before = pitches();
        expect(fitting('transpose').map(([title]) => title)).toEqual(['Semitone up', 'Semitone down', 'Octave up', 'Octave down']);
        commandNamed('octave up', buildPaletteCtx())!.run(buildPaletteCtx());
        expect(pitches()).toEqual(before.map((pitch) => pitch + 12));
        // Another key of a kit is another drum: it stays as it is.
        setSelection('arrangement', { clipIds: ['beat-1'] });
        expect(fitting('transpose')).toEqual([]);
        setSelection('arrangement', { noteIds: ['c'] });
        expect(fitting('duplicate')).toEqual([['Duplicate notes', true]]);
        useTrackLaneViewStore.getState().enterClip('bass', 'line-1');
        commandNamed('down an octave', buildPaletteCtx())!.run(buildPaletteCtx());
        expect(pitches().filter((pitch, i) => pitch === before[i]!)).toHaveLength(1);
    });

    it('play the notes of the song as a hand does: near their places, none before its clip, in one step', () => {
        registerAll(songCommands());
        useArrangementStore.getState().setArrangement(structuredClone(SONG));
        const notes = () => (useArrangementStore.getState().arrangement!.sources!.line as unknown as { notes: Array<{ tick: number; vel?: number }> }).notes;
        const [before, steps] = [notes(), useHistoryStore.getState().entries.length];
        commandNamed('humanize', buildPaletteCtx())!.run(buildPaletteCtx());
        const off = notes().map(({ tick }, i) => tick - before[i]!.tick);
        expect(notes()).not.toEqual(before);
        // 15 ms at 120 beats a minute, of 960 ticks each.
        expect(Math.max(...off.map(Math.abs))).toBeLessThanOrEqual((0.03 * SONG.ppq!));
        expect(Math.min(...notes().map(({ tick }) => tick))).toBeGreaterThanOrEqual(0);
        expect(useHistoryStore.getState().entries).toHaveLength(steps + 1);
    });

    it('make the notes of the song swing, and leave them there when asked twice', () => {
        registerAll(songCommands());
        const song = structuredClone(SONG);
        const at = song.ppq! / 2;
        const { notes } = song.sources!.line as unknown as { notes: Array<{ tick: number }> };
        notes.forEach((note, i) => { note.tick = i * at; });
        const { getState } = useArrangementStore;
        getState().setArrangement(song);
        const places = () => (getState().arrangement!.sources!.line as unknown as { notes: Array<{ tick: number }> }).notes.map(({ tick }) => tick);
        const say = (words: string) => commandNamed(words, buildPaletteCtx())!.run(buildPaletteCtx());
        say('swing');
        expect(places()).toEqual([0, at * 4 / 3, at * 2]);
        say('shuffle');
        expect(places()).toEqual([0, at * 4 / 3, at * 2]);
    });

    it('repeat the whole song from its next bar line, with nothing chosen, and go to where it ends', () => {
        registerAll(songCommands());
        expect(fitting('repeat').some(([title]) => title === 'Repeat the song')).toBe(false);
        const { getState } = useArrangementStore;
        const song = structuredClone(SONG);
        // It ends a beat into its last bar: the copy waits for the next one.
        song.tracks[0]!.clips.at(-1)!.lengthTick += song.ppq!;
        getState().setArrangement(song);
        const places = () => getState().arrangement!.tracks.map(({ clips }) => clips.map(({ startTick }) => startTick));
        const end = () => Math.max(...getState().arrangement!.tracks.flatMap(({ clips }) => clips.map((clip) => clip.startTick + clip.lengthTick)));
        const [before, endsAt, bar] = [places(), end(), song.ppq! * 4];
        const say = (words: string) => commandNamed(words, buildPaletteCtx())!.run(buildPaletteCtx());
        say('go to the end');
        expect(getState().currentTick()).toBe(endsAt);
        say('repeat');
        const by = Math.ceil(endsAt / bar) * bar;
        expect(places()).toEqual(before.map((track) => [...track, ...track.map((tick) => tick + by)]));
        // The copy is chosen now, and so "repeat" is about its clips.
        expect(fitting('repeat')).toEqual([['Duplicate clip', true]]);
        useHistoryStore.getState().undo();
        expect(places()).toEqual(before);
    });

    it('repeat a song with its odd bar, its tempos and what it moves', () => {
        registerAll(songCommands());
        const { getState } = useArrangementStore;
        const bar = SONG.ppq! * 4;
        const track = { ...SONG.tracks[0]!, clips: [{ ...SONG.tracks[0]!.clips[0]!, startTick: 0, lengthTick: bar }, { ...SONG.tracks[0]!.clips[0]!, id: 'odd', startTick: bar, lengthTick: bar / 2 }] };
        getState().setArrangement({ ...structuredClone(SONG), tracks: [track], meters: [{ tick: 0, beats: 4, unit: 4 }, { tick: bar, beats: 2, unit: 4 }], tempos: [{ tick: 0, bpm: 120 }, { tick: bar, bpm: 90 }] });
        commandNamed('repeat', buildPaletteCtx())!.run(buildPaletteCtx());
        const now = getState().arrangement!;
        expect(now.tracks[0]!.clips.map(({ startTick }) => startTick / bar)).toEqual([0, 1, 1.5, 2.5]);
        expect(now.meters!.map(({ tick, beats }) => [tick / bar, beats])).toEqual([[0, 4], [1, 2], [1.5, 4], [2.5, 2]]);
        expect(now.tempos!.filter(({ tick }) => tick === bar * 1.5).at(-1)).toMatchObject({ bpm: 120 });
        useHistoryStore.getState().undo();
        expect(getState().arrangement!.meters).toHaveLength(2);
    });

    it('mean the whole song where nothing is chosen, and the clip one is inside of', () => {
        registerAll(songCommands());
        const song = structuredClone(SONG);
        song.sources!.other = { ...structuredClone(song.sources!.line!), id: 'other' };
        song.tracks[0]!.clips[1]!.sourceId = 'other';
        const { getState } = useArrangementStore;
        getState().setArrangement(song);
        const firsts = () => ['line', 'other', 'beat'].map((id) => (getState().arrangement!.sources![id] as { notes: Array<{ pitch: number }> }).notes[0]!.pitch);
        const transpose = (words: string) => commandNamed(words, buildPaletteCtx())!.run(buildPaletteCtx());
        transpose('semitone up');
        expect(firsts()).toEqual([49, 49, 36]);
        useTrackLaneViewStore.getState().enterClip('bass', 'line-1');
        transpose('octave down');
        expect(firsts()).toEqual([37, 49, 36]);
        useTrackLaneViewStore.getState().leaveClip();
        // A recording has a key of its own and would stay in it.
        const sung = structuredClone(getState().arrangement!);
        sung.sources!.voice = { id: 'voice', kind: 'audio', name: 'Voice', assetId: 'a', frames: 960_000, sampleRate: 48_000, channels: 2 };
        sung.tracks[1]!.clips[0]!.sourceId = 'voice';
        getState().setArrangement(sung);
        expect(fitting('transpose')).toEqual([]);
    });

    it('are meant with the words that only point at something, too, once the rest is a whole name', () => {
        registerAll(trackCommands([{ ref: 'd', id: 'd', name: 'Drums', clips: [] }]));
        const ctx = buildPaletteCtx();
        expect(fitting('mute the drums')).toEqual([['Mute Drums', true]]);
        expect(commandNamed('Undo that, please.', ctx)?.title).toBe('Undo');
        expect(fitting('reverb it')).toEqual([['Add Reverb', true]]);
        // An ask that begins like a command stays an ask.
        expect(fitting('rec it')).toEqual([['Add Recorder', false]]);
        expect(fitting('the')).toEqual([]);
        // A name that has such a word in it is found by it.
        add('mine', 'My synth');
        expect(fitting('my synth')).toEqual([['My synth', true]]);
    });

    it('are found with a hyphen or without', () => {
        add('drums', 'Add Drums', { aka: ['hi hat'] });
        expect(fitting('Hi-hat')).toEqual([['Add Drums', true]]);
    });

    it('are not named by an add-on that would be taken out', () => {
        add('out', 'Take out ComfyUI', { keywords: ['comfyui'] });
        expect(fitting('comfyui')).toEqual([['Take out ComfyUI', false]]);
        for (const words of ['take', 'take out']) expect(fitting(words), words).toEqual([]);
        add('fx', 'Take out Effects', { keywords: ['echo', 'reverb'] });
        expect(fitting('echo')).toEqual([]);
        expect(fitting('take out com')).toEqual([['Take out ComfyUI', true]]);
    });

    it('are what can be added first, and what the app does after it', () => {
        add('log', 'Toggle DevLog');
        register({ id: 'delay', kind: 'audio.delay', title: 'Add Delay', group: 'Nodes', targets: ['global', 'canvasPoint'], run });
        expect(fitting('d').map(([title]) => title)).toEqual(['Add Delay', 'Toggle DevLog']);
        // One's own habit goes before that.
        pickCommand(fittingCommands('d', buildPaletteCtx())[1]!.action, buildPaletteCtx(), 'd');
        expect(fitting('d').map(([title]) => title)).toEqual(['Toggle DevLog', 'Add Delay']);
    });

    it('say the word they were found by where their name does not', () => {
        const delay = { id: 'delay', kind: 'audio.delay', title: 'Add Delay', group: 'Sound', aka: ['echo', 'tape'], keywords: ['node', 'audio.delay'], targets: ['global' as const], run };
        expect(['ech', 'tape', 'delay', 'del', 'node', 'audio.d'].map((words) => whyOf(words, delay))).toEqual(['echo', 'tape', undefined, undefined, undefined, undefined]);
    });

    it('are none for a sentence', () => {
        expect(fitting('put a reverb after this')).toEqual([]);
        expect(fitting(' ')).toEqual([]);
    });

    it('come with the one the person picks first', () => {
        const ctx = buildPaletteCtx();
        const recorder = fittingCommands('re', ctx).find(({ action }) => action.id === 'recorder')!.action;
        pickCommand(recorder, ctx, 're');
        expect(run).toHaveBeenCalledOnce();
        expect(fitting('re')[0]).toEqual(['Add Recorder', true]);
    });

    it('are what was taken for the same words before, also where it is not called so', () => {
        const ctx = buildPaletteCtx();
        const [undo] = fittingCommands('undo', ctx);
        pickCommand(fittingCommands('reverb', ctx)[0]!.action, ctx, 'Like in a  cave');
        expect(fittingCommands('like in a cave', ctx)).toMatchObject([{ action: { id: 'reverb' }, named: true, before: true }]);
        expect(fitting('like in a')).toEqual([]);
        // Once is not enough to stand before what has the name.
        pickCommand(undo!.action, ctx, 'reverb');
        expect(fitting('reverb').map(([title]) => title)).toEqual(['Add Reverb', 'Undo']);
        pickCommand(undo!.action, ctx, 'reverb');
        expect(fitting('reverb').map(([title]) => title)).toEqual(['Undo', 'Add Reverb']);
    });

    it('are the shelf while nothing is typed, always at the same places, and behind it what else the person adds', () => {
        const offer = (id: string, title: string, more: { surfaces?: Array<'palette' | 'menu'> } = {}) => register({ id, title, group: 'Nodes', targets: ['canvasPoint'], surfaces: ['palette', 'menu'], run, ...more });
        const ctx = buildMenuCtx({ point: { x: 0, y: 0 } });
        const first = () => firstCommands(ctx).map(({ action }) => action.title);
        expect(first()).toEqual([]);
        // Of an add-on that is not on.
        offer('node.add.core.audio.reverb', 'Add Reverb', { surfaces: ['palette'] });
        for (const name of ['Click', 'Delay', 'Limiter', 'Pan']) offer(`node.add.core.audio.${name.toLowerCase()}`, `Add ${name}`);
        offer('node.add.core.audio.gain', 'Add Gain', { surfaces: ['palette'] });
        offer('node.add.core.keys.in', 'Add Keys');
        expect(first()).toEqual(['Add Keys', 'Add Delay', 'Add Reverb', 'Add Click', 'Add Limiter', 'Add Pan']);
        for (const words of ['pan', 'gain', 'gain', 'delay']) pickCommand(fittingCommands(words, ctx)[0]!.action, ctx, words);
        expect(first()).toEqual(['Add Keys', 'Add Delay', 'Add Reverb', 'Add Gain', 'Add Pan', 'Add Click', 'Add Limiter']);
        // What was copied is what a hand comes back for.
        offer(PASTE, 'Paste');
        expect(first()[0]).toBe('Paste');
    });

    it('are what can play on a track, where one is asked for', () => {
        const offer = (kind: string, title: string, plays = false) => register({ id: `node.add.core.${kind}`, kind, title, group: 'Nodes', targets: ['global'], surfaces: ['palette', 'menu'], plays, run });
        offer('keys.in', 'Add Keys');
        offer('instrument.synth', 'Add Synth', true);
        offer('audio.in', 'Add Microphone');
        offer('audio.reverb', 'Add Reverb');
        offer('instrument.organ', 'Add Organ', true);
        const ctx = { ...buildPaletteCtx(), ownTrack: true };
        expect(firstCommands(ctx).map(({ action }) => action.title)).toEqual(['Add Synth', 'Add Microphone', 'Add Organ']);
        // By its name anything is found all the same.
        expect(fittingCommands('reverb', ctx)[0]!.action.title).toBe('Add Reverb');
    });

    it('ask for a track by name on that shelf', () => {
        registerAll(songCommands());
        const asked = vi.fn();
        const heard = (event: Event) => asked((event as CustomEvent).detail);
        window.addEventListener('openjammer:ask', heard);
        const ctx = buildPaletteCtx();
        pickCommand(commandNamed('new track', ctx)!, ctx, 'new track');
        window.removeEventListener('openjammer:ask', heard);
        expect(asked).toHaveBeenCalledWith({ track: true });
    });

    it('have what is on the shelf first where the words fit two', () => {
        for (const [id, title] of [['audio.recorder', 'Add Recorder'], ['audio.reverb', 'Add Reverb']] as const) register({ id: `node.add.core.${id}`, kind: id, title, group: 'Sound', targets: ['global'], run });
        expect(fitting('re').map(([title]) => title).slice(0, 2)).toEqual(['Add Reverb', 'Add Recorder']);
    });

    it('are run by saying the whole name, and only then', () => {
        const said = (words: string) => commandNamed(words, buildPaletteCtx())?.title;
        expect(['Undo.', 'undo', 'Add reverb!', 'Reverb'].map(said)).toEqual(['Undo', 'Undo', 'Add Reverb', 'Add Reverb']);
        expect(['Rev', 'Undo the reverb.', 'Room.', ''].map(said)).toEqual([undefined, undefined, undefined, undefined]);
    });
});

describe('a name with one slip of the finger', () => {
    it('still finds it, with a letter too many, too few or wrong, or two the wrong way round', () => {
        for (const words of ['revreb', 'reverbb', 'revrb', 'reverv', 'the revreb']) expect([words, fitting(words)]).toEqual([words, [['Add Reverb', true]]]);
        add('epiano', 'Add Electric piano');
        expect(fitting('electric paino')).toEqual([['Add Electric piano', true]]);
    });

    it('is not seen in a short word, behind another first letter, in a sentence, or in what fits already', () => {
        add('cello', 'Add Cello');
        add('gain', 'Add Gain');
        for (const words of ['hello', 'gian', 'make the revreb longer', 'rvreeb']) expect([words, fitting(words)]).toEqual([words, []]);
        expect(fitting('recorde')).toEqual([['Add Recorder', true]]);
    });
});

describe('the parts of the app, by the names people have for them', () => {
    const meant = (words: string) => commandNamed(words, buildPaletteCtx())?.title;
    const pick = (words: string) => pickCommand(commandNamed(words, buildPaletteCtx())!, buildPaletteCtx(), words);
    beforeEach(() => { registerAll(buildAppCommands()); });

    it('the library is where the sounds are', () => {
        for (const words of ['library', 'sounds', 'samples', 'my sounds', 'browser']) expect([words, meant(words)]).toEqual([words, 'Library']);
        useCoreLibraryPanel.setState({ open: false });
        pick('library');
        expect(useCoreLibraryPanel.getState().open).toBe(true);
    });

    it('the help answers to the question', () => {
        for (const words of ['help', 'What can I do?', 'how does this work']) expect([words, meant(words)]).toEqual([words, 'Help']);
        // Typed as said aloud.
        expect(fitting('What can I do?')).toEqual([['Help', true]]);
    });

    it('a keyboard is the card to play on, not the page of its shortcuts', () => {
        add('keys', 'Add Keys', { aka: ['keyboard'] });
        expect(meant('keyboard')).toBe('Add Keys');
    });

    it('a category of the settings opens at it', () => {
        const parts = ['settings', 'audio settings', 'keyboard shortcuts', 'updates', 'about'].map((words) => {
            useSettingsPanel.getState().close();
            pick(words);
            return useSettingsPanel.getState().asked?.category;
        });
        expect(parts).toEqual([undefined, 'sound', 'keys', 'app', 'app']);
        useSettingsPanel.getState().close();
    });
});

describe('soundsFor incremental ranking', () => {
    const row = (id: string, name: string, more: Partial<ShelfRow> = {}): ShelfRow => ({
        id,
        name,
        tags: [],
        groups: ['Vault'],
        keys: new Set(['vault']),
        found: `${name} ${more.found ?? ''}`.toLowerCase(),
        ...more,
    });

    it('ranks exact matches above earlier prefix matches and stays exact across incremental typing', () => {
        const rows: ShelfRow[] = [
            row('1', 'Warm Lead 1'),
            row('2', 'Warm Lead 2'),
            row('3', 'Warm Lead 3'),
            row('4', 'Warm Lead 4'),
            row('5', 'Warm'),
            row('6', 'Ambient Pad', { key: 'Cm' }),
            row('7', 'House Bass', { key: 'Am', bpm: 124 }),
            row('8', 'Warm Pad Deep'),
        ];
        const noop = () => {};
        // Exact match ("Warm") later in the array must still beat 4 earlier prefix matches when most=3.
        const warm = soundsFor('warm', rows, noop, false)!;
        expect(warm.things.slice(0, 3).map(({ action }) => action.title)).toEqual(['Warm', 'Warm Lead 1', 'Warm Lead 2']);

        // Multi-word incremental typing narrows cleanly across spaces and 2-char tails.
        expect(soundsFor('warm ', rows, noop, false)?.count).toBe(6);
        expect(soundsFor('warm p', rows, noop, false)?.count).toBe(1);
        expect(soundsFor('warm pa', rows, noop, false)?.count).toBe(1);
        expect(soundsFor('warm pad', rows, noop, false)?.things.map(({ action }) => action.title)).toEqual(['Warm Pad Deep']);

        // Typing a short musical key ("Am", "F♯") then extending must NOT drop text matches.
        expect(soundsFor('Am', rows, noop, false)?.things.map(({ action }) => action.title)).toEqual(['Ambient Pad']);
        expect(soundsFor('Amb', rows, noop, false)?.things.map(({ action }) => action.title)).toEqual(['Ambient Pad']);
        const sharpRows: ShelfRow[] = [row('s1', 'F♯minor Arp', { key: 'Cm' }), row('s2', 'Bell', { key: 'F#' })];
        expect(soundsFor('F♯', sharpRows, noop, false)?.things.map(({ action }) => action.title)).toEqual(['F♯minor Arp']);
        expect(soundsFor('F♯minor', sharpRows, noop, false)?.things.map(({ action }) => action.title)).toEqual(['F♯minor Arp']);
    });
});
