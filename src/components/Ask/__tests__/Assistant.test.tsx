/** Having a program of one's own do the asking, and saying how far it may reach. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ask, useQuestions } from '../../../ai/assistant/allow';
import { useReach } from '../../../ai/assistant/shell';
import { remembered, useAccount } from '../../../ai/ask/account';
import { AskAgent } from '../AskAgent';
import { Who } from '../Who';

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
    useAccount.setState({ account: null });
    useReach.setState({ here: [], folder: null, unasked: false });
    useQuestions.setState({ questions: [] });
});

function desktop(answers: Record<string, (args: Record<string, unknown>) => unknown> = {}) {
    let now = { here: ['claude', 'pi'], folder: null as string | null, unasked: false };
    const set = (more: Partial<typeof now>) => (now = { ...now, ...more });
    const all: typeof answers = {
        assistant_state: () => now,
        assistant_folder: () => set({ folder: '/home/me/Work' }),
        assistant_sandbox: () => set({ folder: null, unasked: false }),
        assistant_models: ({ who }) => (who === 'claude' ? [{ id: 'fable', name: 'Fable 5.2' }, { id: 'opus', name: 'Opus' }, { id: 'sonnet', name: 'Sonnet' }] : []),
        assistant_unasked: ({ on }) => set({ unasked: on === true }),
        ...answers,
    };
    vi.stubGlobal('__TAURI__', { core: { invoke: async (command: string, args = {}) => all[command]?.(args) ?? null }, event: { listen: async () => () => {} } });
}

it('offers the ones that are on this computer, and has the chosen one again at the next start', async () => {
    desktop();
    render(<Who onDone={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use my Claude Code' }));
    expect(screen.queryByRole('button', { name: 'Use my Codex' })).toBeNull();
    expect(useAccount.getState().account).toEqual({ service: 'claudecode', key: '', model: 'opus' });
    // Those the program lists, found by typing.
    fireEvent.click(screen.getByRole('button', { name: 'Model: Opus' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Find a model' }), { target: { value: 'fab' } });
    expect(await screen.findByRole('option', { name: /^Fable 5.2/ })).toBeTruthy();
    fireEvent.change(screen.getByRole('combobox', { name: 'Find a model' }), { target: { value: 'sonn' } });
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Find a model' }), { key: 'Enter' });
    expect(await remembered()).toEqual({ service: 'claudecode', key: '', model: 'sonnet' });
    fireEvent.click(screen.getByRole('tab', { name: 'Pi' }));
    expect(useAccount.getState().account?.service).toBe('pi');
    fireEvent.click(screen.getByRole('tab', { name: 'Claude Code' }));
    expect(useAccount.getState().account?.model).toBe('sonnet');
    // Looking at the other ways leaves it on.
    fireEvent.click(screen.getByRole('button', { name: 'Use an account or a key' }));
    expect(useAccount.getState().account?.service).toBe('claudecode');
    fireEvent.click(screen.getByRole('button', { name: 'Turn it off' }));
    await waitFor(() => expect(useAccount.getState().account).toBeNull());
    expect(await remembered()).toBeNull();
});

it('has Openjammer alone until a folder is picked, and asks until it is told not to', async () => {
    desktop();
    useAccount.setState({ account: { service: 'pi', key: '', model: '' } });
    render(<Who onDone={() => {}} />);
    expect(screen.queryByText('Act without asking')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'My computer' }));
    expect(await screen.findByText('/home/me/Work')).toBeTruthy();
    const unasked = screen.getByRole<HTMLInputElement>('checkbox', { name: /^Act without asking/ });
    expect(unasked.checked).toBe(false);
    fireEvent.click(unasked);
    await waitFor(() => expect(useReach.getState().unasked).toBe(true));
    fireEvent.click(screen.getByRole('tab', { name: 'Openjammer only' }));
    await waitFor(() => expect(useReach.getState()).toMatchObject({ folder: null, unasked: false }));
});

it('shows what it knows of the person, and forgets what they say', async () => {
    let file = '## You\n- Likes reverb short\n## How you work here\n- Knob 1 is the filter\n';
    desktop({ assistant_memory: () => file, assistant_memory_keep: ({ text }) => void (file = String(text)) });
    useAccount.setState({ account: { service: 'pi', key: '', model: '' } });
    render(<Who onDone={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'What it knows of you 2' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Forget' })[0]!);
    await waitFor(() => expect(screen.queryByText('Likes reverb short')).toBeNull());
    expect(file).toContain('- Knob 1 is the filter');
    expect(file).not.toContain('reverb');
});

it('is not offered in a page, which can start no program', () => {
    render(<Who onDone={() => {}} />);
    expect(screen.queryByRole('button', { name: /^Use my/ })).toBeNull();
});

it('asks at the pebble before it does something on the computer, one thing at a time', async () => {
    render(<AskAgent pebble={{ x: 0, y: 0, width: 1, height: 1 }} work={null} strand={() => {}} />);
    const { signal } = new AbortController();
    const first = ask('Claude Code', 'Bash: ls', signal);
    const second = ask('Claude Code', 'Bash: rm x', signal);
    expect(await screen.findByText('Claude Code asks: Bash: ls')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Let it' }));
    expect(await first).toBe(true);
    expect(await screen.findByText('Claude Code asks: Bash: rm x')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'No' }));
    expect(await second).toBe(false);
});
