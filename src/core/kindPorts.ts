/** The ports of a kind that come in rows, and the numbers it says things by: for its card (`cards/<kind>.ts`) and for who works with it. */

/** What the `state` output of `audio.looper` says, by its number (`kinds/audio.looper/README.md`). */
export const LOOPER_STATES = ['Empty', 'Waiting for the beat', 'Recording', 'Playing', 'Recording a layer', 'Stopped', 'Paused'] as const;

/** The `state` of an `audio.looper` that a `pause` holds. */
export const LOOPER_HELD = 6;

/** The most layers an `audio.looper` has, each with its `mute<n>` input. */
export const LOOPER_LAYERS = 8;

/** The input that mutes layer `n` (from 1) of an `audio.looper`. */
export const looperMute = (n: number) => `mute${n}`;

/** The input that holds the sound of layer `n` (from 1) of an `audio.looper`, as a stored file. */
export const looperLayer = (n: number) => `layer${n}`;

/** The input that holds the key of step `n` (from 1) of a `note.steps`. */
export const stepInput = (n: number) => `s${n}`;
/** The keys of a sequencer's eight steps. */
export const STEP_INPUTS = Array.from({ length: 8 }, (_, i) => stepInput(i + 1));
/** What a `note.steps` keeps time by: it follows the song with no wire, so there is no dial. */
export const STEPS_CLOCK = ['playing', 'position', 'bpm'] as const;

/** What a fader between two moods keeps of each dial it turns (`kinds/ctl.morph/kind.oj`), and what it gives it: lines on its card. */
export const MORPH_PLACES = 16;
export const MORPH_INPUTS = ['log', ...Array.from({ length: MORPH_PLACES }, (_, i) => [`a${i + 1}`, `b${i + 1}`]).flat()];
export const MORPH_OUTPUTS = Array.from({ length: MORPH_PLACES }, (_, i) => `v${i + 1}`);

/** The inputs of a sampler's eight zones: each a sample and its root. */
export const SAMPLER_PORTS = Array.from({ length: 8 }, (_, i) => [`zone${i + 1}`, `root${i + 1}`]).flat();

/** What the face of an organ has: its nine drawbars, from the longest pipe to the shortest, and the speed of its speaker (`Nodes/drawn/Drawbars.tsx`). */
export const DRAWBARS = ['d16', 'd513', 'd8', 'd4', 'd223', 'd2', 'd135', 'd113', 'd1'] as const;
export const ORGAN_PICTURE = [...DRAWBARS, 'rotor'];

/** The input of a drum kit and the output of a keyboard that carry what its pads play. */
export const PADS = 'pads';
