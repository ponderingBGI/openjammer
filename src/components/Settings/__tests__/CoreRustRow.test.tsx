/**
 * Settings → About → Engine, in the desktop app: the Rust row. One state pill
 * and one action for each state; the person's install is Settings' own
 * command (the dialog even after a no), never the assistant's; the row
 * follows the app's `core-rust-progress` event; and where the compiler is not
 * fenced in, a warn pill says so through the hint system, never a `title`.
 * Outside the desktop app there is no row.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CoreRustRow } from '../CoreRustRow';
import { megabytes } from '../../../core/coreRust';
import { AboutPanel } from '../AboutPanel';
import type { DesktopBridge } from '../../../core/desktopBridge';
import type { RustState } from '../../../core/desktopEngine';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';

/** The app as the row sees it: its Rust, and every command it was asked. */
function app(start: RustState, answers: Record<string, unknown> = {}) {
    let state = start;
    const asked: string[] = [];
    const listeners = new Set<(s: RustState) => void>();
    const bridge: DesktopBridge = {
        invoke: async <T,>(command: string) => {
            asked.push(command);
            if (command === 'core_rust_state') return state as T;
            if (command in answers) {
                const answer = answers[command];
                if (answer instanceof Error) throw answer;
                return answer as T;
            }
            throw new Error(`not offered: ${command}`);
        },
        listen: async <T,>(event: string, handler: (payload: T) => void) => {
            if (event !== 'core-rust-progress') return () => {};
            const heard = handler as unknown as (s: RustState) => void;
            listeners.add(heard);
            return () => listeners.delete(heard);
        },
    };
    return {
        bridge,
        asked,
        tell(next: RustState) {
            state = next;
            act(() => {
                for (const l of listeners) l(next);
            });
        },
    };
}

const row = () => document.querySelector('[data-rust-row]') as HTMLElement | null;
const pill = () => document.querySelector('[data-rust-state]') as HTMLElement | null;

afterEach(cleanup);

describe('the Rust row', () => {
    it('absent: an idle pill and Install, which asks the app as Settings does', async () => {
        const fake = app({ state: 'absent', confined: true }, { core_rust_install_from_settings: 'yes' });
        render(<CoreRustRow bridge={fake.bridge} />);
        await waitFor(() => expect(row()?.dataset.rustRow).toBe('absent'));
        expect(pill()!.textContent).toBe('None');
        expect(pill()!.className).toContain('oj-status-pill--idle');
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Install' }));
        await waitFor(() => expect(fake.asked).toContain('core_rust_install_from_settings'));
        // Never the assistant's install, whose no is remembered.
        expect(fake.asked).not.toContain('core_rust_install');
    });

    it('installing: the pill fills as the app says, with Cancel', async () => {
        const fake = app({ state: 'absent', confined: true }, { core_rust_cancel: 'cancelled' });
        render(<CoreRustRow bridge={fake.bridge} />);
        await waitFor(() => expect(row()).toBeTruthy());
        fake.tell({ state: 'installing', fraction: 0.375, confined: true });
        expect(row()!.dataset.rustRow).toBe('installing');
        const bar = screen.getByRole('progressbar', { name: 'Installing Rust' });
        expect(bar.getAttribute('aria-valuenow')).toBe('37');
        expect(bar.textContent).toBe('37%');
        expect(bar.style.getPropertyValue('--rust-done')).toBe('37%');
        expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(fake.asked).toContain('core_rust_cancel'));
        fake.tell({ state: 'absent', confined: true });
        expect(row()!.dataset.rustRow).toBe('absent');
    });

    it('installed: an ok pill, its size and Remove', async () => {
        const fake = app({ state: 'installed', version: '1.95.0', bytes: 712_400_000, confined: true }, { core_rust_remove: 'no' });
        render(<CoreRustRow bridge={fake.bridge} />);
        await waitFor(() => expect(row()?.dataset.rustRow).toBe('installed'));
        expect(pill()!.textContent).toBe('Installed');
        expect(pill()!.className).toContain('oj-status-pill--ok');
        expect(document.querySelector('[data-rust-size]')!.textContent).toBe('712 MB');
        fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
        await waitFor(() => expect(fake.asked).toContain('core_rust_remove'));
        expect(screen.queryByRole('button', { name: 'Install' })).toBeNull();
    });

    it('failed: a bad pill with the app\'s sentence in its hint, and Install again', async () => {
        const fake = app({ state: 'failed', sentence: 'the download was cut short', confined: true });
        render(<CoreRustRow bridge={fake.bridge} />);
        await waitFor(() => expect(row()?.dataset.rustRow).toBe('failed'));
        expect(pill()!.textContent).toBe('Failed');
        expect(pill()!.className).toContain('oj-status-pill--bad');
        expect(screen.getByRole('button', { name: 'Install' })).toBeTruthy();
        // The sentence is not shown on the row: it is the pill's hint (kept for a screen reader only).
        const holders = [...row()!.querySelectorAll('*')].filter((el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes('cut short')));
        for (const el of holders) expect(el.closest('.sr-only, [hidden]'), el.outerHTML).toBeTruthy();
        expect(holders.length).toBeGreaterThan(0);
    });

    it('a refused action is one bad pill beside the state\'s own, until the next try or the state changes', async () => {
        const fake = app({ state: 'installed', version: '1.95.0', bytes: 712_400_000, confined: true }, { core_rust_remove: new Error('Rust is being installed or removed in another window of the app') });
        render(<CoreRustRow bridge={fake.bridge} />);
        await waitFor(() => expect(row()?.dataset.rustRow).toBe('installed'));
        fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
        const refused = () => document.querySelector('[data-rust-refused]') as HTMLElement | null;
        await waitFor(() => expect(refused()).toBeTruthy());
        expect(refused()!.textContent).toBe('Refused');
        expect(refused()!.className).toContain('oj-status-pill--bad');
        // Still installed, as it is: its pill, its size and Remove.
        expect(row()!.dataset.rustRow).toBe('installed');
        expect(pill()!.textContent).toBe('Installed');
        expect(document.querySelector('[data-rust-size]')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
        // The other window removed it: the refusal is of a state gone.
        fake.tell({ state: 'absent', confined: true });
        expect(refused()).toBeNull();
        expect(pill()!.textContent).toBe('None');
    });

    it('reads the state only once it listens, so an end said meanwhile is not lost', async () => {
        const fake = app({ state: 'installing', fraction: 0.9, confined: true });
        let listened: () => void = () => {};
        const registered = new Promise<void>((resolve) => {
            listened = resolve;
        });
        const listen = fake.bridge.listen;
        const bridge: DesktopBridge = { ...fake.bridge, listen: async (event, handler) => {
            await registered;
            return listen(event, handler);
        } };
        render(<CoreRustRow bridge={bridge} />);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fake.asked).not.toContain('core_rust_state');
        // It ended before the listening began; the read after it says so.
        fake.tell({ state: 'installed', version: '1.95.0', bytes: 712_400_000, confined: true });
        await act(async () => listened());
        await waitFor(() => expect(row()?.dataset.rustRow).toBe('installed'));
    });

    it('says the compiler is not fenced in with one warn pill, and only then', async () => {
        const fenced = app({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        const { unmount } = render(<CoreRustRow bridge={fenced.bridge} />);
        await waitFor(() => expect(row()).toBeTruthy());
        expect(document.querySelector('[data-rust-unfenced]')).toBeNull();
        unmount();
        const open = app({ state: 'absent', confined: false });
        render(<CoreRustRow bridge={open.bridge} />);
        await waitFor(() => expect(row()).toBeTruthy());
        const warn = document.querySelector('[data-rust-unfenced]') as HTMLElement;
        expect(warn.textContent).toBe('Unfenced');
        expect(warn.className).toContain('oj-status-pill--warn');
    });

    it('uses no status dot and no native title anywhere', async () => {
        for (const state of [
            { state: 'absent', confined: false },
            { state: 'installing', fraction: 0.5, confined: false },
            { state: 'installed', version: '1.95.0', bytes: 7e8, confined: false },
            { state: 'failed', sentence: 'no', confined: false },
        ] as RustState[]) {
            const fake = app(state);
            const { unmount } = render(<CoreRustRow bridge={fake.bridge} />);
            await waitFor(() => expect(row()).toBeTruthy());
            expect(row()!.querySelector('[title]')).toBeNull();
            expect(row()!.querySelector('[class*="dot"]')).toBeNull();
            unmount();
        }
    });

    it('sizes in whole megabytes', () => {
        expect(megabytes(700_000_000)).toBe('700 MB');
        expect(megabytes(712_499_999)).toBe('712 MB');
        expect(megabytes(0)).toBe('1 MB');
    });
});

describe('the Rust row in About', () => {
    beforeEach(() => _resetCoreModeForTests(true));
    afterEach(() => {
        _resetCoreModeForTests(undefined);
        delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    });

    it('is there in the desktop app on the core', async () => {
        const fake = app({ state: 'absent', confined: true });
        (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
            core: { invoke: (command: string) => fake.bridge.invoke(command) },
            event: { listen: async () => () => {} },
        };
        render(<AboutPanel />);
        await waitFor(() => expect(row()).toBeTruthy());
        expect(screen.getByText('Rust')).toBeTruthy();
    });

    it('is not there outside the desktop app', async () => {
        render(<AboutPanel />);
        await act(async () => {});
        expect(row()).toBeNull();
        expect(screen.queryByText('Rust')).toBeNull();
    });
});
