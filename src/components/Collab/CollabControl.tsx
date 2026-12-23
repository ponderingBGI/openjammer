/**
 * U23 — the Share control in the top bar, and its popover.
 *
 * Show, don't tell: who is here is a row of name pills in each person's colour
 * (yours is the name field itself), the state is a pill, a link is one field
 * with a Copy that confirms in place. The words that explain live in
 * `src/hints.ts`, on hover or in explain mode. What must be read before acting
 * stays on screen in one short line: whoever has the link can edit.
 *
 * On the core (`?core=1`, and the desktop app) the people are those of the
 * other pages connected to the same engine (`core/corePresence.ts`); being on
 * the engine is being in. "Another computer" links the patch with a page on
 * another computer, page to page (`RemoteLinkSection.tsx`, `core/coreRemote.ts`).
 *
 * Without the core it hosts or joins a jam over same-browser tabs
 * (BroadcastChannel) or manual WebRTC (`./WebRTCSignaling.tsx`). Realtime
 * AUDIO is a separate, deferred plane: this governs the STATE plane only.
 *
 * The peer colour is DATA (each peer picks one), so it is the only inline
 * colour here: it tints the pill around a name and draws that pill's hairline,
 * never the text, whose contrast we could not vouch for.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button, Callout, Chip, Field, Hint, Input, Select, StatusPill, Surface } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { CopyButton } from './CopyButton';
import { useCollabStore, type TransportKind } from '../../store/collabStore';
import { inWebCore, isCoreMode } from '../../core/coreSwitch';
import { useCorePresence } from '../../core/corePresenceStore';
import type { PeerPresence } from '../../collab/types';
import { WebRTCSignaling } from './WebRTCSignaling';
import { RemoteLinkSection } from './RemoteLinkSection';
import './CollabControl.css';

export function CollabControl() {
    return isCoreMode() ? <CoreCollabControl /> : <LoroCollabControl />;
}

/**
 * A popover that closes when you look away from it or press Escape — the same
 * contract as every other transient surface in the app.
 */
function usePopover() {
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!open) return;
        const onPointerDown = (event: PointerEvent) => {
            if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            setOpen(false);
            triggerRef.current?.focus();
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown, true);
        };
    }, [open]);
    return { open, setOpen, rootRef, triggerRef };
}

/** A person's name in the pill their colour tints; a person on another computer carries a "remote" tag inside it. */
function PeerName({ peer, remote = false }: { peer: Pick<PeerPresence, 'name' | 'color'>; remote?: boolean }) {
    return (
        <span className="collab-peer-name" style={{ '--peer-color': peer.color } as CSSProperties}>
            {peer.name}
            {remote && <span className="collab-peer-tag">remote</span>}
        </span>
    );
}

/** The control on the core: the people on this engine, your name, and the link that brings another page here. */
function CoreCollabControl() {
    const active = useCorePresence((s) => s.active);
    const self = useCorePresence((s) => s.self);
    const peers = useCorePresence((s) => s.peers);
    const link = useCorePresence((s) => s.link);
    const setName = useCorePresence((s) => s.setName);
    const { open, setOpen, rootRef, triggerRef } = usePopover();
    const [draft, setDraft] = useState<string | null>(null);

    const together = active && peers.length > 0;
    const commit = () => {
        if (draft !== null) setName(draft);
        setDraft(null);
    };

    return (
        <div className="collab-control" ref={rootRef}>
            <Hint {...HINTS.share}>
                <button
                    ref={triggerRef}
                    type="button"
                    className={`collab-toggle ${together ? 'is-connected' : ''}`}
                    aria-expanded={open}
                    aria-haspopup="dialog"
                    aria-label={together ? `Share: ${peers.length + 1} here` : 'Share'}
                    onClick={() => setOpen((o) => !o)}
                >
                    {together ? <StatusPill status="ok">{peers.length + 1} here</StatusPill> : 'Share'}
                </button>
            </Hint>

            {open && (
                <Surface elevation="overlay" radius="lg" className="collab-panel" role="dialog" aria-label="Share">
                    {active ? (
                        <Hint {...HINTS.shareHere} describe={false}>
                            <ul className="collab-people" aria-label="People here">
                                <li className="collab-person">
                                    <label className="collab-self" style={{ '--peer-color': self.color } as CSSProperties}>
                                        <span className="sr-only">Your name</span>
                                        <input
                                            className="collab-self-input"
                                            type="text"
                                            value={draft ?? self.name}
                                            maxLength={40}
                                            onChange={(e) => {
                                                setDraft(e.target.value);
                                                if (e.target.value.trim()) setName(e.target.value);
                                            }}
                                            onBlur={commit}
                                            onKeyDown={(e) => e.key === 'Enter' && commit()}
                                        />
                                        <span className="collab-self-you" aria-hidden="true">you</span>
                                    </label>
                                </li>
                                {peers.map((p) => (
                                    <li key={p.peerId} className="collab-person">
                                        <PeerName peer={p} remote={p.remote} />
                                    </li>
                                ))}
                            </ul>
                        </Hint>
                    ) : (
                        <StatusPill status="idle" className="collab-offline">Engine not connected</StatusPill>
                    )}

                    {link && (
                        <div className="collab-link">
                            <span className="collab-link-label" id="collab-core-link-label">This computer</span>
                            <div className="collab-join-row">
                                <Hint {...(link.kind === 'canvas' ? HINTS.shareCanvasLink : HINTS.shareLink)}>
                                <Input
                                    id="collab-core-link"
                                    aria-labelledby="collab-core-link-label"
                                    mono
                                    readOnly
                                    className="collab-link-input"
                                    value={link.url}
                                    onFocus={(e) => e.currentTarget.select()}
                                />
                                </Hint>
                                <CopyButton text={link.url} variant="primary" />
                            </div>
                            <p className="collab-warn">Anyone with this link can edit this patch.</p>
                        </div>
                    )}

                    {/* The engine in a page links with no other computer (docs/browser-core.md): nothing to offer there. */}
                    {active && !inWebCore() && <RemoteLinkSection />}
                </Surface>
            )}
        </div>
    );
}

/** The control of the Loro session: host or join a jam over same-browser tabs or manual WebRTC. */
function LoroCollabControl() {
    const status = useCollabStore((s) => s.status);
    const sessionCode = useCollabStore((s) => s.sessionCode);
    const transportLabel = useCollabStore((s) => s.transportLabel);
    const self = useCollabStore((s) => s.self);
    const peers = useCollabStore((s) => s.peers);
    const error = useCollabStore((s) => s.error);
    const hostSession = useCollabStore((s) => s.hostSession);
    const joinSession = useCollabStore((s) => s.joinSession);
    const leaveSession = useCollabStore((s) => s.leaveSession);

    const { open, setOpen, rootRef, triggerRef } = usePopover();
    const [joinCode, setJoinCode] = useState('');
    const [name, setNameInput] = useState('');
    const [transport, setTransport] = useState<TransportKind>('broadcast-channel');
    const [busy, setBusy] = useState(false);

    const connected = status === 'connected';

    const handleHost = async () => {
        setBusy(true);
        try {
            await hostSession({ name: name || undefined, transport });
        } finally {
            setBusy(false);
        }
    };

    const handleJoin = async () => {
        if (!joinCode.trim()) return;
        setBusy(true);
        try {
            await joinSession(joinCode.trim().toUpperCase(), { name: name || undefined, transport });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="collab-control" ref={rootRef}>
            <Hint {...HINTS.share}>
                <button
                    ref={triggerRef}
                    type="button"
                    className={`collab-toggle ${connected ? 'is-connected' : ''}`}
                    aria-expanded={open}
                    aria-haspopup="dialog"
                    onClick={() => setOpen((o) => !o)}
                >
                    {connected ? (
                        <StatusPill status="ok">
                            {sessionCode}{peers.length > 0 ? ` · ${peers.length + 1} here` : ''}
                        </StatusPill>
                    ) : 'Share'}
                </button>
            </Hint>

            {open && (
                <Surface
                    elevation="overlay"
                    radius="lg"
                    className="collab-panel"
                    role="dialog"
                    aria-label={connected ? `Session ${sessionCode}` : 'Share'}
                >
                    {!connected ? (
                        <>
                            <Field label="Name" htmlFor="collab-name">
                                <Input
                                    id="collab-name"
                                    type="text"
                                    value={name}
                                    placeholder="Anonymous"
                                    onChange={(e) => setNameInput(e.target.value)}
                                />
                            </Field>

                            <Field label="Via" htmlFor="collab-transport">
                                <Hint {...HINTS.jamTransport}>
                                    <Select
                                        id="collab-transport"
                                        value={transport}
                                        onChange={(e) => setTransport(e.target.value as TransportKind)}
                                    >
                                        <option value="broadcast-channel">Same browser</option>
                                        <option value="webrtc-manual">LAN (WebRTC)</option>
                                    </Select>
                                </Hint>
                            </Field>

                            <Button variant="primary" hint={HINTS.jamHost} onClick={handleHost} loading={busy} disabled={busy}>
                                Host
                            </Button>

                            <div className="collab-divider"><span>or</span></div>

                            <div className="collab-join-row">
                                <Input
                                    mono
                                    type="text"
                                    aria-label="Session code"
                                    className="collab-code-input"
                                    value={joinCode}
                                    placeholder="Code"
                                    maxLength={12}
                                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                                    onKeyDown={(e) => e.key === 'Enter' && handleJoin()}
                                />
                                <Button variant="primary" hint={HINTS.jamJoin} onClick={handleJoin} disabled={busy || !joinCode.trim()}>
                                    Join
                                </Button>
                            </div>

                            {error && <Callout variant="danger" title="Couldn’t connect">{error}</Callout>}
                        </>
                    ) : (
                        <>
                            <div className="collab-session-head">
                                <Chip className="collab-code" hint={HINTS.jamCode}>{sessionCode}</Chip>
                                <Chip>{transportLabel}</Chip>
                                <CopyButton text={sessionCode} variant="ghost" />
                            </div>

                            {transport === 'webrtc-manual' && <WebRTCSignaling />}

                            <Hint {...HINTS.shareHere} describe={false}>
                                <ul className="collab-people" aria-label="People in this session">
                                    {self && (
                                        <li className="collab-person">
                                            <PeerName peer={self} />
                                            <span className="collab-self-you">you</span>
                                        </li>
                                    )}
                                    {peers.map((p) => (
                                        <li key={p.peerId} className="collab-person">
                                            <PeerName peer={p} />
                                        </li>
                                    ))}
                                    {peers.length === 0 && (
                                        <li>
                                            <StatusPill status="info">Waiting</StatusPill>
                                        </li>
                                    )}
                                </ul>
                            </Hint>

                            <Button variant="danger" hint={HINTS.jamLeave} onClick={leaveSession}>
                                Leave
                            </Button>
                        </>
                    )}
                </Surface>
            )}
        </div>
    );
}
