/**
 * The core's voice on screen (`?core=1` only): a banner while the page is not
 * talking to the engine, and a toast for each refused edit, failing node or
 * problem the engine reports. Uses the app's existing patterns: the oj-ui
 * Banner (as the plugin bench does) and sonner toasts (as engine health does).
 *
 * When the engine turns the word away (it was started again, which makes a new
 * word), the banner asks for the new door and reconnects to it.
 *
 * With the engine in the page (`?core=web`) there is no door and no banner:
 * a pill in the top bar says when it did not start (`WebProjectBar`), and the
 * console says why. An edit refused because the project is open in another
 * tab is not toasted either: the Read only pill says it.
 */

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Banner, Button, Hint, Input } from '@openjammer/oj-ui';
import { changeAudio, useCoreAudioSettings } from '../../core/coreAudioSettings';
import { NO_CARD, describeLosses } from '../../core/coreLive';
import { setCoreLevel, useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { SAFE_MODE_HINT, desktopEngineView, noticeToast, parseDoor, statusView } from '../../core/coreStatusView';
import { restartDesktopEngine } from '../../core/desktopEngine';
import { inWebCore } from '../../core/coreSwitch';
import { READ_ONLY } from '../../core/web/webDoor';
import { nodeName } from '../../engine/registry';
import { useGraphStore } from '../../store/graphStore';
import { FAILURE_WORDS, failureKind, failuresClaimed, grantCommand, swapping } from '../../core/corePictures';
import { buildClaimed, failureClaimed } from '../../core/coreWritten';
import './CoreStatusHost.css';

/** How long after a move to the system's output the level is said: the engine follows the system's volume for three seconds. */
const LEVEL_SETTLES_MS = 4000;
/** What the engine says of a card that went away, which `audio` counts too. */
const CARD_WENT = /^the sound device .* (was lost|stopped asking for sound)/;

export function CoreStatusHost() {
    const binding = useCoreRuntime((state) => state.binding);
    const status = useCoreRuntime((state) => state.status);
    const detail = useCoreRuntime((state) => state.detail);
    const engine = useCoreRuntime((state) => state.engine);
    const leaving = useCoreRuntime((state) => state.leaving);
    const [door, setDoor] = useState('');
    const [wrongDoor, setWrongDoor] = useState(false);

    useEffect(() => {
        if (!binding) return undefined;
        return binding.onNotice((notice) => {
            if (notice.level === 'refused' && notice.text.includes(READ_ONLY)) return;
            // A Picture card on screen says its node's failures, and a refused generator, itself.
            if (failuresClaimed(notice.node) && (notice.level === 'failed' || (notice.level === 'refused' && (failureKind(notice.text) === 'grant' || swapping(notice.node))))) return;
            // A written kind that does not build: its node on screen says so, or the agent's tool waits for the answer.
            if (notice.level === 'problem' && buildClaimed(notice.text)) return;
            // A node on screen that says its own wait, build failure or stop with its pill.
            if (notice.level === 'failed' && failureClaimed(notice.text)) return;
            // A card that went away has a toast of its own, below.
            if (notice.level === 'problem' && CARD_WENT.test(notice.text) && useCoreLive.getState().audio) return;
            const { nodes } = useGraphStore.getState();
            const shown = noticeToast(notice, (id) => {
                const node = nodes.get(id);
                return node && nodeName(node);
            });
            if (!shown) return;
            const show = shown.kind === 'error' ? toast.error : toast.warning;
            // A worker not allowed yet (a generator added from the menu): the command to allow it, one press away.
            const command = notice.level === 'refused' && failureKind(notice.text) === 'grant' ? grantCommand(notice.text, undefined, engine?.patch) : null;
            show(command ? FAILURE_WORDS.grant : shown.title, {
                id: shown.id,
                description: shown.description,
                duration: command ? 12000 : 6000,
                ...(command ? { action: { label: 'Copy command', onClick: () => void navigator.clipboard?.writeText(command).catch(() => undefined) } } : {}),
            });
        });
    }, [binding, engine?.patch]);

    const losses = useCoreLive((state) => state.audio?.losses);
    const [count, away] = [losses?.count ?? 0, losses?.away ?? false];
    const known = useCoreLive((state) => state.audio !== null);
    const said = useRef<{ count: number; away: boolean } | null>(null);
    useEffect(() => {
        const before = said.current;
        said.current = known ? { count, away } : null;
        // What happened before this page came is in the top bar.
        if (!before || !losses || count < before.count || (count === before.count && away === before.away)) return;
        const { title, detail } = describeLosses(losses);
        // One toast that changes: a bad cable goes and comes many times.
        toast.warning(title, { id: 'core-card-lost', description: detail, duration: 6000 });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- said once a change, not on every reading of its time
    }, [known, count, away]);

    // The sound was moved elsewhere because this card was gone. Nothing goes back by itself, in the middle of a song.
    const back = useCoreLive((state) => state.audio?.back);
    useEffect(() => {
        if (!back) return undefined;
        let over = false;
        const offer = (title: string, description: string) => toast(title, {
            id: 'core-card-back',
            description,
            duration: Infinity,
            action: {
                label: `Play on ${back}`,
                onClick: (event) => {
                    // It stays until the card plays, or says why it does not.
                    event.preventDefault();
                    void goBack();
                },
            },
        });
        const goBack = async () => {
            const moved = await changeAudio(useCoreRuntime.getState().binding?.session ?? null, 'device', back);
            // Said with the press again: during a take it may have to wait.
            if (!moved && !over) offer(`${back} can't play yet`, useCoreAudioSettings.getState().refused ?? 'The engine did not answer.');
        };
        offer(`${back} is back`, 'Going back to it pauses the sound for a moment.');
        return () => {
            over = true;
            toast.dismiss('core-card-back');
        };
    }, [back]);

    // The sound went to another output, and the engine turned the patch down there so that it is not louder than it was.
    const device = useCoreLive((state) => state.audio?.device);
    const direct = useCoreLive((state) => state.audio?.direct ?? false);
    const card = device && !away && device !== NO_CARD ? device.replace(/ \d+\+\d+$/, '') : undefined;
    const level = useRef<{ card: string; due: boolean; said?: string } | null>(null);
    useEffect(() => {
        if (!card) return undefined;
        const id = 'core-card-level';
        if (level.current?.card !== card) {
            toast.dismiss(id);
            // A card played directly has the level somebody gave it. One that came in its place is said to a page that comes later, too.
            level.current = { ...level.current, card, due: level.current !== null || !direct };
        }
        const now = level.current;
        if (!now.due) return undefined;
        const timer = setTimeout(() => {
            now.due = false;
            const at = useCoreLive.getState().audio?.level ?? 1;
            const title = `${card} plays at ${Math.round(at * 100)}%`;
            const known = now.said === title;
            now.said = at < 1 ? title : undefined;
            if (at >= 1 || known) return;
            toast(title, {
                id,
                description: 'So that nothing is suddenly louder. Its volume is in Settings, Audio.',
                duration: 12000,
                action: {
                    label: 'Full volume',
                    onClick: () => {
                        const session = useCoreRuntime.getState().binding?.session;
                        if (session) void setCoreLevel(session, 1);
                    },
                },
            });
        }, direct ? 1000 : LEVEL_SETTLES_MS);
        // It is still due when the card drops out meanwhile.
        return () => clearTimeout(timer);
    }, [card, direct]);

    const start = (safe: boolean) => {
        restartDesktopEngine(undefined, safe).catch((error: unknown) => {
            toast.error('The engine could not be started', { description: error instanceof Error ? error.message : String(error) });
        });
    };

    // This page's engine is gone because another song plays, on a page that is on its way.
    if (leaving) return null;
    // In the desktop app the app runs the engine: its state comes first, and the
    // app brings each new door itself, so nobody is asked to paste one.
    // While the engine runs but this page has lost it, the connection's
    // banner comes first: edits are not kept until it answers again, whatever
    // the Safe Mode banner would say.
    const lostIt = engine?.state === 'running' && statusView(status, detail, true) !== null;
    const engineView = engine && !lostIt ? desktopEngineView(engine) : null;
    if (engineView) {
        return <Hint hint={engineView.hint} describe={false}><aside className="core-status" aria-label="Engine connection" data-core-status={`engine-${engine!.state}`}>
            <Banner
                tone={engineView.tone}
                title={engineView.title}
                message={engineView.message}
                actions={engineView.offerRestart || engineView.offerSafeMode
                    ? <>
                        {engineView.offerSafeMode && <Button variant="primary" title={SAFE_MODE_HINT} onClick={() => start(true)}>Start in Safe Mode</Button>}
                        {engineView.offerRestart && <Button variant={engineView.offerSafeMode ? 'secondary' : 'primary'} onClick={() => start(false)}>{engineView.restartLabel}</Button>}
                    </>
                    : undefined}
            />
        </aside></Hint>;
    }
    if (inWebCore()) return null;
    const view = statusView(status, detail, engine !== undefined);
    if (!view) return null;

    const reconnect = () => {
        if (!binding) return;
        const target = parseDoor(door);
        if (!target) {
            setWrongDoor(true);
            return;
        }
        setWrongDoor(false);
        setDoor('');
        const session = binding.session;
        // The address keeps the new door, so a reload finds the engine again.
        try {
            const host = new URL(target.url ?? session.url).host;
            window.history.replaceState(window.history.state, '', `${window.location.pathname}?core=1&engine=${host}#${target.word}`);
        } catch {
            // The address is a convenience; the session is what matters.
        }
        session.retarget(target).catch(() => {
            // The banner shows what the session says next.
        });
    };

    return <aside className="core-status" aria-label="Engine connection" data-core-status={status}>
        <Banner
            tone={view.tone}
            title={view.title}
            message={view.message}
            actions={view.askForDoor && binding
                ? <form className="core-status__door" onSubmit={(event) => { event.preventDefault(); reconnect(); }}>
                    <Input
                        aria-label="New engine door"
                        aria-invalid={wrongDoor || undefined}
                        placeholder="ws://127.0.0.1:41234 word"
                        value={door}
                        onChange={(event) => setDoor(event.target.value)}
                    />
                    <Button type="submit" variant="primary">Reconnect</Button>
                </form>
                : undefined}
        />
    </aside>;
}
