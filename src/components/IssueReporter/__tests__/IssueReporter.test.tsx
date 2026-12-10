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
import { PASTE_BODY } from '../../../utils/diagnostics';

const preview = () => document.querySelector('.oj-code')?.textContent ?? '';
const openReporter = () => {
    render(<IssueReporter />);
    act(() => {
        fireEvent(window, new CustomEvent('openjammer:report-issue'));
    });
};
const part = (name: string) => screen.getByRole('checkbox', { name });
const sentBody = (spy: ReturnType<typeof vi.spyOn>) => new URL(String(spy.mock.calls.at(-1)![0])).searchParams.get('body');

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

    it('opens with every part on, and a cleaned preview', () => {
        useLogStore.getState().append({ level: 'Error', source: 'Ui', scope: 'audio', message: 'open /Users/milo/x.wav failed (token=ghp_DEADBEEF0123)' });
        openReporter();
        expect(screen.getByRole('dialog', { name: /report a problem/i })).toBeInTheDocument();
        for (const name of ['App', 'System', 'Engine', 'Audio', 'MIDI', 'Plugins', 'Kinds', 'Patch shape', 'Settings', 'Recent errors', 'Log']) {
            expect(part(name)).toBeChecked();
            expect(preview()).toContain(`## ${name}`);
        }
        expect(part('All')).toBeChecked();
        expect(preview()).toContain('open ~/x.wav failed');
        expect(preview()).not.toContain('/Users/milo/');
        expect(preview()).not.toContain('ghp_DEADBEEF0123');
        expect(preview()).toContain('- Keyboard mode: 1 (editing)');
    });

    it('leaves out a part switched off, and remembers it', () => {
        openReporter();
        fireEvent.click(part('Audio'));
        expect(preview()).not.toContain('## Audio');
        expect(preview()).toContain('## MIDI');
        expect(part('All')).not.toBeChecked();
        expect(screen.getByText('10 of 11')).toBeInTheDocument();
        expect(JSON.parse(localStorage.getItem(REPORT_PARTS_KEY)!)).toMatchObject({ audio: false, midi: true });
        cleanup();
        openReporter();
        expect(part('Audio')).not.toBeChecked();
        expect(preview()).not.toContain('## Audio');
    });

    it('switches every part off and on with All', () => {
        openReporter();
        fireEvent.click(part('All'));
        expect(preview()).not.toMatch(/^## (?!What happened)/m);
        expect(screen.getByText('0 of 11')).toBeInTheDocument();
        fireEvent.click(part('All'));
        expect(preview()).toContain('## App');
        expect(preview()).toContain('## Log');
        expect(part('All')).toBeChecked();
    });

    it('sends and copies exactly the preview', async () => {
        const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
        openReporter();
        fireEvent.change(screen.getByPlaceholderText('Short summary of the problem'), { target: { value: 'No sound' } });
        fireEvent.click(part('Log'));
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(opened).toHaveBeenCalledTimes(1);
        expect(sentBody(opened)).toBe(preview());
        expect(new URL(String(opened.mock.calls[0]![0])).searchParams.get('title')).toBe('No sound');
        fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
        await waitFor(() => expect(clipboard).toEqual([preview()]));
    });

    it('sends a report too long for a link by the clipboard, and says so', async () => {
        for (let i = 0; i < 200; i++) useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'app', message: `event ${i} ${'x'.repeat(60)}` });
        const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
        openReporter();
        expect(screen.getByText('Too long for a link')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        expect(opened).toHaveBeenCalledTimes(1);
        expect(sentBody(opened)).toBe(PASTE_BODY);
        await waitFor(() => expect(screen.getByText('Copied')).toBeInTheDocument());
        expect(screen.getByText('Paste it into the issue that opened.')).toBeInTheDocument();
        expect(clipboard).toEqual([preview()]);
        // Short enough again, it goes by the link.
        fireEvent.click(part('Log'));
        expect(screen.queryByText('Copied')).toBeNull();
    });

    it('says so when the long report cannot be copied', async () => {
        for (let i = 0; i < 200; i++) useLogStore.getState().append({ level: 'Info', source: 'Ui', scope: 'app', message: `event ${i} ${'x'.repeat(60)}` });
        (navigator.clipboard.writeText as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('denied'));
        vi.spyOn(window, 'open').mockImplementation(() => null);
        openReporter();
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await waitFor(() => expect(screen.getByText('Could not copy')).toBeInTheDocument());
    });

    it('never carries a key kept in settings or storage', () => {
        const key = 'sk-ant-api03-SETTINGSKEY1234567890';
        localStorage.setItem('openjammer-model-catalog', JSON.stringify({ state: { providerKeys: { anthropic: key } } }));
        localStorage.setItem('OPENJAMMER_PROVIDER_KEY', key);
        useAudioStore.getState().setDeviceInfo({ deviceLabel: `USB ${key}` });
        useLogStore.getState().append({ level: 'Warn', source: 'Ui', scope: 'ai', message: `OPENJAMMER_PROVIDER_KEY=${key} refused`, fields: { apiKey: key } });
        openReporter();
        expect(preview()).not.toContain('SETTINGSKEY');
        localStorage.removeItem('openjammer-model-catalog');
        localStorage.removeItem('OPENJAMMER_PROVIDER_KEY');
        useAudioStore.getState().setDeviceInfo({ deviceLabel: '' });
    });

    it('does NOT show "Reveal log file" in a plain browser (no Tauri opener)', () => {
        openReporter();
        expect(screen.queryByText(/Reveal log file/i)).toBeNull();
    });

    it('closes on Escape', () => {
        openReporter();
        const dialog = screen.getByRole('dialog');
        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
