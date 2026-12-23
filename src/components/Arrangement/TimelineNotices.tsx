import { useEffect, useState } from 'react';
import { Chip, IconWarning } from '@openjammer/oj-ui';
import { useArrangementStore } from '../../store/arrangementStore';
import { useCoreLive } from '../../core/coreLiveStore';

/**
 * What went wrong, over the corner of the field, and only while it is so. It
 * moves nothing: a take that failed must not shift the bar you were reading.
 */
export function TimelineNotices() {
    const recordError = useArrangementStore((state) => state.recordError);
    const transportError = useArrangementStore((state) => state.transportError);
    const stopped = useCoreLive((state) => Object.values(state.plugins).filter((plugin) => plugin.state === 'stopped').length);
    // Said when recording starts or ends, so it is empty until one of them happens.
    const [recordLive, setRecordLive] = useState('');
    useEffect(() => useArrangementStore.subscribe((state, previous) => {
        if (state.isRecording === previous.isRecording) return;
        setRecordLive(`${state.isRecording ? 'Recording started' : 'Recording stopped'}${state.recordError ? `. ${state.recordError}` : ''}`);
    }), []);
    const notices: Array<['warning' | 'danger', string]> = [];
    if (stopped) notices.push(['warning', `${stopped} ${stopped === 1 ? 'plugin' : 'plugins'} stopped`]);
    if (transportError) notices.push(['warning', transportError]);
    if (recordError) notices.push(['danger', recordError]);
    return (
        <>
            {notices.length > 0 && <div className="arrangement-notices">
                {notices.map(([tone, words]) => <Chip key={words} className="arrangement-notices__chip" tone={tone} role="status" title={words} glyph={<IconWarning size={13} />}>{words}</Chip>)}
            </div>}
            <div className="arrangement-record-live" aria-live="polite" aria-atomic="true">{recordLive}</div>
        </>
    );
}
