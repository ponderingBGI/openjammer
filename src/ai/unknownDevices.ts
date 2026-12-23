/**
 * Has a device drawn that nobody knows, while it is played: once a hand has
 * touched it and there is an account to ask. Nothing waits for it, nothing is
 * said when it does not work out, and it is asked once per device.
 */

import { undrawn, useDevices } from '../midi/deviceStore';
import { logger } from '../utils/log';
import { remembered, signIn, useAccount } from './ask/account';
import { loadAskWork } from './ask/loadWork';

const log = logger('devices');

/** How long hands show nothing new before it is asked: what they showed goes along. */
const SETTLED_MS = 2500;

/** Follow the devices. Returns the function that stops it. */
export function drawUnknownDevices(): () => void {
    const stop = new AbortController();
    const asked = new Set<string>();
    let settled: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
        const unknown = undrawn(useDevices.getState()).filter((port) => !asked.has(port));
        if (!unknown.length) return;
        // The account from last time, where it comes without a question to the person.
        const account = useAccount.getState().account ?? await remembered();
        if (!account || stop.signal.aborted) return;
        if (!useAccount.getState().account) signIn(account);
        for (const port of unknown) {
            if (asked.has(port)) continue;
            asked.add(port);
            void loadAskWork()
                .then(({ drawDevice }) => drawDevice(account, port, stop.signal))
                .catch((error: unknown) => log.info(`${port} was not drawn: ${error instanceof Error ? error.message : String(error)}`));
        }
    };
    const soon = () => {
        clearTimeout(settled);
        settled = setTimeout(() => void ask(), SETTLED_MS);
    };
    const offs = [
        useDevices.subscribe((now, before) => {
            if (now.learned !== before.learned || now.here !== before.here || now.library !== before.library) soon();
        }),
        useAccount.subscribe(soon),
    ];
    soon();
    return () => {
        stop.abort();
        clearTimeout(settled);
        for (const off of offs) off();
    };
}
