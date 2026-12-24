import type { Card } from './card';

export default {
    words: 'clock',
    tallAtRest: 552,
    // The transport of the app shows where the song is.
    panelOutputs: ['playing', 'counting', 'position', 'bpm', 'bar_number', 'beat_number', 'bar_start', 'per_bar', 'unit'],
    // Whose tempo it is, which the app keeps for itself.
    panelInputs: ['given'],
    inputsWhenWired: ['given'],
    // For what is told the meter, as a plugin is, with no cable.
    outputsWhenWired: ['bar_start', 'per_bar', 'unit'],
    socketOnly: ['play', 'pause', 'stop', 'seek', 'ramp', 'unit', 'loop_from', 'loop_to', 'autoplay', 'map'],
} satisfies Card;
