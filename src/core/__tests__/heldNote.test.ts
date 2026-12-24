/**
 * A held note goes on while the patch around it is changed: line by line there
 * is a way from the instrument to the speaker. Only between an `unwire` and
 * the `wire` right after it there is none, and those two are asked for at once
 * (`CoreSession.edit`).
 */

import { describe, expect, it } from 'vitest';
import type { Arrangement } from '../../song/types';
import { trackPatchLines, untrackLines } from '../coreSong';
import { patchAfter, tidyLines } from '../joins';
import { closedLines } from '../passes';
import { joinLines } from '../playsAtOnce';
import { connectLines, deleteLines } from '../projection';
import { docFromLines, splitRef, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: CoreDoc) => ({ kinds: KINDS, patch, layout: docFromLines([]) });

/** Whether `node` is on the way into the speaker. */
function heard(patch: CoreDoc, node: string): boolean {
    const seen = new Set<string>();
    const into = (at: string): boolean => {
        if (at === node) return true;
        if (seen.has(at)) return false;
        seen.add(at);
        return [...patch.wires].some(([to, from]) => splitRef(to)[0] === at && /\.(audio|stereo)$/.test(from) && into(splitRef(from)[0]));
    };
    return into('out');
}

/** The lines after which `node` is not heard. */
function holes(patch: CoreDoc, lines: readonly string[], node = 'synth'): string[] {
    expect(lines.length).toBeGreaterThan(1);
    return lines.filter((line, at) => {
        const input = /^unwire (\S+)$/.exec(line)?.[1];
        return !(input && lines[at + 1]?.endsWith(` -> ${input}`)) && !heard(patchAfter(patch, lines.slice(0, at + 1)), node);
    });
}

const PLAYED = docFromLines([
    'node keys keys.in', 'node synth audio.poly', 'node echo audio.delay', 'node out audio.out',
    'wire keys.notes -> synth.notes', 'wire synth.audio -> echo.audio', 'wire echo.audio -> out.audio',
]);
const DRUMS = patchAfter(PLAYED, ['node drums audio.drums']);
const TWO = patchAfter(DRUMS, connectLines(model(DRUMS), 'drums.audio', 'out.audio'));
const song = (ref: string): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [{ id: 't1', ref, clips: [] }],
});

describe('a held note goes on', () => {
    it('when a second sound comes in beside it', () => {
        expect(holes(DRUMS, connectLines(model(DRUMS), 'drums.audio', 'out.audio'))).toEqual([]);
    });

    it('when an effect goes in behind it, or an instrument takes the keyboard over', () => {
        for (const kind of ['audio.reverb', 'audio.duck', 'audio.voice', 'audio.drums']) {
            for (const start of [PLAYED, TWO]) {
                const patch = patchAfter(start, [`node new ${kind}`]);
                expect(holes(patch, joinLines(model(patch), new Set(), 'new')), kind).toEqual([]);
            }
        }
    });

    it('when an effect goes in behind one of two sounds', () => {
        const patch = patchAfter(TWO, ['node wide audio.width', 'wire echo.audio -> wide.audio']);
        const lines = connectLines(model(patch), 'wide.audio', 'out.audio');
        for (const node of ['synth', 'drums']) expect(holes(patch, lines, node), node).toEqual([]);
    });

    it('when its effect goes, or the sound beside it', () => {
        expect(holes(PLAYED, [...closedLines(model(PLAYED), new Set(['echo'])), ...deleteLines(model(PLAYED), ['echo'])])).toEqual([]);
        const gone = deleteLines(model(TWO), ['drums']);
        expect(holes(TWO, [...gone, ...tidyLines(TWO, gone)])).toEqual([]);
    });

    it('when its track comes, and when it goes', () => {
        const { lines } = trackPatchLines(song('synth'), PLAYED, new Set(), undefined, KINDS);
        expect(holes(PLAYED, lines)).toEqual([]);
        const tracked = patchAfter(PLAYED, lines);
        expect(holes(tracked, untrackLines(tracked, 't1'))).toEqual([]);
    });

    it('for a voice at a microphone too, when it gets a track', () => {
        const sung = docFromLines(['node mic audio.in', 'node out audio.out', 'wire mic.audio -> out.audio']);
        expect(holes(sung, trackPatchLines(song('mic'), sung, new Set(), undefined, KINDS).lines, 'mic')).toEqual([]);
    });
});
