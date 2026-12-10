import type { HintEntry } from '../Hint/hintStore';

/**
 * What each part of the pill says on hover and in explain mode. The app passes
 * its own words (`src/hints.ts`); these defaults keep the pill whole alone.
 */
export interface TransportHints {
    play: HintEntry;
    record: HintEntry;
    returnToStart: HintEntry;
    loop: HintEntry;
    click: HintEntry;
    tempo: HintEntry;
    position: HintEntry;
}

/** The pill's own words, used for any part the app does not name. */
export const TRANSPORT_HINTS: TransportHints = {
    play: { hint: 'Play', explain: 'Starts and stops the transport.' },
    record: { hint: 'Record', explain: 'Records onto the armed tracks.' },
    returnToStart: { hint: 'Return to start', keys: 'Home' },
    loop: { hint: 'Loop', explain: 'Plays the loop range over and over.' },
    click: { hint: 'Click', explain: 'The metronome. Hold or right-click for count-in.' },
    tempo: { hint: 'Tempo', explain: 'Drag to change it; double-click to type.' },
    position: { hint: 'Position', explain: 'Click to type where to jump.' },
};
