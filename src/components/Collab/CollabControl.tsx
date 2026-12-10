/**
 * U23 — Share / Join session control + peer list.
 *
 * A topbar control that lets a user HOST a collaboration session (generating a
 * shareable code) or JOIN one (entering a code), and shows the live peer list
 * while connected. Behind a clean component; it does not touch the canvas
 * internals.
 *
 * Default transport is BroadcastChannel (same-origin tabs, zero infra). The
 * manual-signaling WebRTC path is also exposed for true LAN/peer links via the
 * "LAN (WebRTC)" option — the host shares an offer code, the guest pastes it and
 * returns an answer code (see ./WebRTCSignaling.tsx).
 *
 * Realtime AUDIO is a separate, deferred plane — this control governs the
 * collaborative STATE plane only.
 *
 * On the core (`?core=1`, and the desktop app) the people are those of the
 * other pages connected to the same engine (`core/corePresence.ts`): the
 * control shows who is here, lets you rename yourself (kept in this browser's
 * settings), and hands you the link that brings another page onto the engine.
 * There is nothing to host or join there: being on the engine is being in.
 * Its "Across computers" section links the patch with a page on another
 * computer, page to page (`RemoteLinkSection.tsx`, `core/coreRemote.ts`).
 *
 * Shape: a chip-sized trigger in the topbar's right cluster and a popover
 * Surface below it, built from oj-ui Fields, ListRows and a StatusPill. The
 * peer colour is DATA (each peer picks one), so it is the only inline colour
 * here: it tints the pill around a name and draws that pill's hairline — never
 * the text, whose contrast we could not vouch for.
 */

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Button, Callout, Chip, Field, Input, List, ListRow, Select, StatusPill, Surface } from '@openjammer/oj-ui';
import { useCollabStore, type TransportKind } from '../../store/collabStore';
import { isCoreMode } from '../../core/coreSwitch';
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

/** Copy a text, saying so for a moment. */
function useCopy() {
    const [copied, setCopied] = useState(false);
    const copy = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            /* clipboard may be unavailable */
        }
    };
    return { copied, copy };
}

/** A person's name in the pill their colour tints. */
function PeerName({ peer }: { peer: Pick<PeerPresence, 'name' | 'color'> }) {
    return (
        <span className="collab-peer-name" style={{ '--peer-color': peer.color } as CSSProperties}>
            {peer.name}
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
    const { copied, copy } = useCopy();
    const [draft, setDraft] = useState<string | null>(null);

    const together = active && peers.length > 0;
    const commit = () => {
        if (draft !== null) setName(draft);
        setDraft(null);
    };

    return (
        <div className="collab-control" ref={rootRef}>
            <button
                ref={triggerRef}
                type="button"
                className={`collab-toggle ${together ? 'is-connected' : ''}`}
                aria-expanded={open}
                aria-haspopup="dialog"
                title={together ? `${peers.length + 1} people on this engine` : 'Who is on this engine, and how to bring another window here'}
                onClick={() => setOpen((o) => !o)}
            >
                {together ? <StatusPill status="ok">{peers.length + 1} here</StatusPill> : 'Collaborate'}
            </button>

            {open && (
                <Surface elevation="overlay" radius="lg" className="collab-panel" role="dialog" aria-label="On this engine">
                    <h3 className="collab-panel-title">On this engine</h3>

                    <Field label="Your name" htmlFor="collab-core-name">
                        <Input
                            id="collab-core-name"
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
                    </Field>

                    {active ? (
                        <List aria-label="People on this engine" className="collab-peer-list">
                            <ListRow className="collab-peer">
                                <PeerName peer={self} />
                                <Chip>you</Chip>
                            </ListRow>
                            {peers.map((p) => (
                                <ListRow className="collab-peer" key={p.peerId}>
                                    <PeerName peer={p} />
                                    {p.remote && <Chip>remote</Chip>}
                                </ListRow>
                            ))}
                            {peers.length === 0 && (
                                <p className="collab-peer-empty">Nobody else is here yet.</p>
                            )}
                        </List>
                    ) : (
                        <p className="collab-peer-empty">Not connected to the engine: the people on it show once it answers.</p>
                    )}

                    {link && (
                        <>
                            <Field label="Bring another window here" htmlFor="collab-core-link">
                                <div className="collab-join-row">
                                    <Input
                                        id="collab-core-link"
                                        mono
                                        readOnly
                                        className="collab-link-input"
                                        value={link.url}
                                        onFocus={(e) => e.currentTarget.select()}
                                    />
                                    <Button variant="primary" onClick={() => void copy(link.url)}>
                                        {copied ? 'Copied' : 'Copy link'}
                                    </Button>
                                </div>
                            </Field>
                            <p className="collab-transport">
                                {link.kind === 'canvas'
                                    ? 'Opens the engine’s own canvas in a browser on this computer.'
                                    : 'Open it in another window or browser on this computer.'}{' '}
                                The link holds the engine’s word: whoever has it can edit this patch.
                            </p>
                        </>
                    )}

                    {active && <RemoteLinkSection />}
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
    const { copied, copy } = useCopy();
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

    const handleCopy = () => copy(sessionCode);

    return (
        <div className="collab-control" ref={rootRef}>
            <button
                ref={triggerRef}
                type="button"
                className={`collab-toggle ${connected ? 'is-connected' : ''}`}
                aria-expanded={open}
                aria-haspopup="dialog"
                title={connected ? `In session ${sessionCode}` : 'Share / Join a jam session'}
                onClick={() => setOpen((o) => !o)}
            >
                {connected ? (
                    <StatusPill status="ok">
                        Jam {sessionCode}{peers.length > 0 ? ` · ${peers.length + 1} here` : ''}
                    </StatusPill>
                ) : 'Collaborate'}
            </button>

            {open && (
                <Surface
                    elevation="overlay"
                    radius="lg"
                    className="collab-panel"
                    role="dialog"
                    aria-label={connected ? `Session ${sessionCode}` : 'Jam together'}
                >
                    {!connected ? (
                        <>
                            <h3 className="collab-panel-title">Jam together</h3>

                            <Field label="Your name" htmlFor="collab-name">
                                <Input
                                    id="collab-name"
                                    type="text"
                                    value={name}
                                    placeholder="Anonymous"
                                    onChange={(e) => setNameInput(e.target.value)}
                                />
                            </Field>

                            <Field label="Link" htmlFor="collab-transport">
                                <Select
                                    id="collab-transport"
                                    value={transport}
                                    onChange={(e) => setTransport(e.target.value as TransportKind)}
                                >
                                    <option value="broadcast-channel">Same browser (tabs)</option>
                                    <option value="webrtc-manual">LAN / peer (WebRTC)</option>
                                </Select>
                            </Field>

                            <Button variant="primary" onClick={handleHost} loading={busy} disabled={busy}>
                                Host new session
                            </Button>

                            <div className="collab-divider"><span>or</span></div>

                            <div className="collab-join-row">
                                <Input
                                    mono
                                    type="text"
                                    aria-label="Session code"
                                    className="collab-code-input"
                                    value={joinCode}
                                    placeholder="Enter code"
                                    maxLength={12}
                                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                                    onKeyDown={(e) => e.key === 'Enter' && handleJoin()}
                                />
                                <Button variant="primary" onClick={handleJoin} disabled={busy || !joinCode.trim()}>
                                    Join
                                </Button>
                            </div>

                            {error && <Callout variant="danger" title="Couldn’t connect">{error}</Callout>}
                        </>
                    ) : (
                        <>
                            <div className="collab-session-head">
                                <h3 className="collab-panel-title">Session</h3>
                                <Chip className="collab-code">{sessionCode}</Chip>
                                <Button variant="ghost" onClick={handleCopy}>
                                    {copied ? 'Copied' : 'Copy code'}
                                </Button>
                            </div>
                            <p className="collab-transport">via {transportLabel}</p>

                            {transport === 'webrtc-manual' && <WebRTCSignaling />}

                            <List aria-label="People in this session" className="collab-peer-list">
                                {self && (
                                    <ListRow className="collab-peer">
                                        <PeerName peer={self} />
                                        <Chip>you</Chip>
                                    </ListRow>
                                )}
                                {peers.map((p) => (
                                    <ListRow className="collab-peer" key={p.peerId}>
                                        <PeerName peer={p} />
                                    </ListRow>
                                ))}
                                {peers.length === 0 && (
                                    <p className="collab-peer-empty">
                                        Waiting for peers — send them the code above.
                                    </p>
                                )}
                            </List>

                            <Button variant="danger" onClick={leaveSession}>
                                Leave session
                            </Button>
                        </>
                    )}
                </Surface>
            )}
        </div>
    );
}
