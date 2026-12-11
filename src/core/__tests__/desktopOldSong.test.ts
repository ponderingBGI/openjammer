/**
 * An old desktop user's first launch on the core: the old engine's last canvas
 * comes into the empty default project once, by itself; anywhere else it is
 * offered, and nothing moves under their hands. The old data is only read.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../coreGraph';
import { carryOldSongOnDesktop, carryOldSongWhenLive, importOldSongOnDesktop, type DesktopOldSongParts } from '../desktopOldSong';
import { useDesktopOldSong } from '../desktopOldSongStore';
import { oldSong } from '../web/webImportOld';
import type { ImportReport } from '../importOld';

// The engine never comes in time.
vi.mock('../coreOnboarding', () => ({ liveBinding: vi.fn(async () => null) }));

const DEFAULT = '/home/a/Documents/OpenJammer/Untitled/Untitled.oj';
const OLD = {
    'openjammer-graph-v2': JSON.stringify({ state: { nodes: [['k1', { id: 'k1', type: 'keyboard', position: { x: 0, y: 0 }, data: {} }]], connections: [] } }),
};

/** `songNodes` null: the engine refused to read the song. */
function binding(nodes = 0, songNodes: number | null = 0, status = 'live'): CoreGraphBinding {
    const doc = (n: number) => ({ nodes: new Map(Array.from({ length: n }, (_, i) => [`n${i}`, {}])), wires: new Map() });
    return {
        session: { loadSong: async () => (songNodes === null ? null : doc(songNodes)), song: doc(0), status },
        model: () => ({ patch: doc(nodes) }),
    } as unknown as CoreGraphBinding;
}

const REPORT = { name: 'Old song', dropped: [], lost: [], refused: [] } as unknown as ImportReport;
/** An import the engine was lost in the middle of: what was left is refused as gone (`coreGraph`'s `editEach`). */
const CUT = { ...REPORT, refused: [{ line: 'node k1 keys', why: 'the connection to the engine went away' }] } as unknown as ImportReport;
/** The engine was gone before the first line was asked for: every line refused, nothing came. */
const NONE_CAME = { ...REPORT, refused: ['node k1 keys', 'layout node k1 at 0 0'].map((line) => ({ line, why: 'the connection to the engine went away' })) } as unknown as ImportReport;
/** The patch was let go before the import was asked for. */
const LET_GO = { ...REPORT, refused: [{ line: 'node k1 keys', why: 'not applied: the patch was let go before it was asked for' }] } as unknown as ImportReport;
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

    it('stays offered when nothing came: the engine was gone before the first line, or the patch was let go', async () => {
        for (const [report, status] of [[NONE_CAME, 'live'], [NONE_CAME, 'retrying'], [LET_GO, 'live']] as const) {
            const store: Record<string, string> = { ...OLD };
            const p = parts(store, { importInto: vi.fn(async () => report) });
            expect(await carryOldSongOnDesktop(binding(0, 0, status), DEFAULT, p)).toBe('offered');
            expect(store['openjammer:core-web-imported']).toBeUndefined();
            expect(useDesktopOldSong.getState().waiting).toBe(true);
            expect(await importOldSongOnDesktop(binding(0, 0, status), p)).toBe(report);
            expect(store['openjammer:core-web-imported']).toBeUndefined();
            expect(useDesktopOldSong.getState().waiting).toBe(true);
            useDesktopOldSong.setState({ waiting: false });
        }
    });

    it('is offered, not imported, when the song of the default project could not be read', async () => {
        const p = parts({ ...OLD });
        expect(await carryOldSongOnDesktop(binding(0, null), DEFAULT, p)).toBe('offered');
        expect(p.importInto).not.toHaveBeenCalled();
        expect(useDesktopOldSong.getState().waiting).toBe(true);
    });

    it('stays offered when the app could not keep that it came by itself', async () => {
        const store: Record<string, string> = { ...OLD };
        const p = parts(store, { mark: () => false });
        expect(await carryOldSongOnDesktop(binding(), DEFAULT, p)).toBe('imported');
        expect(useDesktopOldSong.getState().waiting).toBe(true);
    });

    it('Import Old Song asked again while it runs brings it in once', async () => {
        const store: Record<string, string> = { ...OLD };
        let land: (report: ImportReport) => void = () => {};
        const p = parts(store, { importInto: vi.fn(() => new Promise<ImportReport>((resolve) => (land = resolve))) });
        useDesktopOldSong.setState({ waiting: true });
        const first = importOldSongOnDesktop(binding(3), p);
        expect(await importOldSongOnDesktop(binding(3), p)).toBeNull();
        land(REPORT);
        expect(await first).toBe(REPORT);
        expect(p.importInto).toHaveBeenCalledTimes(1);
        // Asked again once it came: nothing more comes.
        expect(await importOldSongOnDesktop(binding(3), p)).toBeNull();
        expect(p.importInto).toHaveBeenCalledTimes(1);
        // A failed import lets the next ask through.
        const failing = parts({ ...OLD }, { importInto: vi.fn(async () => Promise.reject(new Error('engine gone'))) });
        await expect(importOldSongOnDesktop(binding(3), failing)).rejects.toThrow('engine gone');
        const again = parts({ ...OLD });
        expect(await importOldSongOnDesktop(binding(3), again)).toBe(REPORT);
    });

    it('is offered in the File menu when the engine does not come in time', async () => {
        localStorage.setItem('openjammer-graph-v2', OLD['openjammer-graph-v2']);
        try {
            await carryOldSongWhenLive();
            expect(useDesktopOldSong.getState().waiting).toBe(true);
        } finally {
            localStorage.removeItem('openjammer-graph-v2');
        }
    });
});
