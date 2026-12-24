/** A take of a recorder: a press plays it, a drag takes it to where it is used, and it can be saved as a file. */

import { IconButton, IconDownload, ListRow } from '@openjammer/oj-ui';
import { hearTake, stopHearing, useHearing } from '../../core/audition';
import { parseBlobRef } from '../../core/coreLive';
import type { CoreTake } from '../../core/coreLiveStore';
import type { CoreSession } from '../../core/CoreSession';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { HINTS } from '../../hints';
import { formatClock } from '../../utils/audioMetadata';
import { saveTake } from '../Export/saveTake';

const PLAY = <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><path d="M4.5 2.8v10.4L13 8z" /></svg>;
const STOP = <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5" /></svg>;

export function TakeRow({ session, take, number }: { session: CoreSession | undefined; take: CoreTake; number: number }) {
    const hash = parseBlobRef(take.constant)?.hash;
    const heard = useHearing((state) => state.id === hash);
    const name = `Take ${number}`;
    return <ListRow
        className="core-recorder__take"
        current={heard}
        draggable
        // The button is in the row, so its press is this one.
        onClick={() => (heard ? stopHearing() : session && void hearTake(session, take))}
        onDragStart={(event) => {
            event.dataTransfer.setData(BLOB_DRAG_TYPE, take.constant);
            event.dataTransfer.effectAllowed = 'copy';
        }}
        actions={<IconButton label={`Save ${name}`} hint={HINTS.recorderSave} icon={<IconDownload size={14} />} disabled={!session} onClick={(event) => {
            event.stopPropagation();
            if (session) void saveTake(session, take, number);
        }} />}
    >
        <IconButton label={`${heard ? 'Stop' : 'Hear'} ${name}`} hint={HINTS.recorderTake} icon={heard ? STOP : PLAY} disabled={!session} />
        <span className="recorder-take__name">{name}</span>
        <span className="recorder-take__length">{formatClock(take.seconds)}</span>
    </ListRow>;
}
