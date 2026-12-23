/**
 * U4 — Ctrl+S and New Project do something.
 *
 * `openjammer:new-project` was dispatched from three places and subscribed from
 * none, so Settings advertised Ctrl+S as "Save Project" and the app answered
 * with nothing at all (UX-INV Q4, FH-1 F12). These pin the direct call that
 * replaced it, on each engine a page can run on.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { AppMenuBar } = await import('../AppMenuBar');
const { requestNewProject } = await import('../newProjectDialog');
const { useProjectStore } = await import('../../../store/projectStore');
const { useWebProject } = await import('../../../core/web/webProjectStore');

beforeEach(() => {
    useProjectStore.setState({ isSupported: true, name: null, handleKey: null, isLoading: false });
    localStorage.clear();
});
afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    useWebProject.setState({ actions: null });
});

describe('Save is discoverable before it is usable', () => {
    it('is in the File menu of a served patch', () => {
        window.history.replaceState(null, '', '/?core=1');
        render(<AppMenuBar />);
        act(() => { fireEvent.click(screen.getByRole('button', { name: 'File' })); });
        expect(screen.getByText('Save Project')).toBeInTheDocument();
    });
});

/*
 * HA-15. The rule the codebase writes down in `confirmFocus.ts` — a question is
 * asked IN the app, never with a native dialog that blocks the main thread and
 * takes the keyboard off a sounding instrument — applied to the one store that
 * was still breaking it.
 */
describe('the project store asks nothing natively', () => {
    it('has no prompt() or confirm() left in it', () => {
        const source = readFileSync(resolve(process.cwd(), 'src/store/projectStore.ts'), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/\/\/.*$/gm, '');
        expect(/(?<![.\w])(confirm|alert|prompt)\s*\(/.test(source)).toBe(false);
    });

    it('never silently overwrites a song when nobody can be asked', async () => {
        // No `confirmOverwrite` supplied ⇒ fail closed, not overwrite.
        const state = useProjectStore.getState();
        const picker = vi.fn().mockResolvedValue({
            name: 'Songs',
            getFileHandle: vi.fn().mockResolvedValue({}),
        });
        vi.stubGlobal('showDirectoryPicker', picker);
        useProjectStore.setState({ isLoading: false });

        await expect(state.createProject({ name: 'Mine' })).rejects.toThrow(/already contains a project/);
        vi.unstubAllGlobals();
    });
});

describe('New Project', () => {
    it('asks the desktop app for a folder', () => {
        window.history.replaceState(null, '', '/?core=1&desktop=1');
        const invoke = vi.fn(async () => '/music/new/new.oj');
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: vi.fn() } };
        act(() => requestNewProject());
        expect(invoke).toHaveBeenCalledWith('core_project', { choice: 'new' });
    });

    it('makes one at once on the engine in the page', () => {
        window.history.replaceState(null, '', '/?core=web');
        const create = vi.fn(async () => {});
        useWebProject.setState({ actions: { create } as never });
        act(() => requestNewProject());
        expect(create).toHaveBeenCalledTimes(1);
    });

    it('makes nothing for an engine behind a door, which serves the patch it was started on', () => {
        window.history.replaceState(null, '', '/?core=1&engine=127.0.0.1:1#w');
        const create = vi.fn(async () => {});
        useWebProject.setState({ actions: { create } as never });
        act(() => requestNewProject());
        expect(create).not.toHaveBeenCalled();
    });
});
