/**
 * What the engine says for the diagnostic panels, read while a panel is open
 * (`active`) and again every two seconds, so a dropout or a stopped plugin
 * shows while the panel is up. Nothing is asked while it is closed.
 */

import { useEffect, useState } from 'react';
import { readCoreFacts, type CoreFacts } from './coreHealth';
import { useCoreRuntime } from './coreRuntime';
import { AUDIO_POLL_MS } from './coreLiveStore';

export function useCoreFacts(active: boolean): CoreFacts | null {
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const status = useCoreRuntime((s) => s.status);
    const engine = useCoreRuntime((s) => s.engine);
    const [facts, setFacts] = useState<CoreFacts | null>(null);
    useEffect(() => {
        if (!active || !session) return undefined;
        let alive = true;
        const read = () => {
            void readCoreFacts(session, engine).then((said) => {
                if (alive) setFacts(said);
            });
        };
        read();
        const poll = setInterval(read, AUDIO_POLL_MS);
        return () => {
            alive = false;
            clearInterval(poll);
        };
    }, [active, session, status, engine]);
    if (!active) return null;
    // With no session there is nothing to ask: say so at once.
    return session ? facts : { status, audio: null, audioKnown: false, input: null, plugins: null, pluginLatency: 0, notes: null, kinds: null, engine };
}
