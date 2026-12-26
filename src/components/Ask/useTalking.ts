/** Talking with the assistant: how it begins and ends, whoever does it, a hand on the pebble, the key held on, or a pad. */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useAccount } from '../../ai/ask/account';
import type { AskWords } from '../../ai/ask/loop';
import { readyEar } from '../../ai/voice/ear';
import { listenHere, talkHere } from '../../ai/voice/here';
import { followTalkbacks, talkbackOf, type CallLine, type Take } from '../../ai/voice/talkback';
import { talkInTurns } from '../../ai/voice/turns';
import { useCoreRuntime } from '../../core/coreRuntime';
import { readDoes } from '../../midi/does';
import { chosenInSong } from '../../song/chosen';
import { buildPaletteCtx } from '../../store/actionContext';
import { useAskStore } from '../../store/askStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { commandNamed, pickCommand } from './commands';

/** Codex and the ears take some seconds to start, and the app is busy as it opens. */
const READY_AFTER_MS = 4_000;

/** Have ready what somebody talks with. */
export const readyToTalk = () => void useAskStore.getState().ready(true).then(() => readyEar()).catch(() => {});

type About = Pick<AskWords, 'pointing' | 'at'>;

/** `onNobody`: there is no assistant to talk with yet; `letWait` once they are done with choosing one, and it begins. */
export function useTalking(onNobody: () => void): { startTalk: (at?: About) => Promise<void>; endTalk: () => void; letWait: () => void } {
    const { binding, hub } = useCoreRuntime();
    const account = useAccount((state) => state.account);
    /** Whether a pad begins it. */
    const byPad = useGraphStore((state) => [...state.nodes.values()].some(({ data }) => 'does' in data && typeof data.does === 'string' && readDoes(data.does).has('talk')));
    /** What it was begun about: only the first thing they say in it is. */
    const begunAt = useRef<About>({});
    const { onTake, onCall } = useMemo(() => {
        const about = () => {
            const at = begunAt.current;
            return { ...at, inside: useCanvasNavigationStore.getState().currentViewNodeId, chosen: [...useGraphStore.getState().selectedNodeIds], inSong: at.pointing ? undefined : chosenInSong(), asked: performance.now() };
        };
        const onTake = (take: Take) => {
            const asked = about();
            begunAt.current = {};
            return useAskStore.getState().hear({
                ...take,
                about: asked,
                command: (words) => {
                    const ctx = buildPaletteCtx();
                    const action = commandNamed(words, ctx);
                    if (action) pickCommand(action, ctx, words);
                    return action?.title;
                },
            });
        };
        return { onTake, onCall: (line: CallLine) => useAskStore.getState().call(line, about, (one) => talkInTurns(one, onTake)) };
    }, []);

    // Whoever does the asking is made ready before anybody talks: where a talkback or a pad says that somebody will.
    useEffect(() => (binding && hub ? followTalkbacks(binding, binding.session, hub, onTake, onCall, readyToTalk, (onPiece, onGone) => listenHere(binding.session, onPiece, onGone)) : undefined), [binding, hub, account, onTake, onCall]);
    useEffect(() => {
        // The account from last time is looked up by it.
        if (!binding || !byPad) return undefined;
        const soon = setTimeout(readyToTalk, READY_AFTER_MS);
        return () => clearTimeout(soon);
    }, [binding, account, byPad]);

    /** Counts the presses, so that the second of two quick ones ends what the first began. */
    const presses = useRef(0);
    const starting = useRef(false);
    /** They want to talk, once there is somebody to talk with. */
    const waits = useRef<About | null>(null);
    const endTalk = useCallback(() => {
        presses.current++;
        starting.current = false;
        useAskStore.getState().talk?.hangUp();
    }, []);
    /** By the Assistant card of the patch where there is one, for it says how loud and where to, and else by the computer's own microphone and speaker. */
    const startTalk = useCallback(
        async (at: About = {}) => {
            const { talk } = useAskStore.getState();
            // Muted, it hears them again.
            if (talk?.muted) return talk.press();
            if (talk || starting.current) return;
            const mine = ++presses.current;
            starting.current = true;
            begunAt.current = at;
            const pays = await useAskStore.getState().pays();
            if (mine !== presses.current) return;
            if (!pays) {
                starting.current = false;
                waits.current = at;
                return onNobody();
            }
            const session = useCoreRuntime.getState().binding?.session;
            const talkback = session && talkbackOf(session);
            // A second press before it is there takes the first one back.
            if (talkback) await session.fire(`${talkback}.call`);
            else if (session) await talkHere(session, onCall, () => mine === presses.current);
            if (mine === presses.current) starting.current = false;
        },
        [onNobody, onCall],
    );
    /** They closed what asked with whom: now they talk, if they chose. */
    const letWait = useCallback(() => {
        const at = waits.current;
        waits.current = null;
        if (at && useAccount.getState().account) void startTalk(at);
    }, [startTalk]);
    useEffect(() => {
        // Pressed again it only mutes them: what it is at goes on.
        const pressed = () => {
            const { talk } = useAskStore.getState();
            if (talk) talk.press();
            else if (starting.current) endTalk();
            else void startTalk();
        };
        window.addEventListener('openjammer:talk', pressed);
        // The engine would go on listening for a page that is gone.
        window.addEventListener('pagehide', endTalk);
        return () => {
            window.removeEventListener('openjammer:talk', pressed);
            window.removeEventListener('pagehide', endTalk);
        };
    }, [startTalk, endTalk]);
    return { startTalk, endTalk, letWait };
}
