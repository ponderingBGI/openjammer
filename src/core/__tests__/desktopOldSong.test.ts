/**
 * An old desktop user's first launch on the core: the old engine's last canvas
 * comes into the empty default project once, by itself; anywhere else it is
 * offered, and nothing moves under their hands. The old data is only read.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../coreGraph';
import { carryOldSongOnDesktop, importOldSongOnDesktop, type DesktopOldSongParts } from '../desktopOldSong';
import { useDesktopOldSong } from '../desktopOldSongStore';
import { oldSong } from '../web/webImportOld';
import type { ImportReport } from '../importOld';

const DEFAULT = '/home/a/Documents/OpenJammer/Untitled/Untitled.oj';
const OLD = {
    'openjammer-graph-v2': JSON.stringify({ state: { nodes: [['k1', { id: 'k1', type: 'keyboard', position: { x: 0, y: 0 }, data: {} }]], connections: [] } }),
};

function binding(nodes = 0, songNodes = 0, status = 'live'): CoreGraphBinding {
    const doc = (n: number) => ({ nodes: new Map(Array.from({ length: n }, (_, i) => [`n${i}`, {}])), wires: new Map() });
    return {
        session: { loadSong: async () => doc(songNodes), song: doc(0), status },
        model: () => ({ patch: doc(nodes) }),
    } as unknown as CoreGraphBinding;
}

const REPORT = { name: 'Old song', dropped: [], lost: [], refused: [] } as unknown as ImportReport;
/** An import the engine was lost in the middle of: what was left is refused as gone (`coreGraph`'s `editEach`). */
const CUT = { ...REPORT, refused: [{ line: 'node k1 keys', why: 'the connection to the engine went away' }] } as unknown as ImportReport;
/** Refused for what it is, not for a lost engine: that import is done. */
const UNSUPPORTED = { ...REPORT, refused: [{ line: 'node k1 odd', why: 'unknown kind odd' }] } as unknown as ImportReport;

function parts(store: Record<string, string>, over: Partial<DesktopOldSongParts> = {}) {
    const get = (key: string) => store[key] ?? null;
    const made: DesktopOldSongParts = {
        waiting: () => get('openjammer:core-web-imported') === null && oldSong(get) !== null,
        song: () => oldSong(get),
        canMark: () => true,
        mark: () => {
            store['openjammer:core-web-imported'] = '1';
            return true;
        },
        defaultPatch: async () => DEFAULT,
        importInto: vi.fn(async () => REPORT),
        report: vi.fn(),
        ...over,
    };
    return made;
}

afterEach(() => useDesktopOldSong.setState({ waiting: false }));

describe('the old desktop song on the core', () => {
    it('comes into the empty default project by itself, once, and the old data stays', async () => {
        const store: Record<string, string> = { ...OLD };
        const p = parts(store);
        expect(await carryOldSongOnDesktop(binding(), DEFAULT, p)).toBe('imported');
        expect(p.importInto).toHaveBeenCalledTimes(1);
        expect(p.importInto).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ graph: expect.objectContaining({ nodes: [expect.objectContaining({ id: 'k1' })] }) }));
        // Shown only when something did not come: the song on the canvas says it came.
        expect(p.report).toHaveBeenCalledWith(REPORT, false);
        expect(useDesktopOldSong.getState().waiting).toBe(false);
        expect(store['openjammer-graph-v2']).toBe(OLD['openjammer-graph-v2']);
        // The next launch brings nothing again.
        expect(await carryOldSongOnDesktop(binding(), DEFAULT, p)).toBe('none');
        expect(p.importInto).toHaveBeenCalledTimes(1);
    });

    it('is offered, not imported, into another project or one with something in it', async () => {
        for (const [served, b] of [['/music/set/set.oj', binding()], [DEFAULT, binding(2)], [DEFAULT, binding(0, 1)], [undefined, binding()]] as const) {
            const p = parts({ ...OLD });
            expect(await carryOldSongOnDesktop(b, served, p)).toBe('offered');
            expect(p.importInto).not.toHaveBeenCalled();
            expect(useDesktopOldSong.getState().waiting).toBe(true);
            useDesktopOldSong.setState({ waiting: false });
        }
    });

    it('is offered when the app cannot keep that it came, or the import failed', async () => {
        const full = parts({ ...OLD }, { canMark: () => false });
        expect(await carryOldSongOnDesktop(binding(), DEFAULT, full)).toBe('offered');
        expect(full.importInto).not.toHaveBeenCalled();
        const store: Record<string, string> = { ...OLD };
        const failing = parts(store, { importInto: vi.fn(async () => Promise.reject(new Error('engine gone'))) });
        expect(await carryOldSongOnDesktop(binding(), DEFAULT, failing)).toBe('offered');
        expect(store['openjammer:core-web-imported']).toBeUndefined();
    });

    it('does nothing without an old song', async () => {
        const p = parts({});
        expect(await carryOldSongOnDesktop(binding(), DEFAULT, p)).toBe('none');
        expect(useDesktopOldSong.getState().waiting).toBe(false);
    });

    it('Import Old Song brings it in beside what is there, says what came, and stops offering it', async () => {
        const store: Record<string, string> = { ...OLD };
        const p = parts(store);
        useDesktopOldSong.setState({ waiting: true });
        expect(await importOldSongOnDesktop(binding(3), p)).toBe(REPORT);
        expect(p.report).toHaveBeenCalledWith(REPORT, true);
        expect(useDesktopOldSong.getState().waiting).toBe(false);
        expect(store['openjammer:core-web-imported']).toBeDefined();
    });

    it('stays offered when the engine went away during the import by itself, and is not brought in again over the half', async () => {
        for (const [report, status] of [[CUT, 'live'], [REPORT, 'retrying']] as const) {
            const store: Record<string, string> = { ...OLD };
            const p = parts(store, { importInto: vi.fn(async () => report) });
            expect(await carryOldSongOnDesktop(binding(0, 0, status), DEFAULT, p)).toBe('offered');
            expect(store['openjammer:core-web-imported']).toBeUndefined();
            expect(useDesktopOldSong.getState().waiting).toBe(true);
            // What came and what did not is said.
            expect(p.report).toHaveBeenCalledWith(report, true);
            // The next start: the default project holds the half that came, so it is offered, not imported again.
            expect(await carryOldSongOnDesktop(binding(1), DEFAULT, p)).toBe('offered');
            expect(p.importInto).toHaveBeenCalledTimes(1);
            useDesktopOldSong.setState({ waiting: false });
        }
    });

    it('is done when the engine only refused what it does not know', async () => {
        const store: Record<string, string> = { ...OLD };
        const p = parts(store, { importInto: vi.fn(async () => UNSUPPORTED) });
        expect(await carryOldSongOnDesktop(binding(), DEFAULT, p)).toBe('imported');
        expect(store['openjammer:core-web-imported']).toBe('1');
        expect(p.report).toHaveBeenCalledWith(UNSUPPORTED, false);
    });

    it('Import Old Song keeps it offered when the engine went away during it, and stops offering it once it came', async () => {
        for (const [report, status] of [[CUT, 'live'], [REPORT, 'closed']] as const) {
            const store: Record<string, string> = { ...OLD };
            const p = parts(store, { importInto: vi.fn(async () => report) });
            useDesktopOldSong.setState({ waiting: true });
            expect(await importOldSongOnDesktop(binding(3, 0, status), p)).toBe(report);
            expect(p.report).toHaveBeenCalledWith(report, true);
            expect(store['openjammer:core-web-imported']).toBeUndefined();
            expect(useDesktopOldSong.getState().waiting).toBe(true);
        }
        const store: Record<string, string> = { ...OLD };
        const p = parts(store, { importInto: vi.fn(async () => UNSUPPORTED) });
        expect(await importOldSongOnDesktop(binding(3), p)).toBe(UNSUPPORTED);
        expect(store['openjammer:core-web-imported']).toBe('1');
        expect(useDesktopOldSong.getState().waiting).toBe(false);
    });
});
