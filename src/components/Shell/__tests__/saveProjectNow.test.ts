/**
 * Ctrl/Cmd+S: the engine keeps the patch, and a save asks the plugins for what
 * only they hold.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { useCoreRuntime } from '../../../core/coreRuntime';
import { docFromLines } from '../../../core/protocol';
import { saveProjectNow } from '../saveProjectNow';

beforeEach(() => {
    // A served patch: the engine on the computer, behind a door.
    window.history.replaceState(null, '', '/?core=1');
});

afterEach(() => {
    window.history.replaceState(null, '', '/');
    useCoreRuntime.setState({ binding: null, status: 'idle' });
    vi.clearAllMocks();
});

describe('saving the song', () => {
    it('says where the work is', async () => {
        // An engine that is there, with no plugin to ask.
        const session = { status: 'live', patch: docFromLines(['node osc audio.sine']), kinds: new Map(), request: vi.fn() };
        useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
        saveProjectNow();
        await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Saved', expect.objectContaining({ description: expect.stringContaining('writes each edit') })));
    });

    it('says nothing was saved when the engine is not connected', async () => {
        saveProjectNow();
        await vi.waitFor(() => expect(toasts.warning).toHaveBeenCalledWith('Not saved: the engine is not connected', expect.anything()));
        expect(toasts.success).not.toHaveBeenCalled();
    });

    it('says nothing on the engine in the page, which keeps every edit by itself', async () => {
        window.history.replaceState(null, '', '/?core=web');
        saveProjectNow();
        await Promise.resolve();
        expect(toasts.success).not.toHaveBeenCalled();
        expect(toasts.warning).not.toHaveBeenCalled();
    });
});
