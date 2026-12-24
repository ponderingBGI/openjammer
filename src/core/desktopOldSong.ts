/**
 * The canvas the old desktop app kept, brought onto the new core once.
 *
 * The old engine saved what was on its canvas as it was edited, in this
 * webview's local storage (`openjammer-graph-v2`, and the backup it wrote as
 * it closed, with the song). The app on the core never writes or removes it.
 * The first time the app serves a project on the core, that old song is read
 * by the importer old projects go through (`importOld.ts`): as in the browser
 * (`web/webImportOld.ts`), a path an old file names is never opened, and no
 * input is opened or listened to.
 *
 * Into the project the app serves only when that is the default project and
 * it is still empty (a first run on the core): nothing there is replaced, and
 * the import is one step of undo. Anywhere else nothing moves under the
 * person's hands: "Bring in your old song" in the field brings it in beside what is there,
 * when they choose. Either way it is offered until it came in once: an import
 * the engine was lost in the middle of did not come in, and it stays offered
 * (a half-imported default project is no longer empty, so the next start
 * offers it in the field rather than bringing it in again by itself).
 */

import { logger } from '../utils/log';
import type { CoreGraphBinding } from './coreGraph';
import type { ImportReport } from './importOld';
import { useDesktopOldSong } from './desktopOldSongStore';
import { canMarkImported, markImported, oldSong, oldSongWaiting } from './web/webImportOld';

const log = logger('core');

/** What the carry-over is made of: this app's, unless a test says otherwise. */
export interface DesktopOldSongParts {
    waiting(): boolean;
    song(): ReturnType<typeof oldSong>;
    canMark(): boolean;
    mark(): boolean;
    /** The default project's patch, as the app names it. */
    defaultPatch(): Promise<string>;
    /** Read an old project into the served patch, as one step of undo. */
    importInto(binding: CoreGraphBinding, json: unknown): Promise<ImportReport>;
    /** Say what came and what could not; `always`, or only when something did not come. */
    report(report: ImportReport, always: boolean): void;
}

/**
 * Whether an import came in whole: no line was lost with the connection or
 * left unasked when the patch was let go, and the engine is still there.
 */
function importLanded(binding: CoreGraphBinding, report: ImportReport): boolean {
    return binding.session.status === 'live' && !report.refused.some(({ why }) => why.startsWith('the connection to the engine went away') || why.startsWith('not applied:'));
}

/** The import under way, so that a second ask while it runs does not bring the song in twice. */
let importing: Promise<unknown> | null = null;

/** Run `run` unless an import of the old song is under way: then `null`. */
async function alone<T>(run: () => Promise<T>): Promise<T | null> {
    if (importing) return null;
    const going = run();
    importing = going;
    try {
        return await going;
    } finally {
        importing = null;
    }
}

/**
 * Bring the old song in by itself when the app serves its default project,
 * empty, on the core: `imported`. Else offer it in the field: `offered`.
 * `none` when there is no old song, or it came in already.
 */
export async function carryOldSongOnDesktop(binding: CoreGraphBinding, servedPatch: string | undefined, parts: DesktopOldSongParts): Promise<'imported' | 'offered' | 'none'> {
    return (await alone(() => carry(binding, servedPatch, parts))) ?? 'none';
}

async function carry(binding: CoreGraphBinding, servedPatch: string | undefined, parts: DesktopOldSongParts): Promise<'imported' | 'offered' | 'none'> {
    if (!parts.waiting()) return 'none';
    const song = parts.song();
    if (!song) return 'none';
    const offer = () => {
        useDesktopOldSong.setState({ waiting: true });
        return 'offered' as const;
    };
    let isDefault = false;
    try {
        isDefault = !!servedPatch && servedPatch === (await parts.defaultPatch());
    } catch {
        // Not known: nothing moves by itself.
    }
    // A song that could not be read is not known to be empty.
    const current = await binding.session.loadSong();
    const empty = binding.model().patch.nodes.size === 0 && current !== null && current.nodes.size === 0;
    if (!isDefault || !empty) return offer();
    // Unless the app can keep that it came in, it would come in again on every launch.
    if (!parts.canMark()) {
        log.warn('the old song was not brought in by itself: the app cannot keep that it was (its local storage is full); "Bring in your old song" in the field brings it in');
        return offer();
    }
    try {
        const report = await parts.importInto(binding, song);
        if (!importLanded(binding, report)) {
            log.warn('the old song was not all brought in: the engine went away; "Bring in your old song" in the field brings it in');
            parts.report(report, true);
            return offer();
        }
        // The song on the canvas says it came; only what did not come is said.
        parts.report(report, false);
        if (!parts.mark()) {
            log.warn('the old song came in, but the app could not keep that it did: it stays offered');
            offer();
        } else useDesktopOldSong.setState({ waiting: false });
        return 'imported';
    } catch (error) {
        log.warn(`the old song was not brought in: ${error instanceof Error ? error.message : String(error)}`);
        return offer();
    }
}

/**
 * "Bring in your old song" in the field: the old song, beside what the served patch holds, as
 * one step of undo. `null` when there is none, or one is already coming in.
 */
export async function importOldSongOnDesktop(binding: CoreGraphBinding, parts: DesktopOldSongParts): Promise<ImportReport | null> {
    return alone(() => importOld(binding, parts));
}

async function importOld(binding: CoreGraphBinding, parts: DesktopOldSongParts): Promise<ImportReport | null> {
    // Asked for again after it came (a second ask that waited on the first).
    if (!parts.waiting()) {
        useDesktopOldSong.setState({ waiting: false });
        return null;
    }
    const song = parts.song();
    if (!song) {
        useDesktopOldSong.setState({ waiting: false });
        return null;
    }
    const report = await parts.importInto(binding, song);
    parts.report(report, true);
    if (!importLanded(binding, report)) {
        log.warn('the old song was not all brought in: the engine went away; it stays offered');
        useDesktopOldSong.setState({ waiting: true });
    } else if (!parts.mark()) log.warn('the old song came in, but the app could not keep that it did: it stays offered');
    else useDesktopOldSong.setState({ waiting: false });
    return report;
}

/** This app's parts: its local storage, its importer, its import report. */
export async function desktopOldSongParts(): Promise<DesktopOldSongParts> {
    const [{ importIntoCore }, { desktopProjects }, { useImportReport, reportHasGaps }, { useGraphStore }, { useCanvasStore }] = await Promise.all([
        import('./coreImport'),
        import('./desktopBridge'),
        import('../components/Dialogs/importReportStore'),
        import('../store/graphStore'),
        import('../store/canvasStore'),
    ]);
    return {
        waiting: () => oldSongWaiting(),
        song: () => oldSong(),
        canMark: canMarkImported,
        mark: () => markImported(),
        defaultPatch: async () => (await desktopProjects()).default,
        importInto: async (binding, json) => {
            const report = await importIntoCore(binding, json);
            await binding.idle();
            // Bring what came into view.
            const bounds = useGraphStore.getState().getNodesBounds();
            if (bounds && typeof window !== 'undefined') useCanvasStore.getState().fitToNodes(bounds, window.innerWidth, window.innerHeight);
            return report;
        },
        report: (report, always) => {
            if (always || reportHasGaps(report)) useImportReport.getState().show(report);
        },
    };
}

/**
 * Once the app serves a patch and the page has read it, carry the old song
 * over (`carryOldSongOnDesktop`). Never throws: a failure leaves it offered.
 */
export async function carryOldSongWhenLive(): Promise<void> {
    try {
        if (!oldSongWaiting()) return;
        const [{ liveBinding }, { useCoreRuntime }] = await Promise.all([import('./liveBinding'), import('./coreRuntime')]);
        const binding = await liveBinding();
        // The engine did not come in time: "Bring in your old song" in the field brings it in once it does.
        if (!binding) {
            useDesktopOldSong.setState({ waiting: true });
            return;
        }
        await carryOldSongOnDesktop(binding, useCoreRuntime.getState().engine?.patch, await desktopOldSongParts());
    } catch (error) {
        log.warn(`the old song was not brought in: ${error instanceof Error ? error.message : String(error)}`);
    }
}
