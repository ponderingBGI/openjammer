/**
 * The computer's own jobs that stopped the sound: one press holds a job back
 * until the app closes. Shown in the desktop app only, which can ask for it.
 */

import { useEffect } from 'react';
import { Button, Hint, ListRow, StatusPill } from '@openjammer/oj-ui';
import { tauriBridge } from '../../core/desktopBridge';
import { followHeldJobs, forgetJob, holdJob, useHeldJobs } from '../../core/heldJobs';

const WHAT = 'This computer runs it by itself from time to time, and it can stop the sound for a moment. Held back, it waits until you close OpenJammer. The computer may ask for your password.';

/** `job` is the one that was at work at the last gap. */
export function HeldJobRows({ job }: { job?: string }) {
    const { known, held, free, asking, refused } = useHeldJobs();
    useEffect(followHeldJobs, []);
    if (!tauriBridge()) return null;
    return [...new Set([...(job ? [job] : []), ...held, ...free])].map((name) => (
        <Hint key={name} hint={WHAT}>
            <ListRow className="ah-row" actions={actions(name)}>
                <span className="ah-label">{name}</span>
            </ListRow>
        </Hint>
    ));

    function actions(name: string) {
        if (held.includes(name)) return <StatusPill status="ok" className="ah-value">waits until you close</StatusPill>;
        if (asking === name) return <StatusPill status="idle" className="ah-value">asking the computer</StatusPill>;
        return (
            <>
                {refused?.job === name && <StatusPill status="warn" className="ah-value">{refused.why}</StatusPill>}
                {known.includes(name) && name !== job && <Button variant="ghost" onClick={() => forgetJob(name)}>Let it run</Button>}
                <Button variant="secondary" disabled={asking !== null} onClick={() => void holdJob(name)}>Hold it back</Button>
            </>
        );
    }
}
