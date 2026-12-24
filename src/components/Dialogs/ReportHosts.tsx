/** What an import brought, and the samples whose files are not here: both load when first needed, not with the page. */

import { useCoreRelink } from './coreRelinkStore';
import { useImportReport } from './importReportStore';
import { LazyDialog } from './LazyDialog';
import { retryableLazy } from './retryableLazy';

const importReport = retryableLazy(() => import('./ImportReportDialog').then((m) => ({ default: m.ImportReportDialog })));
const relink = retryableLazy(() => import('./CoreRelinkDialog').then((m) => ({ default: m.CoreRelinkDialog })));

export function ReportHosts() {
    const imported = useImportReport((state) => state.report?.name ?? null);
    const missing = useCoreRelink((state) => state.open);
    return <>
        {imported !== null && <LazyDialog dialog={importReport} title={`Imported ${imported}`} onClose={useImportReport.getState().close} />}
        {missing && <LazyDialog dialog={relink} title="Missing samples" onClose={useCoreRelink.getState().close} />}
    </>;
}
