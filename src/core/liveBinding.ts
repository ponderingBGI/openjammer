import type { CoreGraphBinding } from './coreGraph';
import { useCoreRuntime } from './coreRuntime';

/** How long to wait for the engine to come up. */
const ENGINE_WAIT_MS = 120_000;

/**
 * The binding once the session is live and the served patch has been read
 * (its first snapshot is in), or null when that does not happen in time.
 * `live` alone comes before the patch is answered, when the session still
 * holds an empty document.
 */
export function liveBinding(ms = ENGINE_WAIT_MS): Promise<CoreGraphBinding | null> {
    const ready = (state: ReturnType<typeof useCoreRuntime.getState>) =>
        (state.binding && state.status === 'live' && state.binding.session.hasSnapshot ? state.binding : null);
    return new Promise((resolve) => {
        let done = false;
        const offs: Array<() => void> = [];
        const finish = (binding: CoreGraphBinding | null) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            for (const off of offs) off();
            if (binding) void binding.idle().then(() => resolve(binding));
            else resolve(null);
        };
        const check = () => {
            const binding = ready(useCoreRuntime.getState());
            if (binding) finish(binding);
            else watchSession();
        };
        let watched: CoreGraphBinding | null = null;
        // The runtime store does not change when the snapshot comes: hear the session say it.
        const watchSession = () => {
            const binding = useCoreRuntime.getState().binding;
            if (!binding || binding === watched) return;
            watched = binding;
            offs.push(binding.session.on('loaded', check));
        };
        const timer = setTimeout(() => finish(null), ms);
        offs.push(useCoreRuntime.subscribe(check));
        check();
    });
}
