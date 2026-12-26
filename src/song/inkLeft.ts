/**
 * What was played and is not in the song yet is still there when the project
 * is opened again: after a reload, another project, or the app closed. The
 * phrase each lane shows is kept in this browser, one entry per project, a
 * moment after the hands rest and as the page goes.
 * What a microphone heard goes elsewhere, being large (`soundLeft.ts`).
 */

import { PHRASE_GAP_MS, shownPhrase, useInk, type InkNote, type Phrase } from './ink';
import { began, followPlayed } from './played';
import { followSounds } from './soundLeft';

const KEY_PREFIX = 'openjammer:ink:';
/** Hands rest for this long, and it is written. */
const REST_MS = 1000;

/** A phrase as it is written: when it was played means nothing to the next page. */
type Left = Pick<Phrase, 'node' | 'on' | 'startTick' | 'along' | 'inside' | 'looped' | 'ticksPerMs' | 'notes' | 'strips' | 'room' | 'pace' | 'at'>;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isNote = (note: InkNote | null): boolean => isNumber(note?.tick) && isNumber(note?.durTick) && isNumber(note?.pitch) && isNumber(note?.vel);
const isLeft = (left: Left | null): left is Left =>
    typeof left?.node === 'string' && typeof left.on === 'string' && isNumber(left.startTick) && isNumber(left.ticksPerMs) && left.ticksPerMs > 0
    && Array.isArray(left.notes) && left.notes.length > 0 && left.notes.every(isNote)
    && (left.pace === undefined || (isNumber(left.room) && Array.isArray(left.pace) && left.pace.every((point) => isNumber(point?.tick) && isNumber(point?.bpm) && point.bpm > 0)))
    && Object.values(left.strips ?? {}).every((line) => Array.isArray(line) && line.every((point) => isNumber(point?.tick) && isNumber(point?.value)));

/** What the lanes show, a note still held as long as it is held until `at`. */
function leftNow(at: number): Left[] {
    const ink = useInk.getState();
    return [...new Set(ink.phrases.map((phrase) => phrase.on))].flatMap((lane) => {
        const phrase = shownPhrase(ink, lane);
        if (!phrase?.notes.length || phrase.keeping) return [];
        const { node, on, startTick, room, along, inside, looped, startedAt, ticksPerMs, strips, pace } = phrase;
        const until = Math.round((at - startedAt) * ticksPerMs);
        const notes = phrase.notes.map(({ tick, durTick, pitch, vel, down }) => ({ tick, durTick: down ? Math.max(1, until - tick) : durTick, pitch, vel }));
        return [{ node, on, startTick, along, inside, looped, ticksPerMs, notes, strips, at: began(phrase), ...(pace && { pace, room }) }];
    });
}

function write(key: string): void {
    try {
        const left = leftNow(performance.now());
        if (left.length) localStorage.setItem(KEY_PREFIX + key, JSON.stringify(left));
        else localStorage.removeItem(KEY_PREFIX + key);
    } catch {
        // No room, or no storage for this page: it is gone with the page.
    }
}

function read(key: string): Left[] {
    try {
        const left: unknown = JSON.parse(localStorage.getItem(KEY_PREFIX + key) ?? '[]');
        return Array.isArray(left) ? left.filter(isLeft) : [];
    } catch {
        return [];
    }
}

/** Draw again what was left in the project `key`, and keep what is played in it from now on. */
export function followLeft(key: string): () => void {
    const left = read(key);
    if (left.length) {
        // Long over: what is played now begins a phrase of its own.
        const now = performance.now();
        useInk.getState().bring(left.map((phrase) => {
            const ticks = Math.max(...phrase.notes.map((note) => note.tick + note.durTick));
            return { ...phrase, startedAt: now - ticks / phrase.ticksPerMs - PHRASE_GAP_MS };
        }));
    }
    const sounds = followSounds(key);
    const played = followPlayed(key);
    let waits: ReturnType<typeof setTimeout> | undefined;
    // A second tab on the project, where nothing is played, leaves the first one's alone.
    const settle = () => {
        if (waits === undefined) return;
        clearTimeout(waits);
        waits = undefined;
        write(key);
        sounds.settle();
    };
    const unfollow = useInk.subscribe((state, before) => {
        if (state.phrases === before.phrases && state.looked === before.looked) return;
        clearTimeout(waits);
        waits = setTimeout(settle, REST_MS);
    });
    window.addEventListener('pagehide', settle);
    return () => {
        unfollow();
        window.removeEventListener('pagehide', settle);
        settle();
        sounds.leave();
        played();
    };
}
