/** What an agent from outside is doing here, and that the page is open to one at all. */

import { useEffect, useMemo, useState } from 'react';
import { onDoorWork, startDoor } from '../../ai/door';
import { loadAskWork } from '../../ai/ask/loadWork';
import { keptJob, useJob } from '../../ai/assistant/job';
import { registerWebMcp } from '../../ai/webmcp';

/** An agent thinks between two calls: it is still at work for this long after one. */
const THINKS_MS = 6_000;

export interface AgentWork {
    agent: string;
    /** The nodes it touched since it began. */
    touched: string[];
}

export function useAgentWork(): AgentWork | null {
    const [work, setWork] = useState<AgentWork | null>(null);
    useEffect(() => {
        startDoor();
        void registerWebMcp();
        if (keptJob()) void loadAskWork().then(({ goOnWithJob }) => goOnWithJob()).catch((error: unknown) => console.warn('[job] it does not go on:', error));
    }, []);
    useEffect(() => {
        let quiet: ReturnType<typeof setTimeout> | undefined;
        const off = onDoorWork(({ agent, running, touched }) => {
            clearTimeout(quiet);
            setWork((was) => ({ agent, touched: [...new Set([...(was?.agent === agent ? was.touched : []), ...touched])] }));
            if (!running) quiet = setTimeout(() => setWork(null), THINKS_MS);
        });
        return () => {
            off();
            clearTimeout(quiet);
        };
    }, []);
    // One at a long job shows for as long as that takes, whoever asked for it.
    const job = useJob(({ at }) => at);
    return useMemo(() => (job?.apart ? { agent: job.who, touched: job.touched } : work), [job, work]);
}
