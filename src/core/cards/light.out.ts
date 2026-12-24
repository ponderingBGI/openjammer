import type { Card } from './card';

export default {
    name: 'Lamps',
    words: 'stage lights, lighting, dmx, sacn, artnet, art-net, wled, led, par, fixtures',
    remark: 'sends light to real lamps over the network: each pixel across the picture is a lamp; first is the address of the first lamp, makes its channels, to the address of the node, empty for everybody',
    panel: { extraHeight: 100, width: 256 },
    panelDials: ['picture'],
    panelInputs: ['picture'],
    panelOutputs: ['said'],
    outputsWhenWired: ['said'],
    folded: ['rate', 'lamps', 'makes', 'first', 'apart', 'universe', 'over', 'to'],
} satisfies Card;
