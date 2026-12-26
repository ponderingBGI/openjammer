import { useContext, useEffect, useReducer, useState } from 'react';
import { useCoreRuntime } from './coreRuntime';
import { followHeard, Heard } from './heard';
import { SightContext, whileSeen } from './inSight';

/** The answers of the engine to what this speaker played, drawn anew at each while in sight. */
export function useHeard(speaker: string | null): Heard {
    const session = useCoreRuntime((state) => state.binding?.session);
    const sight = useContext(SightContext);
    const [, drawn] = useReducer((n: number) => n + 1, 0);
    const [heard, setHeard] = useState(() => new Heard());
    useEffect(() => {
        if (!session || !speaker) return;
        return whileSeen(sight, () => {
            const followed = followHeard(session, speaker, drawn);
            setHeard(followed.heard);
            return followed.stop;
        });
    }, [session, speaker, sight]);
    return heard;
}
