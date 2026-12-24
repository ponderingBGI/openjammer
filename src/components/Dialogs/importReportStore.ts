/**
 * The import report on screen: a store slice, so every caller reaches the one renderer, `ImportReportDialog`. A leaf: the
 * report's type only, so the always-loaded shell does not pull the importer.
 */

import { create } from 'zustand';
import type { ImportReport } from '../../core/importOld';

/** What a project of another program brought into the song, and what it did not. */
export interface SongReport {
    name: string;
    tracks: number;
    clips: number;
    /** The sounds that did not come, each with why. */
    missing: Array<{ name: string; why: string }>;
    /** What is not here as it was there, in sentences. */
    lost: string[];
}

interface ImportReportState {
    report: ImportReport | SongReport | null;
    show: (report: ImportReport | SongReport) => void;
    close: () => void;
}

/** The report on screen, or null. A store slice, so any caller reaches the one renderer. */
export const useImportReport = create<ImportReportState>((set) => ({
    report: null,
    show: (report) => set({ report }),
    close: () => set({ report: null }),
}));

/** Whether a report has anything a person must read: something not carried, left behind or refused. */
export function reportHasGaps(report: ImportReport): boolean {
    return report.dropped.length + report.lost.length + report.refused.length > 0;
}
