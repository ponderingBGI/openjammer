/**
 * The marks a projected core node carries, in a leaf module with no imports:
 * the always-loaded node wrapper reads them on every page, and importing them
 * from `projection.ts` would pull the whole projection into the entry chunk
 * of a page that never runs on the core.
 */

/** The open id prefix a generic face is registered under in the dynamic registry. */
export const CORE_PLUGIN_PREFIX = 'core:';

/** The `data` key every projected node carries: the kind it runs. */
export const CORE_KIND_KEY = 'coreKind';

/**
 * The `data` key that says which inputs a wire feeds: `{ input: 'node.output' }`.
 * A driven input holds what the wire brings, not its constant, so a face shows
 * it as driven and offers no control for it. Where something moves the input
 * around where it is ({@link CORE_SWAYS_KEY}), it is the cable that turns it, if any.
 */
export const CORE_DRIVEN_KEY = 'coreDriven';

/**
 * The `data` key that says what moves a dial around where the hand has it, by
 * input. Such an input is wired and still the hand's, or that of the cable that turns it.
 */
export const CORE_SWAYS_KEY = 'coreSways';
/** One dial's movement: what stands on its cable (a `ctl.sway`, by its id at this level) and what that is set to. */
export interface Sway {
    node: string;
    /** How much of the dial's way it takes, from -1 to 1. */
    depth: number;
    /** What the source is when nothing moves. */
    rest: number;
    /** The dial's ends. */
    min: number;
    max: number;
}
/** Whether the output `from` is what moves a dial, and not what turns it. */
export const isMoving = (sway: Sway | undefined, from: string | undefined): boolean => sway !== undefined && from === `${sway.node}.move`;
/** What moves the dial of `port`, off its node's `data`. */
export const swayOf = (data: unknown, port: string): Sway | undefined => (data as Record<typeof CORE_SWAYS_KEY, Record<string, Sway> | undefined> | undefined)?.[CORE_SWAYS_KEY]?.[port];

/** On a microphone with a track in the song: that track, and whether what is sung now is heard with it ({@link MicTrack}). */
export const CORE_MIC_TRACK_KEY = 'coreMicTrack';
/** On a microphone with no track that nobody hears live. */
export const CORE_MIC_UNHEARD_KEY = 'coreMicUnheard';
export interface MicTrack {
    id: string;
    live: boolean;
}

/** The kind that is the patch's sound input: a microphone, a guitar. */
export const AUDIO_IN_KIND = 'audio.in';

/** What a library row carries when it is dragged on the core: its `blob:<hash>:<name>` constant. */
export const BLOB_DRAG_TYPE = 'application/x-openjammer-blob';

/**
 * Whether a dragged text is a blob constant as the library writes one
 * (`blob:<hash>` or `blob:<hash>:<name>`): what a drag carries is any page's to
 * set, so nothing else is put in an op line.
 */
export const isBlobConstant = (text: string): boolean => /^blob:[0-9a-f]{64}(:[A-Za-z0-9._-]+)?$/.test(text);

/**
 * What the canvas adds to an output's socket id when the kind has an input of
 * the same name (`audio.gain` hears `audio` and makes `audio`). The canvas
 * finds a socket by node and id alone, so two sockets with one id would be one
 * socket to it: a drag from the output would pick up the input's cable. A core
 * name never holds `:`, so the core's own name comes back by {@link corePortName}.
 */
export const OUTPUT_SOCKET_SUFFIX = ':out';

/** The core port name a canvas socket id stands for. */
export function corePortName(socketId: string): string {
    return socketId.endsWith(OUTPUT_SOCKET_SUFFIX) ? socketId.slice(0, -OUTPUT_SOCKET_SUFFIX.length) : socketId;
}
