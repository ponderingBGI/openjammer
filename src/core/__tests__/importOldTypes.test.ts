/**
 * The five instrument types the old app had until 29 August 2026 (`piano`,
 * `cello`, `electricCello`, `violin`, `saxophone`), read onto the core.
 *
 * `fixtures/old/five-voices.workflow.json` was written by the old app's own
 * store and `exportWorkflow` at 8ed983e4, the last commit that had the types:
 * one of each, played by a keyboard's first row, into a speaker of its own.
 *
 * A song's graph holds no ports, only names in its wires. The sound output of
 * these nodes was called `Audio Out` in the first app and `Audio` in the last.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import kindsJson from './fixtures/kinds.json';
import { importOldProject } from '../importOld';
import { docFromLines, type CoreDoc, type Kind } from '../protocol';

const KINDS = new Map((kindsJson as unknown as Kind[]).map((kind) => [kind.id, kind]));
const FIVE = readFileSync(join(__dirname, 'fixtures/old/five-voices.workflow.json'), 'utf8');

/** Each type, what plays it and the semitones it was moved by. */
const VOICES = [
    { type: 'piano', kind: 'instrument.piano', transpose: undefined },
    { type: 'cello', kind: 'instrument.strings', transpose: '-12' },
    { type: 'electricCello', kind: 'instrument.strings', transpose: '-12' },
    { type: 'violin', kind: 'instrument.violin', transpose: '12' },
    { type: 'saxophone', kind: 'instrument.saxophone', transpose: undefined },
] as const;

/** Whether the sound of `from` reaches an `audio.out`, along the wires. */
function heard(patch: CoreDoc, from: string): boolean {
    const seen = new Set<string>();
    const queue = [from];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
        if (seen.has(id)) continue;
        seen.add(id);
        if (patch.nodes.get(id)?.kind === 'audio.out') return true;
        for (const [to, source] of patch.wires) if (source === `${id}.audio`) queue.push(to.slice(0, to.lastIndexOf('.')));
    }
    return false;
}

const songOf = (node: Record<string, unknown>, from: string) => ({
    version: '1.1.0',
    name: 'Song only',
    nodes: [],
    connections: [],
    arrangement: {
        name: 'A song', schemaVersion: 2, tempoBpm: 120, ppq: 960, timeSignature: [4, 4],
        graph: { nodes: [{ ref: 'v', ...node }, { ref: 'out', type: 'speaker' }], connections: [{ from, to: 'out' }] },
        tracks: [{ id: 't', name: 'T', ref: 'v', clips: [] }],
    },
});

describe('the five old instrument types', () => {
    it.each(VOICES)('$type on the canvas is its voice, with its notes and its sound', async ({ type, kind, transpose }) => {
        const file = JSON.parse(FIVE) as { nodes: Array<{ id: string; type: string }> };
        const old = file.nodes.find((node) => node.type === type)!;
        const made = await importOldProject(file, KINDS);
        expect(made.report.dropped).toEqual([]);
        const id = made.report.carried.find((carried) => carried.old === old.id)!.id;
        const patch = docFromLines(made.patch);
        expect(patch.nodes.get(id)?.kind).toBe(kind);
        expect(patch.nodes.get(id)?.sets.get('transpose')).toBe(transpose);
        expect(patch.wires.get(`${id}.notes`)).toBe('keys.row1');
        expect(heard(patch, id)).toBe(true);
    });

    for (const from of ['v', 'v:Audio Out', 'v:Audio']) {
        it.each(VOICES)(`$type in a song's graph, wired as "${from}", is its track's voice`, async ({ type, kind, transpose }) => {
            const made = await importOldProject(songOf({ type }, from), KINDS);
            expect(made.report.dropped).toEqual([]);
            expect(made.report.lost.filter((lost) => lost.where.includes('→'))).toEqual([]);
            const patch = docFromLines(made.patch);
            const id = made.report.song!.tracks[0]!.plays!;
            expect(patch.nodes.get(id)?.kind).toBe(kind);
            expect(patch.nodes.get(id)?.sets.get('transpose')).toBe(transpose);
            expect(patch.wires.get(`${id}.notes`)).toBe('t.notes');
            expect(heard(patch, id)).toBe(true);
        });
    }

    it('what a song said itself, its pitch and its chosen instrument, stays', async () => {
        const made = await importOldProject(songOf({ type: 'violin', data: { offsets: { 'input-1': 5 }, instrumentId: 'gm-flute' } }, 'v'), KINDS);
        const voice = docFromLines(made.patch).nodes.get(made.report.song!.tracks[0]!.plays!);
        expect(voice?.kind).toBe('instrument.flute');
        expect(voice?.sets.get('transpose')).toBe('5');
    });

    it('what a recording is written lower than it sounds comes with it, beside the pitch the song had', async () => {
        const made = await importOldProject(songOf({ type: 'instrument', data: { offsets: { 'input-1': -12 }, instrumentId: 'gm-glockenspiel' } }, 'v'), KINDS);
        const voice = docFromLines(made.patch).nodes.get(made.report.song!.tracks[0]!.plays!);
        expect([voice?.kind, voice?.sets.get('transpose')]).toEqual(['instrument.glockenspiel', '12']);
    });

    it('a song saved as version 1 carries them too', async () => {
        const file = songOf({ type: 'cello' }, 'v:Audio Out');
        const arrangement: Record<string, unknown> = { ...file.arrangement };
        delete arrangement.schemaVersion;
        const made = await importOldProject({ ...file, arrangement }, KINDS);
        expect(made.report.dropped).toEqual([]);
        expect(docFromLines(made.patch).nodes.get(made.report.song!.tracks[0]!.plays!)?.sets.get('transpose')).toBe('-12');
    });
});

it("reads the first week's `technical` ports and wires as control", async () => {
    const early = FIVE.replaceAll('"type":"control"', '"type":"technical"');
    expect(early).not.toBe(FIVE);
    const read = (text: string) => importOldProject(JSON.parse(text), KINDS);
    expect(await read(early)).toEqual(await read(FIVE));
});
