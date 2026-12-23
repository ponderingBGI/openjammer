import { coreParts } from './coreParts';
import { toggleCoreSound } from './coreLiveStore';
import { useCoreRuntime } from './coreRuntime';

/** Play or stop: what the play button does, and Space wherever the hands are. */
export function toggleTransport(): void {
    const session = useCoreRuntime.getState().binding?.session ?? null;
    const transport = coreParts()?.transport;
    // Its code comes with the core's lazy chunk; until then there is only the sound.
    if (transport) transport.toggleCoreTransport(session);
    else toggleCoreSound(session);
}
