/** An effect on clips: a card on their track that is off, which the clips name. */

import { describe, expect, it } from 'vitest';
import { throughOn } from '../../song/through';
import type { Arrangement, ArrangementClip } from '../../song/types';
import { applyVerb, type Verb } from '../../song/verbs';
import { effectOnClips, effectsAlong, EffectsFollow, namesTaken, sameClipsAs } from '../clipEffects';
import { patchAfter } from '../joins';
import { docFromLines, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const track = (id: string, into: string) => [
    `node ${id} timeline.track`, `node ${id}-voice audio.voice`, `node ${id}-pan audio.pan`, `node ${id}-gain audio.gain`,
    `wire ${id}.notes -> ${id}-voice.notes`, `wire ${id}-voice.audio -> ${id}-pan.audio`, `wire ${id}.pan -> ${id}-pan.pan`,
    `wire ${id}-pan.audio -> ${id}-gain.audio`, `wire ${id}.level -> ${id}-gain.gain`, `wire ${id}-gain.audio -> ${into}`,
];
const PATCH = ['node mix audio.mix', 'node out audio.out', 'wire mix.audio -> out.audio', ...track('bass', 'mix.a'), ...track('keys', 'mix.b')];
const model = (...more: string[]) => ({ kinds, patch: docFromLines([...PATCH, ...more]), layout: docFromLines([]) });
const clip = (id: string, through?: string[]) => ({ id, sourceId: 's', startTick: 0, lengthTick: 960, ...(through ? { through } : {}) });
const SONG = {
    name: '', tempoBpm: 120, graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', name: 'S', kind: 'midi', lengthTick: 960, notes: [] } },
    tracks: [{ id: 'bass', ref: 'bass', clips: [clip('one'), clip('two', ['gone'])] }, { id: 'keys', ref: 'keys', clips: [clip('three')] }],
} as unknown as Arrangement;
const add = (ids: string[], kind = 'audio.delay') => effectOnClips(model(), new Set(), kind, undefined, SONG, ids);

describe('an effect on clips', () => {
    it('goes on their track, off, and each clip says that it goes through it', () => {
        const { lines, song } = add(['one'])!;
        expect(lines[0]).toBe('node delay audio.delay on=0');
        expect(lines).toContain('wire bass-gain.audio -> delay.audio');
        expect(song).toEqual(['song set one.through "delay"']);
        // Behind what a clip goes through already.
        expect(add(['one', 'two'])!.song).toEqual(['song set one.through "delay"', 'song set two.through "gone delay"']);
    });

    it('is one of its own for each track, under a name no clip has for another', () => {
        const { lines, song } = add(['two', 'three'], 'audio.reverb')!;
        expect(lines.filter((line) => line.startsWith('node '))).toHaveLength(2);
        expect(new Set(song.map((line) => /(\S+)"$/.exec(line)![1])).size).toBe(2);
        expect(namesTaken(SONG, new Set(['mine']))).toEqual(new Set(['mine', 'gone']));
        expect(add(['nowhere'])).toBeNull();
    });

    it('is for the same clips when it goes behind one of theirs, unless all of the track goes through that', () => {
        const song = { ...SONG, tracks: [{ ...SONG.tracks[0]!, clips: [clip('one', ['echo']), clip('two')] }] } as unknown as Arrangement;
        expect(sameClipsAs(model('node echo audio.delay on=0'), song, 'echo')).toEqual(['one']);
        expect(sameClipsAs(model('node echo audio.delay'), song, 'echo')).toEqual([]);
        expect(sameClipsAs(model(), song, undefined)).toEqual([]);
    });
});

describe('a clip that goes to another track', () => {
    const song = { ...SONG, tracks: [{ ...SONG.tracks[0]!, clips: [clip('one', ['verb']), clip('two', ['verb'])] }, SONG.tracks[1]!] } as unknown as Arrangement;
    const before = model('node verb audio.reverb on=0 mix=0.7', 'node lfo ctl.lfo', 'unwire mix.a', 'wire bass-gain.audio -> verb.audio', 'wire verb.audio -> mix.a', 'wire lfo.value -> verb.mix');
    const PLACE = { placeOf: () => undefined };
    /** The song and the patch, which follows it step by step as the page has it. */
    const follow = (from: Arrangement, patch = before) => {
        const effects = new EffectsFollow();
        let [now, at] = [from, patch];
        /** The patch without the lines that move cards. */
        const to = (next: Arrangement) => {
            const change = effectsAlong(now, next);
            const lines = effects.lines(at, change, PLACE);
            const was = at.patch;
            at = { ...at, patch: patchAfter(was, lines) };
            // The engine's undo of an edit, as the patch it leads back to.
            effects.done(change, undoLines(was, at.patch), at.patch.wires);
            now = next;
            return lines;
        };
        return {
            to,
            apply: (verb: Verb) => {
                const { next, inverse } = applyVerb(now, verb);
                to(next);
                return inverse;
            },
            edit: (...lines: string[]) => { at = { ...at, patch: patchAfter(at.patch, lines) }; },
            get song() { return now; },
            get patch() { return at.patch; },
            clip: (id: string) => now.tracks.flatMap(({ clips }) => clips).find((one) => one.id === id)!,
        };
    };
    const undoLines = (was: CoreDoc, is: CoreDoc) => [
        ...[...is.nodes.keys()].filter((id) => !was.nodes.has(id)).map((id) => `del ${id}`),
        ...[...was.nodes].filter(([id]) => !is.nodes.has(id)).map(([id, { kind, sets }]) => [`node ${id} ${kind}`, ...[...sets].map(([port, value]) => `${port}=${value}`)].join(' ')),
        ...[...was.wires].flatMap(([input, output]) => (is.wires.get(input) === output ? [] : [`unwire ${input}`, `wire ${output} -> ${input}`])),
    ];
    const move = (clipId: string, trackId: string): Verb => ({ kind: 'moveClip', clipId, startTick: 0, trackId });
    const paste = (one: ArrangementClip, id: string, from: string, trackId: string): Verb => ({ kind: 'addClip', trackId, clip: { ...one, id, startTick: 1920, ...(from !== trackId && { copiedThrough: one.through, through: throughOn(one.through, from, trackId) }) } });

    it('goes through an effect set and turned like its own there, and the one it leaves goes with the last clip', () => {
        const all = follow(song);
        const lines = all.to(applyVerb(song, move('one', 'keys')).next);
        expect(all.clip('one').through).toEqual(['verb_on_keys']);
        const { nodes, wires } = all.patch;
        expect(nodes.has('verb')).toBe(true);
        expect([...nodes.get('verb_on_keys')!.sets]).toEqual([...nodes.get('verb')!.sets]);
        expect(wires.get('verb_on_keys.audio')).toBe('keys-gain.audio');
        expect(wires.get('verb_on_keys.mix')).toBe('lfo.value');
        const input = [...wires].find(([, from]) => from === 'verb_on_keys.audio')![0];
        expect(lines).toContain(`unwire ${input}`);
        expect(lines.indexOf(`unwire ${input}`)).toBe(lines.indexOf(`wire verb_on_keys.audio -> ${input}`) - 1);

        const more = all.to(applyVerb(all.song, move('two', 'keys')).next);
        expect(all.patch.nodes.has('verb')).toBe(false);
        expect(all.patch.wires.get('mix.a')).toBe('bass-gain.audio');
        expect(more.filter((line) => line.startsWith('node '))).toEqual([]);
    });

    it('has its own effect back on the way back, and leaves nothing behind', () => {
        const all = follow(song);
        all.apply(all.apply(move('one', 'keys')));
        expect(all.clip('one').through).toEqual(['verb']);
        expect(new Set(all.patch.nodes.keys())).toEqual(new Set(before.patch.nodes.keys()));
        expect(new Map(all.patch.wires)).toEqual(new Map(before.patch.wires));
    });

    it('leaves an effect alone that all of its track goes through, and one of a clip that is deleted', () => {
        const all = follow(song, { ...before, patch: patchAfter(before.patch, ['set verb.on 1']) });
        all.apply(move('one', 'keys'));
        all.apply(move('two', 'keys'));
        expect(all.patch.nodes.has('verb')).toBe(true);
        const gone = ['one', 'two'].reduce((now, clipId) => applyVerb(now, { kind: 'removeClip', clipId }).next, song);
        expect(effectsAlong(song, gone)).toEqual({ come: [], go: [] });
    });

    const alone = { ...song, tracks: [{ ...song.tracks[0]!, clips: [clip('one', ['verb'])] }, song.tracks[1]!] } as unknown as Arrangement;

    it('keeps its effect when what was copied before is pasted where it came from', () => {
        const all = follow(alone);
        const copy = all.clip('one');
        all.apply(move('one', 'keys'));
        all.edit('set verb_on_keys.mix 0.2');
        all.apply(paste(copy, 'pasted', 'bass', 'bass'));
        expect(all.patch.nodes.get('verb_on_keys')!.sets.get('mix')).toBe('0.2');
        expect(all.patch.nodes.get('verb')!.sets.get('on')).toBe('0');
        expect(all.patch.wires.get('verb.audio')).toBe('bass-gain.audio');
    });

    it('takes its effect along when it is cut and pasted, and an undo of the cut has it back', () => {
        const all = follow(alone);
        all.apply(move('one', 'keys'));
        all.edit('set verb_on_keys.mix 0.2');
        const cut = all.clip('one');
        const back = all.apply({ kind: 'removeClip', clipId: 'one' });
        expect(all.patch.nodes.has('verb_on_keys')).toBe(false);
        const unpaste = all.apply(paste(cut, 'pasted', 'keys', 'bass'));
        expect(all.clip('pasted').through).toEqual(['verb_on_bass']);
        expect(all.patch.nodes.get('verb_on_bass')!.sets.get('mix')).toBe('0.2');
        all.apply(unpaste);
        expect(all.patch.nodes.has('verb_on_bass')).toBe(false);
        // Also when a cable changed meanwhile.
        all.edit('node other audio.reverb');
        all.apply(back);
        expect(all.patch.nodes.get('verb_on_keys')!.sets.get('mix')).toBe('0.2');
        expect(all.patch.wires.get('verb_on_keys.audio')).toBe('keys-gain.audio');
    });

    it('is set like the one of the clip that was copied, not like another made after the same', () => {
        const all = follow({ ...song, tracks: [...song.tracks, { ...song.tracks[1]!, id: 'third', ref: 'third', clips: [] }] } as unknown as Arrangement, { ...before, patch: patchAfter(before.patch, ['node third timeline.track', 'node third-pan audio.pan', 'node third-gain audio.gain', 'node tone audio.poly', 'wire third.pan -> third-pan.pan', 'wire third.level -> third-gain.gain', 'wire tone.audio -> third-pan.audio', 'wire third-pan.audio -> third-gain.audio', 'node mix2 audio.mix', 'wire third-gain.audio -> mix2.a']) });
        all.apply(move('one', 'keys'));
        all.edit('set verb_on_keys.mix 0.2');
        all.apply(paste(all.clip('one'), 'pasted', 'keys', 'third'));
        expect(all.patch.nodes.get('verb_on_third')!.sets.get('mix')).toBe('0.2');
        expect(all.patch.nodes.get('verb')!.sets.get('mix')).toBe('0.7');
    });

    it('has its effect kept where its new track can take none', () => {
        const all = follow(alone, { ...before, patch: patchAfter(before.patch, ['del keys']) });
        all.apply(move('one', 'keys'));
        expect(all.patch.nodes.has('verb')).toBe(true);
        all.apply(move('one', 'bass'));
        expect(all.patch.nodes.get('verb_on_bass')!.sets.get('mix')).toBe('0.7');
    });

    it('has its effect back with a track that was deleted', () => {
        const all = follow(alone);
        all.apply(move('one', 'keys'));
        all.edit('set verb_on_keys.mix 0.2');
        const back = all.apply({ kind: 'removeTrack', trackId: 'keys' });
        expect(all.patch.nodes.has('verb_on_keys')).toBe(false);
        // Another cable is there meanwhile, so the patch is not as the effect left it.
        all.edit('node other audio.reverb', 'wire bass-gain.audio -> other.audio');
        all.apply(back);
        expect(all.patch.nodes.get('verb_on_keys')!.sets.get('mix')).toBe('0.2');
        expect(all.patch.wires.get('verb_on_keys.audio')).toBe('keys-gain.audio');
    });

    it('goes through two effects in the order it had them', () => {
        const all = follow({ ...alone, tracks: [{ ...song.tracks[0]!, clips: [clip('one', ['echo', 'verb'])] }, song.tracks[1]!] } as unknown as Arrangement, { ...before, patch: patchAfter(before.patch, ['node echo audio.delay on=0', 'unwire verb.audio', 'wire bass-gain.audio -> echo.audio', 'wire echo.audio -> verb.audio']) });
        all.apply(move('one', 'keys'));
        expect(all.patch.wires.get('echo_on_keys.audio')).toBe('keys-gain.audio');
        expect(all.patch.wires.get('verb_on_keys.audio')).toBe('echo_on_keys.audio');
        expect(all.patch.nodes.has('echo') || all.patch.nodes.has('verb')).toBe(false);
    });

    it('leaves the name its effects were made after to them', () => {
        const all = follow(alone);
        all.apply(move('one', 'keys'));
        expect(namesTaken(all.song, new Set())).toEqual(new Set(['verb_on_keys', 'verb']));
    });
});
