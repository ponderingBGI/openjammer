import type { Card } from './card';
import { LOOPER_LAYERS, looperLayer, looperMute } from '../kindPorts';

const LAYERS = Array.from({ length: LOOPER_LAYERS }, (_, i) => [looperMute(i + 1), looperLayer(i + 1)]).flat();
/** The tape shows them. */
const SHOWN = ['state', 'layers', 'kept', 'old', 'position', 'loop', 'level', 'resume'];

export default {
    words: 'loop, loop pedal, loop station, loops, overdub, live looping',
    panel: { extraHeight: 216, width: 304 },
    tallAtRest: 309,
    panelDials: ['length'],
    panelInputs: ['press', 'record', 'play', 'stop', 'pause', 'clear', 'undo', 'drop', 'back', 'length', 'playing', 'position', 'bpm', 'waits', 'resume', ...LAYERS],
    panelOutputs: SHOWN,
    folded: ['wet', 'dry'],
    // `press` shows: it is the one a pedal or a pad goes to.
    inputsWhenWired: ['record', 'play', 'stop', 'pause', 'clear', 'undo', 'drop', 'back', 'beat', 'playing', 'position', 'bpm', 'waits', 'resume', ...LAYERS],
    outputsWhenWired: SHOWN,
} satisfies Card;
