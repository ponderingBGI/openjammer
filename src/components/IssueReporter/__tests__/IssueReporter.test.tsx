/**
 * The issue reporter: the open seam, a switch per part and one for all,
 * remembered; the preview is exactly what Copy copies and Send sends; a
 * report too long for a link goes by the clipboard and the dialog says so;
 * keys and home folders never reach it.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react';
import { IssueReporter, REPORT_PARTS_KEY } from '../IssueReporter';
import { useLogStore } from '../../../store/logStore';
import { useAudioStore } from '../../../store/audioStore';
import { toast } from 'sonner';
import { MAX_ISSUE_URL, MAX_TITLE, PASTE_BODY } from '../../../utils/diagnostics';
import { setKnownHome } from '../../../utils/redact';

const preview = () => document.querySelector('.oj-code')?.textContent ?? '';
const openReporter = () => {
    render(<IssueReporter />);
    act(() => {
        fireEvent(window, new CustomEvent('openjammer:report-issue'));
    });
};
const part = (name: string) => screen.getByRole('checkbox', { name });
const ready = () => waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled());
/** A tab Send reserves with `window.open`; what it loads is the issue sent. */
function fakeTab(onLoad?: () => void) {
    const replace = vi.fn((_url: string) => onLoad?.());
    return { closed: false, opener: window as unknown, location: { replace } };
}
type Tab = ReturnType<typeof fakeTab>;
const openTab = (tab: Tab | null, onOpen?: () => void) =>
    vi.spyOn(window, 'open').mockImplementation(() => {
        onOpen?.();
        return tab as unknown as Window;
    });
const loaded = (tab: Tab) => new URL(String(tab.location.replace.mock.calls.at(-1)![0]));
const sentBody = (tab: Tab) => loaded(tab).searchParams.get('body');

let clipboard: string[];
beforeEach(() => {
    clipboard = [];
    localStorage.removeItem(REPORT_PARTS_KEY);
    Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: vi.fn(async (text: string) => void clipboard.push(text)) },
    });
});
afterEach(() => {
    cleanup();
    useLogStore.getState().clear();
    localStorage.removeItem(REPORT_PARTS_KEY);
    vi.restoreAllMocks();
});

describe('IssueReporter', () => {
    it('stays closed until the report-issue event fires', () => {
        render(<IssueReporter />);
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens with every part on, and a cleaned preview', async () => {
        useLogStore.getState().append({ level: 'Error', source: 'Ui', scope: 'audio', message: 'open /Users/milo/x.wav failed (token=ghp_DEADBEEF0123)' });
        openReporter();
        await ready();
        expect(screen.getByRole('dialog', { name: /report a problem/i })).toBeInTheDocument();
        for (const name of ['App', 'System', 'Engine', 'Audio', 'MIDI', 'Plugins', 'Kinds', 'Patch shape', 'Settings', 'Recent errors', 'Log']) {
            expect(part(name)).toBeChecked();
            expect(preview()).toContain(`## ${name}`);
        }
        expect(part('All')).toBeChecked();
        expect(preview()).toContain('open ~/<a file> failed');
        expect(preview()).not.toContain('/Users/milo/');
        expect(preview()).not.toContain('ghp_DEADBEEF0123');
        expect(preview()).toContain('- Keyboard mode: 1 (editing)');
    });

    it('leaves out a part switched off, and remembers it', async () => {
        openReporter();
        await ready();
        fireEvent.click(part('Audio'));
        expect(preview()).not.toContain('## Audio');
        expect(preview()).toContain('## MIDI');
        expect(part('All')).not.toBeChecked();
        expect(screen.getByText('10 of 11')).toBeInTheDocument();
        expect(JSON.parse(localStorage.getItem(REPORT_PARTS_KEY)!)).toMatchObject({ audio: false, midi: true });
        cleanup();
        openReporter();
        await ready();
        expect(part('Audio')).not.toBeChecked();
        expect(preview()).not.toContain('## Audio');
    });

    it('switches every part off and on with All', async () => {
        openReporter();
        await ready();
        fireEvent.click(part('All'));
        expect(preview()).not.toMatch(/^## (?!What happened)/m);
        expect(screen.getByText('0 of 11')).toBeInTheDocument();
        fireEvent.click(part('All'));
        expect(preview()).toContain('## App');
        expect(preview()).toContain('## Log');
        expect(part('All')).toBeChecked();
    });

    it('sends and copies exactly the preview', async () => {
        const tab = fakeTab();
        openTab(tab);
        openReporter();
        await ready();
        fireEvent.change(screen.getByPlaceholderText('Short summary of the problem'), { target: { value: 'No sound' } });
        fireEvent.click(part('Log'));
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(tab.location.replace).toHaveBeenCalledTimes(1));
        expect(tab.opener).toBeNull();
        expect(sentBody(tab)).toBe(preview());
        expect(loaded(tab).searchParams.get('title')).toBe('No sound');
        expect(screen.queryByText('The issue did not open')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        await waitFor(() => expect(clipboard).toEqual([preview()]));
        expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    it('says so when Copy cannot copy', async () => {
        (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('denied'));
        openReporter();
        await ready();
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        await waitFor(() => expect(screen.getByText('Could not copy')).toBeInTheDocument());
    });

    it('sends a report too long for a link by the clipboard, copying before it opens the issue, and says so', async () => {
        for (let i = 0; i < 200; i++) useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'app', message: `event ${i} ${'x'.repeat(60)}` });
        const order: string[] = [];
        (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockImplementation(async (text: string) => {
            order.push('copying');
            await new Promise((resolve) => setTimeout(resolve, 10));
            clipboard.push(text);
            order.push('copied');
        });
        const tab = fakeTab(() => order.push('load'));
        openTab(tab, () => order.push('reserve'));
        openReporter();
        await ready();
        expect(screen.getByText('Too long for a link')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(tab.location.replace).toHaveBeenCalledTimes(1));
        // The tab is taken in the click, before the clipboard is waited for;
        // the issue is loaded in it once the report is copied.
        expect(order).toEqual(['reserve', 'copying', 'copied', 'load']);
        expect(sentBody(tab)).toBe(PASTE_BODY);
        await waitFor(() => expect(screen.getByText('Copied')).toBeInTheDocument());
        expect(screen.getByText('Paste it into the issue that opened.')).toBeInTheDocument();
        expect(clipboard).toEqual([preview()]);
        // Short enough again, it goes by the link.
        fireEvent.click(part('Log'));
        expect(screen.queryByText('Paste it into the issue that opened.')).toBeNull();
    });

    it('when the long report cannot be copied, opens no empty issue: it says to copy it by hand and offers the issue', async () => {
        for (let i = 0; i < 200; i++) useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'app', message: `event ${i} ${'x'.repeat(60)}` });
        (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('denied'));
        const tab = Object.assign(fakeTab(), { close: vi.fn() });
        openTab(tab);
        openReporter();
        await ready();
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText('Could not copy')).toBeInTheDocument());
        expect(tab.location.replace).not.toHaveBeenCalled();
        expect(tab.close).toHaveBeenCalled();
        expect(screen.getByText('Select the report below and copy it.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open the issue' })).toBeInTheDocument();
        expect(screen.queryByText(/opened/)).toBeNull();
    });

    it('keeps a Send of an earlier opening out of the next one', async () => {
        for (let i = 0; i < 200; i++) useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'app', message: `event ${i} ${'x'.repeat(60)}` });
        let finish: () => void = () => {};
        (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockImplementationOnce(
            (text: string) =>
                new Promise<void>((resolve) => {
                    finish = () => {
                        clipboard.push(text);
                        resolve();
                    };
                }),
        );
        openTab(fakeTab());
        openReporter();
        await ready();
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        act(() => {
            fireEvent(window, new CustomEvent('openjammer:report-issue'));
        });
        await ready();
        await act(async () => {
            finish();
        });
        expect(screen.getByText('Too long for a link')).toBeInTheDocument();
        expect(screen.queryByText('Copied')).toBeNull();
        expect(screen.queryByText('Paste it into the issue that opened.')).toBeNull();
    });

    describe('a Send that finishes after a newer one', () => {
        const longLog = () => {
            for (let i = 0; i < 200; i++) useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'app', message: `event ${i} ${'x'.repeat(60)}` });
        };
        /** The next clipboard write waits until `settle` is called. */
        const holdNextCopy = () => {
            let settle: (ok: boolean) => void = () => {};
            (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockImplementationOnce(
                () =>
                    new Promise<void>((resolve, reject) => {
                        settle = (ok) => (ok ? resolve() : reject(new Error('denied')));
                    }),
            );
            return (ok: boolean) => settle(ok);
        };

        it('from an earlier opening does not overwrite the newer result', async () => {
            longLog();
            openTab(fakeTab());
            const settleOld = holdNextCopy();
            openReporter();
            await ready();
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
            act(() => {
                fireEvent(window, new CustomEvent('openjammer:report-issue'));
            });
            await ready();
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            await waitFor(() => expect(screen.getByText('Paste it into the issue that opened.')).toBeInTheDocument());
            await act(async () => {
                settleOld(false);
            });
            expect(screen.getByText('Paste it into the issue that opened.')).toBeInTheDocument();
            expect(screen.queryByText('Could not copy')).toBeNull();
        });

        it('in the same opening does not overwrite the newer result, and closes the tab it took', async () => {
            longLog();
            const first = Object.assign(fakeTab(), { close: vi.fn() });
            const second = fakeTab();
            vi.spyOn(window, 'open').mockReturnValueOnce(first as unknown as Window).mockReturnValueOnce(second as unknown as Window);
            const settleOld = holdNextCopy();
            openReporter();
            await ready();
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            await waitFor(() => expect(screen.getByText('Paste it into the issue that opened.')).toBeInTheDocument());
            await act(async () => {
                settleOld(false);
            });
            expect(screen.getByText('Paste it into the issue that opened.')).toBeInTheDocument();
            expect(screen.queryByText('Could not copy')).toBeNull();
            expect(second.location.replace).toHaveBeenCalledTimes(1);
            expect(first.location.replace).not.toHaveBeenCalled();
            expect(first.close).toHaveBeenCalled();
        });
    });

    it('keeps a very long title within a link', async () => {
        const tab = fakeTab();
        openTab(tab);
        openReporter();
        await ready();
        fireEvent.change(screen.getByPlaceholderText('Short summary of the problem'), { target: { value: 'é'.repeat(3000) } });
        fireEvent.click(part('All'));
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(tab.location.replace).toHaveBeenCalledTimes(1));
        const url = String(tab.location.replace.mock.calls[0]![0]);
        expect(url.length).toBeLessThan(MAX_ISSUE_URL);
        expect(new URL(url).searchParams.get('title')).toHaveLength(MAX_TITLE);
    });

    describe('when the issue does not open', () => {
        const longLog = () => {
            for (let i = 0; i < 200; i++) useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'app', message: `event ${i} ${'x'.repeat(60)}` });
        };
        const openLink = () => screen.getByRole('link', { name: 'Open the issue' });

        it('a blocked tab for a long report: copied, never "opened", and the issue as a link', async () => {
            longLog();
            openTab(null);
            openReporter();
            await ready();
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            await waitFor(() => expect(screen.getByText('The issue did not open')).toBeInTheDocument());
            expect(clipboard).toEqual([preview()]);
            expect(screen.getByText('Copied')).toBeInTheDocument();
            expect(screen.queryByText('Paste it into the issue that opened.')).toBeNull();
            expect(openLink()).toHaveAttribute('href', expect.stringContaining('github.com'));
            expect(new URL(openLink().getAttribute('href')!).searchParams.get('body')).toBe(PASTE_BODY);
            expect(openLink()).toHaveAttribute('rel', 'noopener noreferrer');
            expect(openLink()).not.toHaveAttribute('title');
        });

        it('a blocked tab for a long report that could not be copied says to copy it, and offers the issue', async () => {
            longLog();
            (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('denied'));
            openTab(null);
            openReporter();
            await ready();
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            await waitFor(() => expect(screen.getByText('Could not copy')).toBeInTheDocument());
            expect(screen.getByText('Select the report below and copy it.')).toBeInTheDocument();
            expect(openLink()).toBeInTheDocument();
        });

        it('a blocked tab for a short report offers the issue with the report in it', async () => {
            openTab(null);
            openReporter();
            await ready();
            fireEvent.click(part('Log'));
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            await waitFor(() => expect(screen.getByText('The issue did not open')).toBeInTheDocument());
            expect(new URL(openLink().getAttribute('href')!).searchParams.get('body')).toBe(preview());
            expect(screen.queryByText('Copied')).toBeNull();
        });

        it('a tab closed while the report was copied is not said to have opened', async () => {
            longLog();
            const tab = fakeTab();
            (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockImplementation(async (text: string) => {
                tab.closed = true;
                clipboard.push(text);
            });
            openTab(tab);
            openReporter();
            await ready();
            fireEvent.click(screen.getByRole('button', { name: 'Send' }));
            await waitFor(() => expect(screen.getByText('The issue did not open')).toBeInTheDocument());
            expect(tab.location.replace).not.toHaveBeenCalled();
            expect(screen.queryByText('Paste it into the issue that opened.')).toBeNull();
        });

        it('in the desktop app, opens the issue in the system browser, with no popup, and says so when it cannot', async () => {
            const openUrl = vi.fn(async (_url: string) => {});
            (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { opener: { openUrl } };
            const popup = openTab(null);
            try {
                openReporter();
                await ready();
                fireEvent.click(screen.getByRole('button', { name: 'Send' }));
                await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
                expect(popup).not.toHaveBeenCalled();
                expect(new URL(openUrl.mock.calls[0]![0]).searchParams.get('body')).toBe(preview());
                expect(screen.queryByText('The issue did not open')).toBeNull();

                openUrl.mockRejectedValueOnce(new Error('refused'));
                fireEvent.click(screen.getByRole('button', { name: 'Send' }));
                await waitFor(() => expect(screen.getByText('The issue did not open')).toBeInTheDocument());
                fireEvent.click(openLink());
                expect(openUrl).toHaveBeenCalledTimes(3);
                expect(popup).not.toHaveBeenCalled();
            } finally {
                delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
            }
        });
    });

    it('quotes only errors shown in fixed words, and counts the rest', async () => {
        toast.error('Sound stopped');
        toast.error('“Secret Song.oj” could not be imported');
        toast.warning('Exported to /home/alice/Exports', { description: 'Secret Song' });
        openReporter();
        await ready();
        expect(preview()).toContain('- Shown (error): Sound stopped');
        expect(preview()).toMatch(/- \d+ more errors? shown, left out/);
        expect(preview()).not.toContain('Secret Song');
        expect(preview()).not.toContain('Exports');
    });

    it('never carries a key kept in settings or storage, whatever its shape', async () => {
        const keys = ['sk-ant-api03-SETTINGSKEY1234567890', 'plainSETTINGSKEYvalue', 'SETTINGSKEY9f86d081884c7d659a2feaa0c55ad015'];
        localStorage.setItem('openjammer-model-catalog', JSON.stringify({ state: { providerKeys: { anthropic: keys[0] } } }));
        localStorage.setItem('OPENJAMMER_PROVIDER_KEY', keys[0]!);
        useAudioStore.getState().setDeviceInfo({ deviceLabel: `USB token=${keys[1]}` });
        useLogStore.getState().append({ level: 'Warn', source: 'Ui', scope: 'ai', message: `ANTHROPIC_API_KEY=${keys[1]} refused`, fields: { apiKey: keys[1], providerKeys: { anthropic: keys[1] }, secret: keys[2] } });
        useLogStore.getState().append({ level: 'Warn', source: 'Ui', scope: 'ai', message: `GET /v1?client_secret=${keys[2]}` });
        openReporter();
        await ready();
        expect(preview()).not.toContain('SETTINGSKEY');
        localStorage.removeItem('openjammer-model-catalog');
        localStorage.removeItem('OPENJAMMER_PROVIDER_KEY');
        useAudioStore.getState().setDeviceInfo({ deviceLabel: '' });
    });

    it('does NOT show "Reveal log file" in a plain browser (no Tauri opener)', async () => {
        openReporter();
        await ready();
        expect(screen.queryByText(/Reveal log file/i)).toBeNull();
    });

    it('in the desktop app, waits for the home folder before Copy and Send, whatever parts are kept', async () => {
        localStorage.setItem(REPORT_PARTS_KEY, JSON.stringify({ app: false, system: false }));
        let giveHome: (home: string) => void = () => {};
        const home = new Promise<string>((resolve) => {
            giveHome = resolve;
        });
        (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { path: { homeDir: () => home } };
        useLogStore.getState().append({ level: 'Error', source: 'Ui', scope: 'audio', message: 'quinn opened the mixer' });
        try {
            openReporter();
            expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled();
            expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
            await act(async () => {
                giveHome('/home/quinn');
                await home;
            });
            await ready();
            expect(preview()).toContain('opened the mixer');
            expect(preview()).not.toContain('quinn');
        } finally {
            delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
            setKnownHome(null);
        }
    });

    describe('in the desktop app', () => {
        const desktop = (bridge: Record<string, unknown>) => {
            (window as unknown as { __TAURI__?: unknown }).__TAURI__ = bridge;
        };
        afterEach(() => {
            delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
            setKnownHome(null);
        });

        it('exports the Log alone once the home folder is read, without waiting for the rest', async () => {
            localStorage.setItem(REPORT_PARTS_KEY, JSON.stringify({ ...Object.fromEntries(['app', 'system', 'engine', 'audio', 'midi', 'plugins', 'kinds', 'patch', 'settings', 'errors'].map((id) => [id, false])) }));
            desktop({ path: { homeDir: async () => '/home/quinn' }, core: { invoke: () => new Promise(() => {}) } });
            useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'audio', message: 'quinn opened the mixer' });
            openReporter();
            await ready();
            expect(preview()).toContain('opened the mixer');
            expect(preview()).not.toContain('quinn');
        });

        it('still waits for the rest when App or System is kept', async () => {
            desktop({ path: { homeDir: async () => '/home/quinn' }, core: { invoke: () => new Promise(() => {}) } });
            openReporter();
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 50));
            });
            expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
        });

        it('when the home folder cannot be read, leaves out the log lines and says so', async () => {
            desktop({ path: { homeDir: async () => Promise.reject(new Error('no home')) } });
            useLogStore.getState().append({ level: 'Error', source: 'Ui', scope: 'audio', message: 'quinn opened the mixer' });
            openReporter();
            await ready();
            expect(preview()).not.toContain('quinn');
            expect(preview()).toContain('left out: the home folder could not be read');
        });
    });

    it('closes on Escape', async () => {
        openReporter();
        await ready();
        const dialog = screen.getByRole('dialog');
        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
