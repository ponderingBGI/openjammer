import type { Card } from './card';

export default {
    words: 'song, track, deck, dj, playback, backing track, play along, music file, loop, turntable, cdj, mp3, flac, cue point, hot cue',
    panel: { extraHeight: 216, width: 384 },
    tallAtRest: 218,
    panelInputs: ['song', 'press', 'play', 'stop', 'seek', 'loop', 'cue', 'bpm', 'first', 'resume', 'listen'],
    panelOutputs: ['playing', 'waiting', 'position', 'length', 'rate', 'resume', 'listening'],
    folded: ['speed', 'follow', 'keylock', 'start', 'repeat', 'level'],
    socketOnly: ['clock', 'tempo', 'beats', 'bar', 'counting'],
    // Its panel sets them, so each socket is only a way to wire one.
    inputsWhenWired: ['song', 'play', 'stop', 'seek', 'loop', 'cue', 'bpm', 'first', 'clock', 'tempo', 'beats', 'bar', 'counting', 'resume', 'listen'],
    // The wave shows them, and the button with the headphones takes its cable by itself.
    outputsWhenWired: ['playing', 'waiting', 'position', 'length', 'rate', 'beat', 'line', 'resume', 'ears', 'listening'],
} satisfies Card;
