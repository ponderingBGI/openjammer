/**
 * The import report on screen: a store slice, so every caller (the File menu,
 * the first run) reaches the one renderer, `ImportReportDialog`. A leaf: the
 * report's type only, so the always-loaded shell does not pull the importer.
 */

import { create } from 'zustand';
import type { ImportReport } from '../../core/importOld';

interface ImportReportState {
    report: ImportReport | null;
    show: (report: ImportReport) => void;
    close: () => void;
}

/** The report on screen, or null. A store slice, so any caller (menu, first run) reaches the one renderer. */
export const useImportReport = create<ImportReportState>((set) => ({
    report: null,
    show: (report) => set({ report }),
    close: () => set({ report: null }),
}));

/** Whether a report has anything a person must read: something not carried, left behind or refused. */
export function reportHasGaps(report: ImportReport): boolean {
    return report.dropped.length + report.lost.length + report.refused.length > 0;
}

/**
 * Whether something the person put in did not come: a node not carried, or an
 * op the engine refused. A setting said differently (a keyboard's rows) is not
 * one; the first run shows its report only for this.
 */
export function reportLostNodes(report: ImportReport): boolean {
    return report.dropped.length + report.refused.length > 0;
}
