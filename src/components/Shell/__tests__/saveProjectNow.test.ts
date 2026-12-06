/**
 * Ctrl/Cmd+S on the core must not write the served patch's projection into a
 * project folder the page remembers; off the core it saves as before.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { _resetCoreModeForTests } from '../../../core/coreSwitch';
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
    useProjectStore.setState({ name: null, handleKey: null, saveProject: real });
    vi.clearAllMocks();
});

describe('saving the song', () => {
    it('writes nothing into a remembered project on the core, and says where the work is', async () => {
        _resetCoreModeForTests(true);
        saveProjectNow();
        expect(saveProject).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Saved', expect.objectContaining({ description: expect.stringContaining('writes each edit') })));

        useProjectStore.setState({ name: null, handleKey: null });
        saveProjectNow();
        expect(useNewProjectDialog.getState().intent).toBeNull();
    });

    it('saves into the open project off the core', () => {
        _resetCoreModeForTests(false);
        saveProjectNow();
        expect(saveProject).toHaveBeenCalledTimes(1);
    });
});
