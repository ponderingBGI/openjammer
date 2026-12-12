/**
 * The routes of an import's old Speakers, asked for after its ops: one the
 * engine refuses is in the report, under Refused; one it cannot take because
 * nothing is played is left out, as planned, and not said.
 */
import { describe, expect, it } from 'vitest';
import { applyImport, type ReadyImport } from '../coreImport';
import type { CoreImport } from '../importOld';

const READY: ReadyImport = { song: [], soundsFirst: false, refused: [], lost: [], soundsLeft: 0 };

function made(routes: string[]): CoreImport {
    return {
        patch: ['node out2 audio.out', 'node cue audio.out'], layout: [], groups: [], song: [], blobs: [], routes,
        report: { name: 'Cue', format: 'workflow', version: '1.0.0', carried: [{ old: 's1', type: 'speaker', id: 'out2', kind: 'audio.out' }, { old: 's2', type: 'speaker', id: 'cue', kind: 'audio.out' }], groups: [], dropped: [], lost: [], added: [], folded: 0, merged: 0, refused: [] },
    } as unknown as CoreImport;
}

/** A served patch that takes every op, and answers each route as `answer` says. */
function binding(answer: (line: string) => string | null) {
    const asked: string[] = [];
    const session = {
        request: async (line: string) => {
            asked.push(line);
            const why = answer(line);
            return why === null ? { ok: true, gone: false, lines: [], reasons: [] } : { ok: false, gone: false, lines: [], reasons: [why] };
        },
        missingBlobs: async () => [],
    };
    return { asked, binding: { session, applyEach: async () => [] } as never };
}

describe('the routes of an import', () => {
    it('says a route the engine refused, and leaves out one it cannot take for nothing is played', async () => {
        const gone = '"Headphones" is not an output the engine listed: ask devices, and name one as it is listed';
        const { asked, binding: served } = binding((line) => (line.includes('out2') ? gone : null));
        const report = await applyImport(served, made(['audio route out2 "Headphones"', 'audio route cue "Cue Box"']), READY);
        expect(asked).toEqual(['audio route out2 "Headphones"', 'audio route cue "Cue Box"']);
        expect(report.refused).toEqual([{ line: 'audio route out2 "Headphones"', why: gone }]);
        expect(report.carried.map((c) => c.id)).toEqual(['out2', 'cue']);

        const unplayed = binding(() => 'nothing is played: serve the patch with --play or --device to choose where');
        const quiet = await applyImport(unplayed.binding, made(['audio route out2 "Headphones"']), READY);
        expect(quiet.refused).toEqual([]);
    });
});
