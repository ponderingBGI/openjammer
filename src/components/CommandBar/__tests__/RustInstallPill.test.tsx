/**
 * The assistant's message while its `write_node` waits for the Rust install:
 * one tinted pill that fills as it goes, and no dots beside it. Gone once
 * the wait ends, and only on the message whose `write_node` still waits.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ChatMessage } from '../ChatMessage';
import { useRustWait } from '../../../core/rustWait';
import type { ConversationEntry } from '../../../store/agentSessionStore';

const streaming = { id: 'a1', role: 'assistant', markdown: '', actions: [{ name: 'write_node', summary: 'asking the engine…', ok: true, pending: true }], streaming: true } as unknown as ConversationEntry;

afterEach(() => {
    cleanup();
    useRustWait.setState({ fraction: null });
});

const pill = () => document.querySelector('[data-rust-install]') as HTMLElement | null;

describe('the Rust install on the assistant\'s message', () => {
    it('is one tinted pill that fills as it goes, with no dots', () => {
        render(<ChatMessage entry={streaming} />);
        expect(pill()).toBeNull();
        act(() => useRustWait.setState({ fraction: 0.42 }));
        expect(pill()!.textContent).toBe('Rust 42%');
        expect(pill()!.className).toContain('oj-status-pill--info');
        expect(pill()!.getAttribute('role')).toBe('progressbar');
        expect(pill()!.getAttribute('aria-valuenow')).toBe('42');
        expect(pill()!.style.getPropertyValue('--rust-done')).toBe('42%');
        expect(pill()!.hasAttribute('title')).toBe(false);
        expect(document.querySelector('.command-bar-dots')).toBeNull();
        act(() => useRustWait.setState({ fraction: null }));
        expect(pill()).toBeNull();
    });

    it('stays on the message whose write_node still waits, and is not on a message that is done', () => {
        useRustWait.setState({ fraction: 0.5 });
        const waits = { ...streaming, streaming: false, actions: [{ name: 'write_node', summary: 'asking the engine…', ok: true, pending: true }] } as ConversationEntry;
        const { unmount } = render(<ChatMessage entry={waits} />);
        expect(pill()!.textContent).toBe('Rust 50%');
        unmount();
        render(<ChatMessage entry={{ ...streaming, streaming: false, actions: [{ name: 'write_node', summary: 'Written.', ok: true }] } as ConversationEntry} />);
        expect(pill()).toBeNull();
    });

    it('is not on another message that streams meanwhile (after New, say)', () => {
        useRustWait.setState({ fraction: 0.5 });
        render(<ChatMessage entry={{ ...streaming, actions: [] } as unknown as ConversationEntry} />);
        expect(pill()).toBeNull();
        // Its own dots stay.
        expect(document.querySelector('.command-bar-dots')).toBeTruthy();
    });
});
