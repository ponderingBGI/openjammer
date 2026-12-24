import type { Card } from './card';
import { SAMPLER_PORTS } from '../kindPorts';

export default {
    words: 'mpc, pads',
    panel: { extraHeight: 200, width: 280 },
    tallAtRest: 250,
    panelInputs: SAMPLER_PORTS,
    plays: SAMPLER_PORTS.filter((port) => port.startsWith('zone')),
    folded: ['level', 'attack', 'decay', 'sustain', 'release', 'loop', 'loop_start', 'loop_end', 'pedal', 'bend', 'range', 'transpose'],
    groups: {
        Loudness: ['level', 'attack', 'decay', 'sustain', 'release', 'pedal'],
        Loop: ['loop_start', 'loop_end', 'loop'],
        Pitch: ['transpose', 'bend', 'range'],
    },
    front: ['level', 'attack', 'decay', 'sustain', 'release', 'transpose'],
    inputsWhenWired: SAMPLER_PORTS,
} satisfies Card;
