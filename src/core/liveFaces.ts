/**
 * The core kinds whose generic face carries a live panel above its dials:
 * a piano to play, a MIDI door, the voices sounding, a sample to drop. The
 * dials and the driven list stay those of the generic face; the panel adds
 * what a kind's manifest cannot say. Sizes here so the projection lays
 * cards out without React.
 */

export interface LiveFace {
    /** Height the panel adds to the generic card. */
    extraHeight: number;
    /** Card width, when the panel needs more than the generic 200. */
    width?: number;
}

export const LIVE_FACES: Readonly<Record<string, LiveFace>> = {
    'keys.in': { extraHeight: 150, width: 300 },
    'midi.in': { extraHeight: 172, width: 300 },
    'audio.poly': { extraHeight: 40 },
    'audio.sample': { extraHeight: 104, width: 240 },
};
