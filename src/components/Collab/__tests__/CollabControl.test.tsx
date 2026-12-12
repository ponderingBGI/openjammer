/**
 * The Share control on the core: who is here as name pills, one link with a
 * Copy that confirms in place, and the one warning that must be read before
 * sharing — on screen, not in a hover.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCorePresence } from '../../../core/corePresenceStore';
import { CollabControl } from '../CollabControl';

const initial = useCorePresence.getState();
const person = (peerId: string, name: string, color: string, remote = false) => ({
    peerId, name, color, remote, cursor: null, viewNodeId: null, selection: [], lastSeen: 0,
});

describe('Share on the core', () => {
    beforeEach(() => {
        _resetCoreModeForTests(true);
        useCorePresence.setState({
            active: true,
            self: person('self', 'Ann', '#3b82f6'),
            peers: [person('p1', 'Cat', '#e07a2f'), person('p2', 'Bob', '#16a34a', true)],
            link: { url: 'http://localhost:5173/?core=1#word', kind: 'page' },
            setName: vi.fn(),
        });
    });
    afterEach(() => {
        useCorePresence.setState(initial, true);
        _resetCoreModeForTests();
    });

    it('says who is here in the trigger, as a count in a pill', () => {
        render(<CollabControl />);
        const trigger = screen.getByRole('button', { name: 'Share: 3 here' });
        expect(trigger.querySelector('.oj-status-pill--ok')?.textContent).toBe('3 here');
    });

    it('shows people as name pills, yours as your name field, a remote person tagged', () => {
        render(<CollabControl />);
        fireEvent.click(screen.getByRole('button', { name: /Share/ }));
        const people = screen.getByRole('list', { name: 'People here' });
        expect(people.textContent).toBe('Your nameyouCatBobremote');
        const name = screen.getByRole('textbox', { name: 'Your name' }) as HTMLInputElement;
        expect(name.value).toBe('Ann');
        fireEvent.change(name, { target: { value: 'Annie' } });
        expect(useCorePresence.getState().setName).toHaveBeenCalledWith('Annie');
    });

    it('keeps who can use the link on screen, and confirms Copy in place', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        render(<CollabControl />);
        fireEvent.click(screen.getByRole('button', { name: /Share/ }));
        expect(screen.getByText('Anyone with this link can edit this patch.')).toBeTruthy();
        const copy = screen.getByRole('button', { name: 'Copy' });
        await act(async () => {
            fireEvent.click(copy);
        });
        expect(writeText).toHaveBeenCalledWith('http://localhost:5173/?core=1#word');
        expect(copy.textContent).toBe('Copied');
    });

    it('carries almost no prose: the panel says what it is in few words', () => {
        render(<CollabControl />);
        fireEvent.click(screen.getByRole('button', { name: /Share/ }));
        const panel = screen.getByRole('dialog', { name: 'Share' });
        const visible = [...panel.querySelectorAll('*')]
            .filter((el) => !el.closest('[hidden]') && el.children.length === 0)
            .map((el) => el.textContent ?? '')
            .join(' ');
        expect(visible.match(/\S+/g)!.length).toBeLessThanOrEqual(50);
    });

    it('offers a link with another computer behind a door, and none with the engine in the page', () => {
        const { unmount } = render(<CollabControl />);
        fireEvent.click(screen.getByRole('button', { name: /Share/ }));
        expect(screen.getByRole('region', { name: 'Another computer' })).toBeTruthy();
        unmount();
        const address = window.location.href;
        window.history.replaceState(null, '', '/?core=web');
        try {
            render(<CollabControl />);
            fireEvent.click(screen.getByRole('button', { name: /Share/ }));
            expect(screen.getByRole('dialog', { name: 'Share' })).toBeTruthy();
            expect(screen.queryByRole('region', { name: 'Another computer' })).toBeNull();
        } finally {
            window.history.replaceState(null, '', address);
        }
    });
});
