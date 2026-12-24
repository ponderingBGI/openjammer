/** What an import brought, the samples whose files are not here, and the side of a record that becomes songs: all load when first needed, not with the page. */

import { useSide } from '../../side/sideStore';
import { useCoreRelink } from './coreRelinkStore';
import { useImportReport } from './importReportStore';
import { LazyDialog } from './LazyDialog';
import { retryableLazy } from './retryableLazy';

const importReport = retryableLazy(() => import('./ImportReportDialog').then((m) => ({ default: m.ImportReportDialog })));
const relink = retryableLazy(() => import('./CoreRelinkDialog').then((m) => ({ default: m.CoreRelinkDialog })));
const sideSplit = retryableLazy(() => import('../Library/SideSplit').then((m) => ({ default: m.SideSplit })));

export function ReportHosts() {
    const imported = useImportReport((state) => state.report?.name ?? null);
    const missing = useCoreRelink((state) => state.open);
    const side = useSide((state) => state.open);
    return <>
        {imported !== null && <LazyDialog dialog={importReport} title={`Imported ${imported}`} onClose={useImportReport.getState().close} />}
        {missing && <LazyDialog dialog={relink} title="Missing samples" onClose={useCoreRelink.getState().close} />}
        {side && <LazyDialog dialog={sideSplit} title="Split into songs" onClose={useSide.getState().close} />}
    </>;
}
