/**
 * "Across computers": link this page's patch with a page on another computer,
 * directly between the two pages (`core/coreRemote.ts`).
 *
 * One person invites and the other joins; two texts are pasted between them,
 * in any chat. Once linked, edits of the patch and its layout go both ways,
 * and the other person shows in the people list and on the canvas, marked
 * remote. Their edits that bring in a kind this patch does not pin are held
 * back here until the person lets that kind through.
 */

import { useState } from 'react';
import { Button, Callout, Textarea, StatusPill, Toggle, type StatusPillStatus } from '@openjammer/oj-ui';
import { droppedCount, useCoreRemote, type RemoteStatus } from '../../core/coreRemoteStore';
import { STUN_SERVER } from '../../core/coreRemoteChannel';

function pill(status: RemoteStatus, name: string | null): { status: StatusPillStatus; text: string } | null {
    switch (status) {
        case 'inviting':
        case 'answering':
        case 'connecting':
            return { status: 'info', text: 'Waiting' };
        case 'linked':
            return { status: 'ok', text: name ? `Linked to ${name}` : 'Linked' };
        case 'lost':
            return { status: 'warn', text: 'Lost' };
        case 'refused':
            return { status: 'bad', text: 'Not linked' };
        default:
            return null;
    }
}

/** Copy a text, saying so for a moment. */
function CopyButton({ text }: { text: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <Button
            variant="secondary"
            onClick={async () => {
                try {
                    await navigator.clipboard.writeText(text);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1500);
                } catch {
                    /* the clipboard may be closed to this page: the text can be selected */
                }
            }}
        >
            {copied ? 'Copied' : 'Copy'}
        </Button>
    );
}

export function RemoteLinkSection() {
    const status = useCoreRemote((s) => s.status);
    const detail = useCoreRemote((s) => s.detail);
    const invitation = useCoreRemote((s) => s.invitation);
    const answer = useCoreRemote((s) => s.answer);
    const peerName = useCoreRemote((s) => s.peerName);
    const held = useCoreRemote((s) => s.held);
    const dropped = useCoreRemote((s) => s.dropped);
    const unsent = useCoreRemote((s) => s.unsent);
    const settings = useCoreRemote((s) => s.settings);
    const { invite, acceptAnswer, join, leave, letThrough, setHoldUnpinnedKinds } = useCoreRemote.getState();
    const [joining, setJoining] = useState(false);
    const [pasted, setPasted] = useState('');
    const [busy, setBusy] = useState(false);

    const shown = pill(status, peerName);
    const who = peerName ?? 'them';
    const heldTotal = held.reduce((sum, h) => sum + h.count, 0);
    const droppedTotal = droppedCount(dropped);
    const refused = dropped.refused ?? 0;
    const ended = status === 'lost' || status === 'refused';

    const run = async (work: () => Promise<void>) => {
        setBusy(true);
        try {
            await work();
        } finally {
            setBusy(false);
        }
    };
    const start = (work: () => Promise<void>) => {
        setPasted('');
        setJoining(false);
        void run(work);
    };

    return (
        <section className="collab-remote" aria-label="Across computers">
            <div className="collab-remote-head">
                <h4 className="collab-remote-title">Across computers</h4>
                {shown && (
                    <StatusPill status={shown.status} title={shown.text}>
                        {shown.text}
                    </StatusPill>
                )}
            </div>

            {status === 'off' && !joining && (
                <>
                    <p className="collab-remote-note">
                        Edit this patch with someone on another computer, page to page. Each of you plays your own engine and hears it on your own machine.
                    </p>
                    <div className="collab-remote-actions">
                        <Button variant="primary" onClick={() => start(invite)} loading={busy} disabled={busy}>
                            Invite
                        </Button>
                        <Button variant="secondary" onClick={() => setJoining(true)} disabled={busy}>
                            Join
                        </Button>
                    </div>
                </>
            )}

            {status === 'off' && joining && (
                <>
                    <label className="collab-field">
                        <span>Paste their invitation</span>
                        <Textarea value={pasted} rows={3} placeholder="oj-invite-1…" onChange={(e) => setPasted(e.target.value)} />
                    </label>
                    <div className="collab-remote-actions">
                        <Button variant="primary" disabled={busy || !pasted.trim()} loading={busy} onClick={() => start(() => join(pasted))}>
                            Make answer
                        </Button>
                        <Button variant="ghost" onClick={() => setJoining(false)}>
                            Cancel
                        </Button>
                    </div>
                </>
            )}

            {status === 'inviting' && !invitation && <p className="collab-remote-note">Making an invitation…</p>}

            {status === 'inviting' && invitation && (
                <>
                    <label className="collab-field">
                        <span>1. Send them this invitation</span>
                        <Textarea readOnly value={invitation} rows={3} onFocus={(e) => e.target.select()} />
                    </label>
                    <CopyButton text={invitation} />
                    <label className="collab-field">
                        <span>2. Paste their answer</span>
                        <Textarea value={pasted} rows={3} placeholder="oj-answer-1…" onChange={(e) => setPasted(e.target.value)} />
                    </label>
                    <Button variant="primary" disabled={busy || !pasted.trim()} loading={busy} onClick={() => void run(() => acceptAnswer(pasted))}>
                        Link
                    </Button>
                </>
            )}

            {status === 'answering' && !answer && <p className="collab-remote-note">Making an answer…</p>}

            {status === 'answering' && answer && (
                <>
                    <label className="collab-field">
                        <span>Send this answer back</span>
                        <Textarea readOnly value={answer} rows={3} onFocus={(e) => e.target.select()} />
                    </label>
                    <CopyButton text={answer} />
                    <p className="collab-remote-note">The link opens once they paste it.</p>
                </>
            )}

            {status === 'connecting' && <p className="collab-remote-note">Comparing your two copies of the patch…</p>}

            {status === 'linked' && (
                <p className="collab-remote-note">Edits of the patch and its layout go both ways. Notes you play stay on your computer.</p>
            )}

            {heldTotal > 0 && (
                <Callout variant="warning" title={`${heldTotal} ${heldTotal === 1 ? 'edit' : 'edits'} from ${who} ${heldTotal === 1 ? 'was' : 'were'} held back`}>
                    <p className="collab-remote-held">
                        {heldTotal === 1
                            ? 'It uses a kind this patch does not pin, so it would run code here that you did not choose. Your copy and theirs differ until you let it through.'
                            : 'They use kinds this patch does not pin, so they would run code here that you did not choose. Your copy and theirs differ until you let them through.'}
                    </p>
                    <div className="collab-remote-kinds">
                        {held.map((h) => (
                            <Button key={h.kind} variant="secondary" onClick={() => letThrough(h.kind)}>
                                Let {h.kind} through{h.count > 1 ? ` (${h.count})` : ''}
                            </Button>
                        ))}
                    </div>
                </Callout>
            )}

            {droppedTotal > 0 && (
                <p className="collab-remote-note">
                    {droppedTotal} {droppedTotal === 1 ? 'message' : 'messages'} from {who} {droppedTotal === 1 ? 'was' : 'were'} dropped: only edits, presence and missing samples are taken.
                </p>
            )}

            {refused > 0 && (
                <p className="collab-remote-note">
                    Your engine refused {refused} {refused === 1 ? 'edit or piece of a sample' : 'edits or pieces of samples'} from {who}. A refused edit is not sent again: to bring the two copies together, link again. A sample is asked for again a few times.
                </p>
            )}

            {unsent > 0 && (
                <p className="collab-remote-note">
                    {unsent} of your edits could not be sent: {unsent === 1 ? 'it holds' : 'they hold'} a line break or another control character, or {unsent === 1 ? 'is' : 'are'} too long. Their copy differs from yours there.
                </p>
            )}

            {detail && (
                <Callout variant={status === 'refused' || status === 'off' ? 'danger' : 'warning'} title={status === 'lost' ? 'The link ended' : 'Not linked'}>
                    {detail}
                </Callout>
            )}

            {(status === 'inviting' || status === 'answering' || status === 'connecting' || status === 'linked') && (
                <Button variant="danger" onClick={() => leave()}>
                    {status === 'linked' ? 'Leave' : 'Cancel'}
                </Button>
            )}

            {ended && (
                <div className="collab-remote-actions">
                    <Button variant="primary" onClick={() => start(invite)}>
                        Invite again
                    </Button>
                    <Button variant="ghost" onClick={() => leave()}>
                        Close
                    </Button>
                </div>
            )}

            <Toggle
                checked={settings.holdUnpinnedKinds}
                onChange={setHoldUnpinnedKinds}
                label="Hold back kinds this patch does not pin"
                description="An edit from the other computer that adds a plugin or another kind not shipped with Openjammer waits for you."
            />

            <p className="collab-remote-note">
                Only edits, who is here and missing samples travel: they cannot stop your engine, change your sound devices or send it file commands. Edits and samples you take are saved on this computer. To find each other, both pages ask Google’s public STUN server ({STUN_SERVER}) for their address, and each of you sees the other’s IP address.
            </p>
        </section>
    );
}
