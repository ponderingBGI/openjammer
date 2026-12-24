/** What the interface knows of a kind that the kind's ports cannot say: one file per kind, `cards/<kind>.ts`. Everything is optional. */
export interface Card {
    /** A name that says more than the id's last word. No two kinds have the same. */
    name?: string;
    /** What people call it, beside its name, for the field on the canvas: separated by commas. */
    words?: string;
    /** What the assistant is told when it reads the kind, in one line. */
    remark?: string;
    /** The room its own panel (`src/components/Nodes/faces/<kind>.tsx`) takes above the dials, and the card's width when 200 is too narrow. */
    panel?: { extraHeight: number; width?: number };
    /** How tall the card is at rest, when it is more than 240. */
    tallAtRest?: number;
    /** How wide the card is at rest, when the words on it need more than its dials do. */
    wideAtRest?: number;
    /** Inputs the panel draws a control for, each with its socket. */
    panelDials?: readonly string[];
    /** Every input the panel draws itself: the face below gives them no dial. */
    panelInputs?: readonly string[];
    /** Outputs the panel shows: they are not read out again below. */
    panelOutputs?: readonly string[];
    /** Inputs that stay folded until the card is opened: seldom turned, or set by a wire. */
    folded?: readonly string[];
    /** What it plays: with a sound in none of these the card is a place for one, and nothing else (`emptyCard.ts`). */
    plays?: readonly string[];
    /** Inputs that the card's picture shows, turned by its beads. */
    pictured?: readonly string[];
    /** Its dials in groups, by the name of each, when it has too many for a card: they stand inside it, as on the front of a synthesizer. */
    groups?: Readonly<Record<string, readonly string[]>>;
    /** Those of them that are on the card as well: the few a hand goes to first. */
    front?: readonly string[];
    /** Inputs that are a socket and no control. */
    socketOnly?: readonly string[];
    /** Inputs that show their socket only once they are wired, or while a wire is being dragged. */
    inputsWhenWired?: readonly string[];
    /** The same for outputs. */
    outputsWhenWired?: readonly string[];
    /** It is played on its own card, with no keyboard: a drum kit is hit. */
    playedByHand?: true;
    /** Values a new one starts with, where the kind's own defaults are not what a player wants first. */
    starts?: ReadonlyArray<readonly [input: string, value: number]>;
    /** Ready set ones, by a name of their own: a "Low cut" is a filter. Each with what else people call it, and what it sets. */
    ready?: Readonly<Record<string, { words: string; sets: Readonly<Record<string, number>> }>>;
}

/** What a picture of a sound (`Nodes/drawn`) adds to the height of its card. */
export const PICTURE_HEIGHT = 116;
