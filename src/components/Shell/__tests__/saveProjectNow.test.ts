/**
 * Ctrl/Cmd+S on the core must not write the served patch's projection into a
 * project folder the page remembers; off the core it saves as before.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { useCoreRuntime } from '../../../core/coreRuntime';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { docFromLines } from '../../../core/protocol';
import { useProjectStore } from '../../../store/projectStore';
import { useNewProjectDialog } from '../newProjectDialog';
import { saveProjectNow } from '../saveProjectNow';

const saveProject = vi.fn().mockResolvedValue(undefined);
const real = useProjectStore.getState().saveProject;

beforeEach(() => {
    useNewProjectDialog.getState().close();
    useProjectStore.setState({ name: 'Songs', handleKey: 'songs-key', isSaving: false, saveProject });
});

afterEach(() => {
    _resetCoreModeForTests();
    useCoreRuntime.setState({ binding: null, status: 'idle' });
    useProjectStore.setState({ name: null, handleKey: null, saveProject: real });
    vi.clearAllMocks();
});

describe('saving the song', () => {
    it('writes nothing into a remembered project on the core, and says where the work is', async () => {
        _resetCoreModeForTests(true);
        // An engine that is there, with no plugin to ask.
        const session = { status: 'live', patch: docFromLines(['node osc audio.sine']), kinds: new Map(), request: vi.fn() };
        useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
        saveProjectNow();
        expect(saveProject).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Saved', expect.objectContaining({ description: expect.stringContaining('writes each edit') })));

        useProjectStore.setState({ name: null, handleKey: null });
        saveProjectNow();
        expect(useNewProjectDialog.getState().intent).toBeNull();
    });

    it('says nothing was saved on the core when the engine is not connected', async () => {
        _resetCoreModeForTests(true);
        saveProjectNow();
        expect(saveProject).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(toasts.warning).toHaveBeenCalledWith('Not saved: the engine is not connected', expect.anything()));
        expect(toasts.success).not.toHaveBeenCalled();
    });

    it('saves into the open project off the core', () => {
        _resetCoreModeForTests(false);
        saveProjectNow();
        expect(saveProject).toHaveBeenCalledTimes(1);
    });
});
