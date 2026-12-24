/**
 * ImportReportDialog — what an import of an old project brought onto the core,
 * and, named one by one, what it could not.
 *
 * An old project is read into a core patch by `core/importOld.ts`. A node type
 * with no core kind, a wire to it, a setting a kind has no input for: none of
 * them is dropped silently. They are listed here, in the words the importer
 * wrote, before the person plays the patch and wonders where something went.
 *
 * Built from the same oj-ui pieces as the relink sheet (PanelHeader, Callout,
 * List, ListRow): one calm document to read down beside the patch it is about.
 */

import { Button, Callout, List, ListRow, PanelHeader } from '@openjammer/oj-ui';
import { Beside } from '../Beside/Beside';
import { reportHasGaps, useImportReport, type SongReport } from './importReportStore';
import { ScrollContainer } from '../common/ScrollContainer';
import type { SongCarried } from '../../core/importOldSong';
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

function count(n: number, one: string, many = `${one}s`): string {
    return `${n} ${n === 1 ? one : many}`;
}

/**
 * The old song, now the timeline beside the patch: one row per track (its
 * `timeline.track` node and the instrument it plays), then what the tracks
 * hold and the clock they run on. The old Song node is not a node on the core.
 */
function SongSection({ song }: { song: SongCarried }) {
    const holds = [
        count(song.clips, 'clip'),
        count(song.notes, 'note'),
        ...(song.sounds > 0 ? [count(song.sounds, 'sound')] : []),
        ...(song.locations > 0 ? [count(song.locations, 'location')] : []),
        ...(song.lanes > 0 ? [count(song.lanes, 'automation lane')] : []),
    ].join(', ');
    const clock = `${song.tempo} on ${song.transport}${song.transportMade ? ' (new)' : ''}`;
    return (
        <section className="import-report-section" aria-label="The song">
            <h3 className="import-report-heading">The song</h3>
            <p className="import-report-lead">
                {song.name}: {song.joined ? 'added after the tracks here' : 'now the timeline, Tab opens it'}. {holds}. {clock}.
            </p>
            <List aria-label="Tracks" className="relink-samples-list">
                {song.tracks.map((track) => (
                    <Row
                        key={track.id}
                        name={track.name}
                        detail={track.plays ? `track node ${track.id}, plays ${track.plays}` : `track node ${track.id}, its own sound`}
                    />
                ))}
            </List>
        </section>
    );
}

/** What a project of another program left behind: a sound that is missing first, by its name. */
function SongGaps({ report }: { report: SongReport }) {
    const { missing, lost } = report;
    const reasons = [...new Set(missing.map(({ why }) => why))];
    return <>
        <Callout variant="warning" className="relink-banner">
            {`${count(report.tracks, 'track')}, ${count(report.clips, 'clip')}${missing.length ? `. ${count(missing.length, 'sound')} missing` : ''}. Ctrl+Z undoes it.`}
        </Callout>
        {missing.length > 0 && (
            <section className="import-report-section" aria-label="Missing sounds">
                <h3 className="import-report-heading">Missing sounds</h3>
                {reasons.map((why) => (
                    <div key={why} className="import-report-section">
                        <p className="import-report-lead">{why}</p>
                        <ul className="import-report-names">
                            {missing.filter((one) => one.why === why).map(({ name }, index) => <li key={`${name}-${index}`} className="import-report-name">{name}</li>)}
                        </ul>
                    </div>
                ))}
            </section>
        )}
        {lost.length > 0 && (
            <section className="import-report-section" aria-label="Not as it was there">
                <h3 className="import-report-heading">Not as it was there</h3>
                {lost.map((words) => <p key={words} className="import-report-lead">{words}</p>)}
            </section>
        )}
    </>;
}

export function ImportReportDialog() {
    const report = useImportReport((state) => state.report);
    const close = useImportReport((state) => state.close);
    if (!report) return null;

    const title = `Imported ${report.name}`;
    if ('missing' in report) {
        return (
            <Beside label={title} size="form" onClose={close}>
                <PanelHeader title={title} onClose={close} />
                <ScrollContainer mode="dropdown" className="oj-beside__body relink-dialog-body"><SongGaps report={report} /></ScrollContainer>
            </Beside>
        );
    }

    const carried = report.carried.length;
    const gaps = reportHasGaps(report);

    return (
        <Beside label={title} size="form" onClose={close}>
            <PanelHeader title={title} onClose={close} />
            <ScrollContainer mode="dropdown" className="oj-beside__body relink-dialog-body">
                <Callout variant={gaps ? 'warning' : 'success'} className="relink-banner">
                    {carried === 0
                        ? 'Nothing could be imported.'
                        : `${count(carried, 'node')} imported${report.beside ? ', to the right' : ''}. Ctrl+Z undoes it.`}
                    {gaps ? ' Gaps below.' : ''}
                </Callout>

                {report.song && <SongSection song={report.song} />}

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
                        {report.folded > 0 && `${count(report.folded, 'inner part')} came with ${report.folded === 1 ? 'its node' : 'their nodes'}. `}
                        {report.merged > 0 && `${count(report.merged, 'duplicate wire')} merged.`}
                    </p>
                )}
            </ScrollContainer>
            <footer className="relink-dialog-footer">
                <Button variant="primary" onClick={close} data-autofocus="true">
                    Done
                </Button>
            </footer>
        </Beside>
    );
}
