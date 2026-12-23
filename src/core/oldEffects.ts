/**
 * The old app had one Effect node, and its menu said which effect it was. Each
 * of them is a kind of its own here: which one, and which of its inputs each
 * old setting is, in the same units. For reading an old project.
 */
export const OLD_EFFECTS: Readonly<Record<string, { kind: string; ports: Readonly<Record<string, string>> }>> = {
    distortion: { kind: 'audio.distortion', ports: { amount: 'drive', level: 'level' } },
    filter: { kind: 'audio.filter', ports: { frequency: 'cutoff', q: 'resonance' } },
    reverb: { kind: 'audio.reverb', ports: { mix: 'mix' } },
    delay: { kind: 'audio.delay', ports: { time: 'time', feedback: 'feedback', mix: 'mix' } },
};
