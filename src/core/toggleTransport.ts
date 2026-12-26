import { toast } from 'sonner';
import { coreParts } from './coreParts';
import { toggleCoreSound } from './coreLiveStore';
import { useCoreRuntime } from './coreRuntime';
import { stopHands } from '../song/hands';

/** Play or stop: what the play button does. While somebody plays it is on, and stops that. */
export function toggleTransport(): void {
    if (stopHands()) return;
    const session = useCoreRuntime.getState().binding?.session ?? null;
    const transport = coreParts()?.transport;
    // Its code comes with the core's lazy chunk; until then there is only the sound.
    if (transport) transport.toggleCoreTransport(session);
    else toggleCoreSound(session);
}

/** Play, where a stop is not what is meant: what the hands play is over then, and is played with the song. */
export function playNow(): void {
    stopHands();
    toggleTransport();
}

/** Space, wherever the hands are: it stops a sound of the shelf that is heard by itself, and else is the play button. */
export function pressSpace(): void {
    if (!coreParts()?.transport.hush()) toggleTransport();
}

/** Stop the song, the loops and every note that hangs, at once: "panic", and Ctrl+. wherever the hands are. */
export function silence(): void {
    const session = useCoreRuntime.getState().binding?.session;
    if (session) void coreParts()?.transport.stopAllSound(session).then((refused) => {
        if (refused.length) toast.error('Not everything stopped', { description: refused.join('; ') });
    });
}
