import type { Card } from './card';
import { SAMPLER_PORTS } from '../kindPorts';

const DIALS = ['level', 'attack', 'decay', 'sustain', 'release'];

export default {
    words: 'mpc, pads',
    panel: { extraHeight: 560, width: 280 },
    tallAtRest: 350,
    panelDials: DIALS,
    panelInputs: [...SAMPLER_PORTS, ...DIALS],
    folded: ['loop', 'loop_start', 'loop_end', 'pedal', 'bend', 'range', 'transpose'],
    inputsWhenWired: SAMPLER_PORTS,
} satisfies Card;
