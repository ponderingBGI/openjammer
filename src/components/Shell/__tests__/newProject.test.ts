/**
 * U4 — New Project does something.
 *
 * `openjammer:new-project` was dispatched from three places and subscribed from
 * none (UX-INV Q4, FH-1 F12). These pin the direct call that replaced it, on
 * each engine a page can run on.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { requestNewProject } = await import('../newProjectDialog');
const { useWebProject } = await import('../../../core/web/webProjectStore');

beforeEach(() => {
    localStorage.clear();
});
afterEach(() => {
    window.history.replaceState(null, '', '/');
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    useWebProject.setState({ actions: null });
});

describe('the keys of New Project and Open Project Folder', () => {
    const files = async () => (await import('../../../store/keybindingsStore')).keybindingActions.map(({ id }) => id).filter((id) => /^file\.(new|open)$/.test(id));
    afterEach(() => vi.resetModules());

    it('are there in the desktop app, and not in a browser, which keeps them for itself', async () => {
        vi.resetModules();
        expect(await files()).toEqual([]);
        vi.resetModules();
        window.history.replaceState(null, '', '/?core=1&desktop=1');
        expect(await files()).toEqual(['file.new', 'file.open']);
    });
});

describe('New Project', () => {
    it('makes one at once in the desktop app', () => {
        window.history.replaceState(null, '', '/?core=1&desktop=1');
        const invoke = vi.fn(async () => '/music/new/new.oj');
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: vi.fn() } };
        void requestNewProject();
        expect(invoke).toHaveBeenCalledWith('core_new_starter', { starter: 'song', serve: true });
    });

    it('makes one at once on the engine in the page', () => {
        window.history.replaceState(null, '', '/?core=web');
        const create = vi.fn(async () => {});
        useWebProject.setState({ actions: { create } as never });
        void requestNewProject();
        expect(create).toHaveBeenCalledTimes(1);
    });

    it('makes nothing for an engine behind a door, which serves the patch it was started on', () => {
        window.history.replaceState(null, '', '/?core=1&engine=127.0.0.1:1#w');
        const create = vi.fn(async () => {});
        useWebProject.setState({ actions: { create } as never });
        void requestNewProject();
        expect(create).not.toHaveBeenCalled();
    });
});
