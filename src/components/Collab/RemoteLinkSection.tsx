/**
 * "Another computer": link this page's patch with a page on another computer,
 * directly between the two pages (`core/coreRemote.ts`).
 *
 * One person invites and the other joins; two texts are pasted between them,
 * in any chat. Once linked, edits of the patch and its layout go both ways,
 * and the other person shows in the people list and on the canvas, marked
 * remote. Their edits that bring in a kind this patch does not pin are held
 * back here until the person lets that kind through.
 *
 * Almost no prose: state is the pill, steps are two words, and the words that
 * explain live in `src/hints.ts` (hover, or explain mode). What a guest can do
 * and who sees your address stay on screen before linking.
 */

import { useState } from 'react';
import { Button, Callout, Hint, Textarea, StatusPill, Toggle, type HintEntry, type StatusPillStatus } from '@openjammer/oj-ui';
import { droppedCount, useCoreRemote, type RemoteStatus } from '../../core/coreRemoteStore';
import { STUN_SERVER } from '../../core/coreRemoteChannel';
import { HINTS } from '../../hints';
import { CopyButton } from './CopyButton';

/** The link's state, as a word in a tinted pill, and what that state means for the explain panel. */
function pill(status: RemoteStatus, name: string | null): { status: StatusPillStatus; text: string; hint: HintEntry } | null {
    switch (status) {
        case 'inviting':
        case 'answering':
        case 'connecting':
            return { status: 'info', text: 'Waiting', hint: HINTS.remoteWaiting };
        case 'linked':
            return { status: 'ok', text: name ? `Linked to ${name}` : 'Linked', hint: HINTS.remoteLinked };
        case 'lost':
            return { status: 'warn', text: 'Lost', hint: HINTS.remoteLost };
        case 'refused':
            return { status: 'bad', text: 'Not linked', hint: HINTS.remoteLost };
        default:
            return null;
    }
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
    const notTaken = useCoreRemote((s) => s.notTaken);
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
    // What a guest can do and who sees your address: said BEFORE you link, never only in a hover.
    const beforeLinking = status === 'off' || status === 'inviting' || status === 'answering';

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
        <section className="collab-remote" aria-label="Another computer">
            <div className="collab-remote-head">
                <Hint {...HINTS.remote}>
                    <h4 className="collab-remote-title">Another computer</h4>
                </Hint>
                {shown && (
                    <StatusPill status={shown.status} hint={shown.hint}>
                        {shown.text}
                    </StatusPill>
                )}
            </div>

            {status === 'off' && !joining && (
                <div className="collab-remote-actions">
                    <Button variant="primary" hint={HINTS.remoteInvite} onClick={() => start(invite)} loading={busy} disabled={busy}>
                        Invite
                    </Button>
                    <Button variant="secondary" hint={HINTS.remoteJoin} onClick={() => setJoining(true)} disabled={busy}>
                        Join
                    </Button>
                </div>
            )}

            {status === 'off' && joining && (
                <>
                    <label className="collab-field">
                        <span>Their invitation</span>
                        <Textarea value={pasted} rows={3} placeholder="oj-invite-1…" onChange={(e) => setPasted(e.target.value)} />
                    </label>
                    <div className="collab-remote-actions">
                        <Button variant="primary" hint={HINTS.remoteAnswerOut} disabled={busy || !pasted.trim()} loading={busy} onClick={() => start(() => join(pasted))}>
                            Answer
                        </Button>
                        <Button variant="ghost" onClick={() => setJoining(false)}>
                            Cancel
                        </Button>
                    </div>
                </>
            )}

            {status === 'inviting' && invitation && (
                <>
                    <div className="collab-field">
                        <div className="collab-field-head">
                            <span id="collab-remote-invitation">1 · Send</span>
                            <CopyButton text={invitation} variant="ghost" />
                        </div>
                        <Hint {...HINTS.remoteInvitation}>
                            <Textarea aria-labelledby="collab-remote-invitation" readOnly value={invitation} rows={2} onFocus={(e) => e.target.select()} />
                        </Hint>
                    </div>
                    <label className="collab-field">
                        <span>2 · Paste their answer</span>
                        <Hint {...HINTS.remoteAnswerIn}>
                            <Textarea value={pasted} rows={2} placeholder="oj-answer-1…" onChange={(e) => setPasted(e.target.value)} />
                        </Hint>
                    </label>
                    <Button variant="primary" disabled={busy || !pasted.trim()} loading={busy} onClick={() => void run(() => acceptAnswer(pasted))}>
                        Link
                    </Button>
                </>
            )}

            {status === 'answering' && answer && (
                <>
                    <div className="collab-field">
                        <div className="collab-field-head">
                            <span id="collab-remote-answer">Send back</span>
                            <CopyButton text={answer} variant="ghost" />
                        </div>
                        <Hint {...HINTS.remoteAnswerOut}>
                            <Textarea aria-labelledby="collab-remote-answer" readOnly value={answer} rows={2} onFocus={(e) => e.target.select()} />
                        </Hint>
                    </div>
                </>
            )}

            {heldTotal > 0 && (
                <Callout variant="warning" title={`${heldTotal} ${heldTotal === 1 ? 'edit' : 'edits'} from ${who} held back`}>
                    <p className="collab-remote-held">
                        {held.length === 1 ? 'It brings a plugin' : 'They bring plugins'} you don’t have. Let through, {held.length === 1 ? 'it runs' : 'they run'} on this computer.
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
                <Hint {...HINTS.remoteDropped}>
                    <p className="collab-remote-note">
                        {droppedTotal} {droppedTotal === 1 ? 'message' : 'messages'} from {who} dropped.
                    </p>
                </Hint>
            )}

            {refused > 0 && (
                <Hint {...HINTS.remoteRefused}>
                    <p className="collab-remote-note">
                        Your engine refused {refused} {refused === 1 ? 'edit or sample piece' : 'edits or sample pieces'} from {who}. Link again to match copies.
                    </p>
                </Hint>
            )}

            {notTaken > 0 && (
                <Hint {...HINTS.remoteHostOnly}>
                    <p className="collab-remote-note">
                        Only {who} changes their generators{notTaken > 1 ? ` (${notTaken})` : ''}.
                    </p>
                </Hint>
            )}

            {unsent > 0 && (
                <Hint {...HINTS.remoteUnsent}>
                    <p className="collab-remote-note">
                        {unsent} {unsent === 1 ? 'edit' : 'edits'} of yours not sent: their copy differs there.
                    </p>
                </Hint>
            )}

            {/* Lost: the pill already says it, so only what happened. Refused: an error, said in full. */}
            {detail && status === 'lost' && <p className="collab-remote-note">{detail}</p>}
            {detail && status !== 'lost' && (
                <Callout variant="danger" title="Not linked">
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
                    <Button variant="primary" hint={HINTS.remoteInvite} onClick={() => start(invite)}>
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
                label="Ask before their plugins run here"
                hint={HINTS.remoteHold}
            />

            {beforeLinking && (
                <Hint {...HINTS.remoteTravels} explain={`${HINTS.remoteTravels.explain} The server that helps is ${STUN_SERVER}.`}>
                    <p className="collab-warn">
                        They can change this song, not your files or sound devices. They and Google, whose server connects you, see your IP address.
                    </p>
                </Hint>
            )}
        </section>
    );
}
