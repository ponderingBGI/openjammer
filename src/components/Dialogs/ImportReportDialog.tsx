/**
 * ImportReportDialog — what an import of an old project brought onto the core,
 * and, named one by one, what it could not.
 *
 * An old project is read into a core patch by `core/importOld.ts`. A node type
 * with no core kind, a wire to it, a setting a kind has no input for: none of
 * them is dropped silently. They are listed here, in the words the importer
 * wrote, before the person plays the patch and wonders where something went.
 *
 * Built from the same oj-ui pieces as the relink sheet (Modal, PanelHeader,
 * Callout, List, ListRow): one calm document to read down, not a toast storm.
 */

import { Button, Callout, List, ListRow, Modal, PanelHeader } from '@openjammer/oj-ui';
import { reportHasGaps, useImportReport } from './importReportStore';
import { ScrollContainer } from '../common/ScrollContainer';
import './RelinkSamplesDialog.css';
import './ImportReportDialog.css';

function Row({ name, detail }: { name: string; detail: string }) {
    return (
        <ListRow>
            <span className="relink-sample-info">
                <span className="import-report-name">{name}</span>
                <span className="import-report-why">{detail}</span>
            </span>
        </ListRow>
    );
}

export function ImportReportDialog() {
    const report = useImportReport((state) => state.report);
    const close = useImportReport((state) => state.close);
    if (!report) return null;

    const carried = report.carried.length;
    const gaps = reportHasGaps(report);
    const title = `Imported ${report.name}`;

    return (
        <Modal open onClose={close} ariaLabel={title} size="md">
            <PanelHeader title={title} onClose={close} />
            <ScrollContainer mode="dropdown" className="relink-dialog-body">
                <Callout variant={gaps ? 'warning' : 'success'} className="relink-banner">
                    {carried === 0
                        ? 'Nothing in this project could be carried onto the core.'
                        : `${carried} node${carried === 1 ? '' : 's'} came over${report.beside ? ` and ${carried === 1 ? 'sits' : 'sit'} to the right of what was there` : ''}. Ctrl+Z takes the whole import back.`}
                    {gaps ? ' What did not come over is listed below.' : ' Everything in the file came over.'}
                </Callout>

                {report.dropped.length > 0 && (
                    <section className="import-report-section" aria-label="Not carried over">
                        <h3 className="import-report-heading">Not carried over</h3>
                        <List aria-label="Not carried over" className="relink-samples-list">
                            {report.dropped.map((node) => (
                                <Row key={node.old} name={node.name} detail={node.why} />
                            ))}
                        </List>
                    </section>
                )}

                {report.lost.length > 0 && (
                    <section className="import-report-section" aria-label="Left behind">
                        <h3 className="import-report-heading">Left behind</h3>
                        <List aria-label="Left behind" className="relink-samples-list">
                            {report.lost.map((part, index) => (
                                <Row key={`${part.where}-${index}`} name={part.where} detail={part.what} />
                            ))}
                        </List>
                    </section>
                )}

                {report.refused.length > 0 && (
                    <section className="import-report-section" aria-label="Refused by the engine">
                        <h3 className="import-report-heading">Refused by the engine</h3>
                        <List aria-label="Refused by the engine" className="relink-samples-list">
                            {report.refused.map((refusal, index) => (
                                <Row key={`${refusal.line}-${index}`} name={refusal.line} detail={refusal.why} />
                            ))}
                        </List>
                    </section>
                )}

                {report.added.length > 0 && (
                    <section className="import-report-section" aria-label="Added">
                        <h3 className="import-report-heading">Added</h3>
                        <List aria-label="Added" className="relink-samples-list">
                            {report.added.map((node) => (
                                <Row key={node.id} name={node.id} detail={node.why} />
                            ))}
                        </List>
                    </section>
                )}

                {report.folded + report.merged > 0 && (
                    <p className="import-report-note">
                        {report.folded > 0 && `${report.folded} part${report.folded === 1 ? '' : 's'} the old app drew inside other nodes (key panels, edges) came with ${report.folded === 1 ? 'its node' : 'their nodes'}. `}
                        {report.merged > 0 && `${report.merged} wire${report.merged === 1 ? ' was' : 's were'} the same wire on the core (a keyboard's rows into one instrument).`}
                    </p>
                )}
            </ScrollContainer>
            <footer className="relink-dialog-footer">
                <Button variant="primary" onClick={close} data-autofocus="true">
                    Done
                </Button>
            </footer>
        </Modal>
    );
}
