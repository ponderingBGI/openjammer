import { describe, expect, it } from 'vitest';
import fixture from './fixtures/arrangement-v1.json';
import { arrangementForExport, readArrangement } from '../project';
import kindsJson from '../../core/__tests__/fixtures/kinds.json';
import { importOldProject } from '../../core/importOld';
import { docFromLines, type Kind } from '../../core/protocol';

describe('arrangement project schema v2 migration', () => {
    it('migrates a real v1 fixture losslessly and reaches a fixed point', () => {
        const migrated = readArrangement(fixture)!;
        expect(migrated.schemaVersion).toBe(2);
        expect(migrated.idCounter).toBe(1);
        expect(migrated.locations).toEqual([
            { id: 's0', name: 'Intro', kind: 'section', startTick: 0 },
            { id: 's1', name: 'Verse', kind: 'section', startTick: 7680 },
        ]);
        const clip = migrated.tracks[0]!.clips[0]!;
        expect(clip).toEqual({ id: 'clip-old', sourceId: 'src:midi:m0', startTick: 960, lengthTick: 3840 });
        const source = migrated.sources!['src:midi:m0']!;
        expect(source.kind).toBe('midi');
        if (source.kind === 'midi') expect(source.notes.map(({ id: _id, ...note }) => note)).toEqual(fixture.tracks[0]!.clips[0]!.notes.map(({ id: _id, ...note }) => note));

        const persisted = JSON.parse(JSON.stringify(arrangementForExport(migrated)));
        expect(readArrangement(persisted)).toEqual(migrated);
        expect(readArrangement(readArrangement(persisted))).toEqual(migrated);
    });

    describe('generic port names retired by the In/Out vocabulary', () => {
        // A song saved before the rename persisted its wires by port NAME in its
        // own graph. The canvas migration never sees that graph, so the loader
        // has to bring it to the current names or lowering throws.
        const saved = (version: 1 | 2) => ({
            name: 'saved before the rename',
            tempoBpm: 120,
            ppq: 960,
            ...(version === 2 ? { schemaVersion: 2 } : {}),
            graph: {
                nodes: [
                    { ref: 'keys', type: 'keys' },
                    { ref: 'fx', type: 'effect', data: { effectType: 'reverb' } },
                    { ref: 'spk', type: 'speaker' },
                ],
                connections: [
                    { from: 'keys:Output', to: 'fx:Audio In' },
                    { from: 'fx:Audio Out', to: 'spk:Audio In' },
                ],
            },
            tracks: [],
        });

        it.each([1, 2] as const)('reads a v%i song wired with the old names, and the importer keeps its wires', async (version) => {
            const arrangement = readArrangement(saved(version))!;
            expect(arrangement.graph.connections).toEqual([
                { from: 'keys:Out', to: 'fx:In' },
                { from: 'fx:Out', to: 'spk:In' },
            ]);
            const kinds = new Map((kindsJson as unknown as Kind[]).map((kind) => [kind.id, kind]));
            const made = await importOldProject({ version: '1.1.0', name: 'Old', nodes: [], connections: [], arrangement: saved(version) }, kinds);
            expect(made.report.lost).toEqual([]);
            const id = (type: string) => made.report.carried.find((c) => c.type === type)!.id;
            expect(docFromLines(made.patch).wires.get(`${id('effect')}.audio`)).toBe(`${id('keys')}.audio`);
        });

        it('leaves current names, bare refs, real port names and unknown nodes alone', () => {
            const blob = {
                ...saved(2),
                graph: {
                    nodes: [
                        { ref: 'keys', type: 'keys' },
                        { ref: 'spk', type: 'speaker' },
                    ],
                    connections: [
                        { from: 'keys:Out', to: 'spk' },
                        { from: 'keys', to: 'keys:Pedal' },
                        { from: 'ghost:Output', to: 'spk:In' },
                    ],
                },
            };
            expect(readArrangement(blob)!.graph.connections).toEqual(blob.graph.connections);
        });
    });
});
