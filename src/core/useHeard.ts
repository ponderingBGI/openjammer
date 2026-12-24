import { useEffect, useReducer, useState } from 'react';
import { useCoreRuntime } from './coreRuntime';
import { followHeard, Heard } from './heard';

/** The answers of the engine to what this speaker played, drawn anew at each. */
export function useHeard(speaker: string | null): Heard {
    const session = useCoreRuntime((state) => state.binding?.session);
    const [, drawn] = useReducer((n: number) => n + 1, 0);
    const [heard, setHeard] = useState(() => new Heard());
    useEffect(() => {
        if (!session || !speaker) return;
        const followed = followHeard(session, speaker, drawn);
        setHeard(followed.heard);
        return followed.stop;
    }, [session, speaker]);
    return heard;
}
