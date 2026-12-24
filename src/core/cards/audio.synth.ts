import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'Synthesizer',
    words: 'oscillators, ladder filter, analog synth, portamento, glide',
    remark: 'to build a sound from its waves and filter; for a lead, bass, pad or pluck that is good at once take an instrument.synth-*',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    panelInputs: ['pedal', 'bend'],
    inputsWhenWired: ['pedal', 'bend'],
    folded: ['range', 'transpose', 'touch', 'width', 'unison', 'detune', 'spread', 'first', 'second', 'interval', 'sub', 'noise', 'resonance', 'tone', 'follow', 'drive', 'sweep', 'filter_attack', 'filter_decay', 'filter_sustain', 'vibrato', 'wobble', 'rate', 'onset', 'glide', 'mono'],
    pictured: ['attack', 'decay', 'sustain', 'release', 'level', 'wave', 'cutoff'],
    groups: {
        Wave: ['wave', 'width', 'first', 'second', 'interval', 'transpose', 'unison', 'detune', 'spread', 'sub', 'noise'],
        Filter: ['cutoff', 'resonance', 'drive', 'tone', 'follow', 'sweep', 'filter_attack', 'filter_decay', 'filter_sustain'],
        Loudness: ['attack', 'decay', 'sustain', 'release', 'touch', 'level'],
        Movement: ['vibrato', 'wobble', 'rate', 'onset', 'glide', 'range', 'mono'],
    },
    front: ['wave', 'cutoff', 'resonance', 'unison', 'glide', 'level'],
} satisfies Card;
