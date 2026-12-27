import { describe, expect, test } from 'bun:test';
import {
    formatAgentMarkdown,
    makeSyntheticHugeSong,
    parsePositiveInt,
    parsePositiveIntList as parseAgentInts,
    parseRequiredPath as parseAgentPath,
    runAgentBench,
} from '../agent-song-bench';
import {
    formatLibraryMarkdown,
    makeSyntheticFolders,
    makeSyntheticMeaningTable,
    parsePositiveIntList as parseLibraryInts,
    parseRequiredPath as parseLibraryPath,
    runLibraryBench,
} from '../library-search-bench';

describe('library-search-bench', () => {
    test('generates deterministic folders and meaning table and produces valid scorecard', async () => {
        const a = makeSyntheticFolders(50);
        const b = makeSyntheticFolders(50);
        expect(a[0]!.sounds[0]!.path).toBe(b[0]!.sounds[0]!.path);
        expect(a[0]!.sounds[49]!.path).toBe(b[0]!.sounds[49]!.path);

        const table = makeSyntheticMeaningTable(100);
        expect(table.dims).toBe(128);
        expect(table.pieces.size).toBeGreaterThan(100);

        const report = await runLibraryBench({ sizes: [200], searchIters: 5, semanticIters: 2 });
        expect(report.schema).toBe('openjammer.perf.library.v1');
        expect(report.scenarios).toHaveLength(1);
        expect(report.scenarios[0]!.items).toBe(200);
        expect(report.metrics.length).toBeGreaterThan(5);
        expect(formatLibraryMarkdown(report)).toContain('| 200 |');
    });

    test('rejects invalid CLI size lists and bare --json flags', () => {
        expect(parseLibraryInts('100, 500', '--sizes')).toEqual([100, 500]);
        expect(() => parseLibraryInts('foo', '--sizes')).toThrow();
        expect(() => parseLibraryInts('0', '--sizes')).toThrow();
        expect(() => parseLibraryInts('-5', '--sizes')).toThrow();
        expect(() => parseLibraryInts('', '--sizes')).toThrow();
        expect(parseLibraryPath('/tmp/out.json', '--json')).toBe('/tmp/out.json');
        expect(() => parseLibraryPath(undefined, '--json')).toThrow();
        expect(() => parseLibraryPath('--quick', '--json')).toThrow();
    });
});

describe('agent-song-bench', () => {
    test('generates deterministic multi-track song and measures look/edit/wrong scorecard', async () => {
        const { lines, song } = makeSyntheticHugeSong(8, 16);
        expect(song.tracks).toHaveLength(8);
        expect(lines.some((l) => l.includes('node out audio.out'))).toBe(true);

        const report = await runAgentBench({ tracks: [8], notesPerTrack: 16 });
        expect(report.schema).toBe('openjammer.perf.agent.v1');
        expect(report.scenarios).toHaveLength(1);
        const s = report.scenarios[0]!;
        expect(s.total_notes).toBe(128);
        expect(s.planMusic_ok).toBe(true);
        expect(s.printPatch_est_tokens).toBeGreaterThan(0);
        expect(s.printMusic_all_est_tokens).toBeGreaterThan(0);
        expect(formatAgentMarkdown(report)).toContain('| 8 |');
    });

    test('represents skipped printMusic_all as null and renders skipped in Markdown', async () => {
        const report = await runAgentBench({ tracks: [8], notesPerTrack: 16, skipFullPrintOverTracks: 4 });
        const s = report.scenarios[0]!;
        expect(s.printMusic_all_ms).toBeNull();
        expect(s.printMusic_all_kb).toBeNull();
        expect(s.printMusic_all_est_tokens).toBeNull();
        expect(report.metrics.some((m) => m.metric.startsWith('printMusic_all'))).toBe(false);
        expect(formatAgentMarkdown(report)).toContain('| skipped |');
    });

    test('rejects invalid CLI track counts, notes-per-track, and bare --json flags', () => {
        expect(parseAgentInts('10,100', '--tracks')).toEqual([10, 100]);
        expect(parsePositiveInt('64', '--notes-per-track')).toBe(64);
        expect(() => parseAgentInts('abc', '--tracks')).toThrow();
        expect(() => parsePositiveInt('0', '--notes-per-track')).toThrow();
        expect(() => parsePositiveInt('3.5', '--notes-per-track')).toThrow();
        expect(parseAgentPath('/tmp/agent.json', '--json')).toBe('/tmp/agent.json');
        expect(() => parseAgentPath(undefined, '--json')).toThrow();
        expect(() => parseAgentPath('--quick', '--json')).toThrow();
    });
});
