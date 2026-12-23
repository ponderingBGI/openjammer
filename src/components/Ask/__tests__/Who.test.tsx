/** Signing in with a ChatGPT plan, from the field an ask waits in. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAccount } from '../../../ai/ask/account';
import { Who } from '../Who';

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useAccount.setState({ account: null });
});

function desktop(answers: Record<string, () => unknown>) {
    vi.stubGlobal('__TAURI__', { core: { invoke: async (command: string) => answers[command]?.() } });
    vi.stubGlobal('fetch', async () => new Response('{"models":[]}'));
}

it('tells the person once that their plan pays, and has the account by then', async () => {
    desktop({ chatgpt_sign_in: () => true, chatgpt_token: () => 'a1' });
    const done = vi.fn();
    render(<Who onDone={done} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
    const gotIt = await screen.findByRole('button', { name: 'Got it' });
    expect(useAccount.getState().account?.service).toBe('chatgpt');
    expect(done).not.toHaveBeenCalled();
    fireEvent.click(gotIt);
    expect(done).toHaveBeenCalled();
});

it('goes straight on when the plan was used here before', async () => {
    desktop({ chatgpt_sign_in: () => false, chatgpt_token: () => 'a1' });
    const done = vi.fn();
    render(<Who onDone={done} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
});

it('says why it did not work, and can be tried again', async () => {
    desktop({ chatgpt_sign_in: () => Promise.reject('ChatGPT did not let Openjammer in.') });
    render(<Who onDone={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue with ChatGPT' }));
    expect((await screen.findByRole('alert')).textContent).toBe('ChatGPT did not let Openjammer in.');
    expect(screen.getByRole('button', { name: 'Continue with ChatGPT' })).toBeTruthy();
});

it('is not offered in a page, which cannot keep it safe', () => {
    render(<Who onDone={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Continue with ChatGPT' })).toBeNull();
});
