/**
 * "Across computers" in the collaboration control: the link's state in a
 * tinted pill (never a dot), the edits held back with the kinds to let
 * through, and the setting.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCoreRemote } from '../../../core/coreRemoteStore';
import { RemoteLinkSection } from '../RemoteLinkSection';

const initial = useCoreRemote.getState();

afterEach(() => useCoreRemote.setState(initial, true));

describe('Across computers', () => {
    it('offers to invite or join, and says what a guest can do and who sees the address, on screen', () => {
        render(<RemoteLinkSection />);
        expect(screen.getByRole('button', { name: 'Invite' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Join' })).toBeTruthy();
        // A warning a person must read before linking is visible text, not a hover.
        const warning = screen.getByText(/They can change this song, not your files or sound devices\. They and Google, whose server connects you, see your IP address\./);
        expect(warning.closest('[hidden]')).toBeNull();
        // The server's name and what is saved here are its explanation.
        expect(warning.getAttribute('aria-describedby')).toBeTruthy();
        const description = document.getElementById(warning.getAttribute('aria-describedby')!)!.textContent!;
        expect(description).toMatch(/stun\.l\.google\.com/);
        expect(description).toMatch(/what you take is saved on this computer/);
    });

    it('keeps the guest warning on screen while the invitation is out, and drops it once linked', () => {
        useCoreRemote.setState({ status: 'inviting', invitation: 'oj-invite-1.abc' });
        const { unmount } = render(<RemoteLinkSection />);
        expect(screen.getByText(/They can change this song/)).toBeTruthy();
        expect(screen.getByRole('button', { name: /Copy/ })).toBeTruthy();
        unmount();
        useCoreRemote.setState({ status: 'linked', peerName: 'Ann' });
        render(<RemoteLinkSection />);
        expect(screen.queryByText(/They can change this song/)).toBeNull();
    });

    it('shows who it is linked to in a pill, the edits held back, and lets a kind through', () => {
        const letThrough = vi.fn();
        useCoreRemote.setState({
            status: 'linked',
            peerName: 'Ann',
            held: [{ kind: 'clap.com.acme.verb', count: 3 }],
            dropped: { 'not-allowed': 2 },
            letThrough,
        });
        const { container } = render(<RemoteLinkSection />);
        const pill = screen.getByText('Linked to Ann');
        expect(pill.className).toContain('oj-status-pill--ok');
        expect(screen.getByText('3 edits from Ann held back')).toBeTruthy();
        // Letting it through runs code here: said where the button is, not in a hover.
        expect(screen.getByText(/Let through, it runs on this computer/)).toBeTruthy();
        expect(screen.getByText(/2 messages from Ann dropped/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Let clap.com.acme.verb through (3)' }));
        expect(letThrough).toHaveBeenCalledWith('clap.com.acme.verb');
        expect(screen.getByRole('button', { name: 'Leave' })).toBeTruthy();
        // No status dot anywhere: state is words in a pill.
        expect(container.querySelector('[class*="dot"]')).toBeNull();
    });

    it('says what this engine refused and which of this side\'s edits could not be sent, apart from what was dropped', () => {
        useCoreRemote.setState({ status: 'linked', peerName: 'Ann', dropped: { refused: 2 }, unsent: 1 });
        render(<RemoteLinkSection />);
        expect(screen.getByText(/Your engine refused 2 edits or sample pieces from Ann\. Link again to match copies\./)).toBeTruthy();
        expect(screen.getByText(/1 edit of yours not sent: their copy differs there\./)).toBeTruthy();
        expect(screen.queryByText(/dropped/)).toBeNull();
    });

    it('says in a few words that only they change their generators, with the reason in its hint', () => {
        useCoreRemote.setState({ status: 'linked', peerName: 'Ann', notTaken: 1 });
        const { unmount } = render(<RemoteLinkSection />);
        const note = screen.getByText('Only Ann changes their generators.');
        const description = document.getElementById(note.getAttribute('aria-describedby')!)!.textContent!;
        expect(description).toMatch(/keys and plan of the computer it is on/);
        // Not counted with what was dropped or refused here.
        expect(screen.queryByText(/dropped|refused/)).toBeNull();
        unmount();
        useCoreRemote.setState({ notTaken: 3 });
        render(<RemoteLinkSection />);
        expect(screen.getByText('Only Ann changes their generators (3).')).toBeTruthy();
    });

    it('says a lost link in words and offers a fresh invitation', () => {
        useCoreRemote.setState({ status: 'lost', detail: 'Ann left.', peerName: 'Ann' });
        render(<RemoteLinkSection />);
        expect(screen.getByText('Lost').className).toContain('oj-status-pill--warn');
        expect(screen.getByText('Ann left.')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Invite again' })).toBeTruthy();
    });

    it('asks before their plugins run here, unless that is turned off', () => {
        const setHold = vi.fn();
        useCoreRemote.setState({ setHoldUnpinnedKinds: setHold });
        render(<RemoteLinkSection />);
        const toggle = screen.getByRole('checkbox', { name: /Ask before their plugins run here/ });
        expect(toggle).toHaveAccessibleDescription(/waits until you let it through: it would run on your computer/);
        expect((toggle as HTMLInputElement).checked).toBe(true);
        fireEvent.click(toggle);
        expect(setHold).toHaveBeenCalledWith(false);
    });
});
