import type { Position } from '../../engine/types';

export interface OpenAsk {
    /** Where on the canvas it is about: it opens there with a handful to add. With none it opens in the middle, empty. */
    at?: Position;
    /** A place on the screen that lies over the dock: it opens just above the dock there, about what is chosen on it. */
    over?: { x: number; y: number };
    /** For a track of its own: with a shelf of what can play on one. */
    track?: boolean;
    /** What stands in it already. */
    words?: string;
    /** Show who does the asking, not the words. */
    who?: boolean;
}

/** Open the field from anywhere in the app. */
export function openAsk(detail: OpenAsk = {}): void {
    window.dispatchEvent(new CustomEvent('openjammer:ask', { detail }));
}

/** Begin to talk with the assistant, or mute their microphone in it: what the pebble does when it is held, and a pad that stands for it. */
export function pressTalk(): void {
    window.dispatchEvent(new CustomEvent('openjammer:talk'));
}
