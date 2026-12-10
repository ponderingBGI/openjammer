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
    it('offers to invite or join, and says what travels and who sees the address', () => {
        render(<RemoteLinkSection />);
        expect(screen.getByRole('button', { name: 'Invite' })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Join' })).toBeTruthy();
        expect(screen.getByText(/each of you sees the other’s IP address/)).toBeTruthy();
        expect(screen.getByText(/stun\.l\.google\.com/)).toBeTruthy();
        expect(screen.getByText(/cannot stop your engine, change your sound devices or send it file commands\. Edits and samples you take are saved on this computer\./)).toBeTruthy();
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
        expect(screen.getByText('3 edits from Ann were held back')).toBeTruthy();
        expect(screen.getByText(/2 messages from Ann were dropped/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Let clap.com.acme.verb through (3)' }));
        expect(letThrough).toHaveBeenCalledWith('clap.com.acme.verb');
        expect(screen.getByRole('button', { name: 'Leave' })).toBeTruthy();
        // No status dot anywhere: state is words in a pill.
        expect(container.querySelector('[class*="dot"]')).toBeNull();
    });

    it('says what this engine refused and which of this side\'s edits could not be sent, apart from what was dropped', () => {
        useCoreRemote.setState({ status: 'linked', peerName: 'Ann', dropped: { refused: 2 }, unsent: 1 });
        render(<RemoteLinkSection />);
        expect(screen.getByText(/Your engine refused 2 edits or pieces of samples from Ann\. A refused edit is not sent again/)).toBeTruthy();
        expect(screen.getByText(/1 of your edits could not be sent: it holds a line break/)).toBeTruthy();
        expect(screen.queryByText(/were dropped/)).toBeNull();
    });

    it('says a lost link in words and offers a fresh invitation', () => {
        useCoreRemote.setState({ status: 'lost', detail: 'Ann left.', peerName: 'Ann' });
        render(<RemoteLinkSection />);
        expect(screen.getByText('Lost').className).toContain('oj-status-pill--warn');
        expect(screen.getByText('Ann left.')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Invite again' })).toBeTruthy();
    });

    it('turns the hold of kinds not pinned off and on', () => {
        const setHold = vi.fn();
        useCoreRemote.setState({ setHoldUnpinnedKinds: setHold });
        render(<RemoteLinkSection />);
        const toggle = screen.getByRole('checkbox', { name: /Hold back kinds this patch does not pin/ });
        expect((toggle as HTMLInputElement).checked).toBe(true);
        fireEvent.click(toggle);
        expect(setHold).toHaveBeenCalledWith(false);
    });
});
