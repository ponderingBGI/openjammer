import type { Card } from './card';

export default {
    words: 'clock',
    tallAtRest: 552,
    // The transport of the app shows where the song is.
    panelOutputs: ['playing', 'counting', 'position', 'bpm', 'bar_number', 'beat_number'],
    socketOnly: ['play', 'pause', 'stop', 'seek', 'ramp', 'unit', 'loop_from', 'loop_to', 'autoplay', 'map'],
} satisfies Card;
