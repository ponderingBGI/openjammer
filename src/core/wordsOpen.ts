/**
 * The words of the song as large as the screen (`components/Words`): the card
 * they are on, the lines given their time by tapping along, and going from
 * line to line while the song stands. A pad does it with the word `line`.
 */

import { create } from 'zustand';
import type { NodeData } from '../engine/types';
import { isSung, lineFrom, nextToTime, readWords, startsAt, tappedBeat, writtenOut, type WordsTime } from '../song/words';
import { DEFAULT_PPQ } from '../song/time';
import { useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import { useUiViewStore } from '../store/uiViewStore';
import { useCoreRuntime } from './coreRuntime';
import { transportNow, transportRolling, useCoreTransport } from './coreTransport';
import { CORE_DRIVEN_KEY } from './nodeKeys';
import { formatNumber } from './protocol';
import { toggleTransport } from './toggleTransport';
import { isWords, leaveWords } from './wordsStay';

interface WordsOpen {
    /** Whose words are tapped, how they are by now, the line that comes next, and the one tapped last. */
    tapping: { on: string; text: string; next: number; last: number | null } | null;
    /** The line a hand went to in a project with no transport. */
    held: number | null;
}

export const useWordsOpen = create<WordsOpen>(() => ({ tapping: null, held: null }));

/** The card whose words are open, or null. */
function card() {
    const { surface, wordsNodeId } = useUiViewStore.getState();
    const node = surface === 'words' && wordsNodeId ? useGraphStore.getState().nodes.get(wordsNodeId) : undefined;
    return node && isWords(node) ? node : null;
}

const bpmOf = ({ status }: ReturnType<typeof useCoreTransport.getState>) => status?.bpm ?? 120;

/** How this card counts. */
export function timeOfWords(data: object, bpm: number): WordsTime {
    const { per_bar: perBar, bars } = data as Record<string, unknown>;
    return { perBar: Number(perBar) || 4, bars: Number(bars) || 2, bpm };
}

const writtenOn = (data: object): string | null => {
    const { lyrics, [CORE_DRIVEN_KEY]: driven } = data as Record<string, unknown>;
    return (driven as Record<string, string> | undefined)?.lyrics ? null : typeof lyrics === 'string' ? lyrics : '';
};

/** Where the song is and how fast it goes, as the engine says now. */
async function songNow(): Promise<{ position: number; bpm: number } | null> {
    const session = useCoreRuntime.getState().binding?.session;
    return session ? await transportNow(session) : null;
}

/** Out of tapping along, or else out of the words. */
export function stepOut(): void {
    if (useWordsOpen.getState().tapping) return stopTapping();
    useWordsOpen.setState({ held: null });
    leaveWords();
}

/** Give the lines their time from here on, one with each tap. The song plays. */
export async function startTapping(): Promise<void> {
    const node = card();
    const written = node && writtenOn(node.data);
    const now = await songNow();
    if (!written || !now || card()?.id !== node.id) return;
    const time = timeOfWords(node.data, now.bpm);
    const text = writtenOut(written, time);
    const next = nextToTime(text, now.position, time) ?? nextToTime(text, 0, time);
    if (next === null) return;
    useWordsOpen.setState({ tapping: { on: node.id, text, next, last: null } });
    if (!transportRolling(useCoreTransport.getState())) toggleTransport();
}

/** What was tapped is on the card, as one step back. */
export function stopTapping(): void {
    const { tapping } = useWordsOpen.getState();
    if (!tapping) return;
    // Also when they are closed already.
    const node = useGraphStore.getState().nodes.get(tapping.on);
    useWordsOpen.setState({ tapping: null });
    if (node && tapping.last !== null && tapping.text !== writtenOn(node.data)) {
        useGraphStore.getState().updateNodeData<NodeData>(node.id, { lyrics: tapping.text });
    }
}

/** The next line starts now. */
async function tapLine(): Promise<void> {
    const node = card();
    const now = await songNow();
    // Two taps close together: the first has written its line by now.
    const { tapping } = useWordsOpen.getState();
    if (!node || !now || !tapping) return;
    const time = timeOfWords(node.data, now.bpm);
    const text = startsAt(tapping.text, tapping.next, tappedBeat(now.position, now.bpm), time);
    const next = readWords(text, time).find((line) => isSung(line) && line.row > tapping.next)?.row;
    useWordsOpen.setState({ tapping: { ...tapping, text, next: next ?? tapping.next, last: tapping.next } });
    if (next === undefined) stopTapping();
}

/** Bring the song to a beat. */
function seekTo(beat: number): void {
    const { arrangement, seek } = useArrangementStore.getState();
    if (arrangement) return seek(Math.round(beat * (arrangement.ppq ?? DEFAULT_PPQ)));
    const { node } = useCoreTransport.getState();
    if (node) void useCoreRuntime.getState().binding?.session.transport(`seek ${formatNumber(beat)}`, node);
}

/** A line was pressed: a tap while tapping along, and else the song goes there, unless it plays. */
export function pressLine(row: number): void {
    const node = card();
    const text = node && writtenOn(node.data);
    if (useWordsOpen.getState().tapping) return void tapLine();
    const transport = useCoreTransport.getState();
    if (!node || transportRolling(transport)) return;
    if (!transport.node) return useWordsOpen.setState({ held: row });
    const line = text ? readWords(text, timeOfWords(node.data, bpmOf(transport))).find((one) => one.row === row) : undefined;
    if (line?.starts.length) seekTo(line.starts[0]!);
}

/** On by a line, or back: a tap while tapping along, and nothing while the song goes on by itself. */
export async function stepLine(by: 1 | -1): Promise<void> {
    if (useWordsOpen.getState().tapping) return by > 0 ? tapLine() : undefined;
    const node = card();
    const text = node && writtenOn(node.data);
    const transport = useCoreTransport.getState();
    if (!text || transportRolling(transport)) return;
    const time = timeOfWords(node.data, bpmOf(transport));
    if (!transport.node) {
        const sung = readWords(text, time).filter(isSung);
        const { held } = useWordsOpen.getState();
        const at = held === null ? -1 : sung.findIndex(({ row }) => row === held);
        return useWordsOpen.setState({ held: sung[Math.max(0, Math.min(sung.length - 1, at + by))]?.row ?? null });
    }
    const now = await songNow();
    const line = now && lineFrom(text, now.position, by, time);
    if (line) seekTo(line.at);
}

