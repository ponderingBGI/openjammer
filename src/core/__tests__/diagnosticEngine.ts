/**
 * A fake engine that answers the diagnostic requests (`audio`, `plugins`,
 * `notes`) as `oj serve` does, for the panels' tests, and a session on it set
 * as the page's own.
 */

import { CoreSession } from '../CoreSession';
import { useCoreRuntime } from '../coreRuntime';
import type { DesktopEngineStatus } from '../desktopEngine';
import { FakeEngine } from './fakeEngine';

export const CORE_AUDIO = 'device="Scarlett 2i2 USB" rate=48000 channels=2 period=256 ahead=480 latency_ms=10.0 asked_ms=10.0 played=96000 underruns=2 silent=480 longest=240 held_ms=1.5 muted=no sounding=no recording=0 rolling=0';

/** A device and a plugin with names that must never reach a report. */
export function diagnosticEngine(): FakeEngine {
    const engine = new FakeEngine();
    engine.reply = (line) => {
        if (line === 'audio') return [`audio ${CORE_AUDIO}`];
        if (line === 'plugins') return ['plugin g clap.org.x.gain running latency=0 blocks=40 late=0 pid=77 editor=closed confined=yes "Secret Synth (Maker)"', 'latency 0'];
        if (line === 'notes') return ['notes taken=12 late=1 most_late_ms=2.5 waiting=0', 'midi 1 "Alice’s Keyboard"'];
        return null;
    };
    return engine;
}

/** Connect a session to `engine` and make it the page's. */
export async function connectAsPage(engine: FakeEngine, desktop?: DesktopEngineStatus): Promise<CoreSession> {
    const session = new CoreSession({ url: 'ws://fake', word: 'w', socket: engine.connect, reconnect: false });
    await session.connect();
    useCoreRuntime.setState({ binding: { session } as never, status: 'live', engine: desktop });
    return session;
}
