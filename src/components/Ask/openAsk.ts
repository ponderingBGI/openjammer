import type { Position } from '../../engine/types';

export interface OpenAsk {
    /** Where on the canvas it is about: it opens there with a handful to add. With none it opens in the middle, empty. */
    at?: Position;
    /** What stands in it already. */
    words?: string;
    /** Show who does the asking, not the words. */
    who?: boolean;
}

/** Open the field from anywhere in the app. */
export function openAsk(detail: OpenAsk = {}): void {
    window.dispatchEvent(new CustomEvent('openjammer:ask', { detail }));
}
