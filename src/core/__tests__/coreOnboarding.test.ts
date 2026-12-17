/** The first run on the core waits for the served patch, not only for the connection. */

import { afterEach, describe, expect, it } from 'vitest';
import { useCoreRuntime } from '../coreRuntime';
import { liveBinding } from '../coreOnboarding';
import type { CoreGraphBinding } from '../coreGraph';

function fakeBinding() {
    const listeners: Array<() => void> = [];
    const session = { hasSnapshot: false, on: (_event: string, listener: () => void) => { listeners.push(listener); return () => {}; } };
    const binding = { session, idle: async () => {} } as unknown as CoreGraphBinding;
    return { binding, load: () => { session.hasSnapshot = true; for (const l of listeners) l(); } };
}

afterEach(() => useCoreRuntime.setState({ binding: null, status: 'idle' }));

describe('liveBinding', () => {
    it('resolves only once the first snapshot is in', async () => {
        const fake = fakeBinding();
        useCoreRuntime.setState({ binding: fake.binding, status: 'live' });
        let got: CoreGraphBinding | null | undefined;
        void liveBinding(5_000).then((binding) => { got = binding; });
        await new Promise((r) => setTimeout(r, 20));
        expect(got).toBeUndefined();
        fake.load();
        await new Promise((r) => setTimeout(r, 0));
        expect(got).toBe(fake.binding);
    });

    it('gives up with null when the patch never comes', async () => {
        useCoreRuntime.setState({ binding: fakeBinding().binding, status: 'live' });
        expect(await liveBinding(30)).toBeNull();
    });
});
