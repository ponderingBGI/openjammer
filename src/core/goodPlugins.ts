/**
 * Which free plugins come first when a person types what they need. The list
 * the app carries has hundreds, and says nothing of which are good. These are
 * chosen by hand: well known or well made, and those there are for Linux were
 * played here with nothing set. Best first; for one that a computer cannot
 * have, the next takes its place. A row's words are what people type, also
 * where the plugin itself does not say so.
 */

const GOOD: ReadonlyArray<readonly [words: string, plugins: string]> = [
    ['synth, synthesizer', 'Surge XT, OB-Xf, Odin 2, Dexed, Firefly Synth 2, Ultramaster KR-106'],
    ['pad', 'OB-Xf, Surge XT, Ultramaster KR-106'],
    ['analog synth, analogue, oberheim', 'OB-Xf, CA-72, Monique, Ultramaster KR-106'],
    ['moog, minimoog', 'CA-72, Monique'],
    ['juno', 'Ultramaster KR-106'],
    ['fm synth, dx7, yamaha', 'Dexed, Six Sines'],
    ['wavetable', 'Surge XT, Terrain'],
    ['physical modelling, bells, marimba, mallets', 'RipplerX'],
    ['bass synth, synth bass', 'Monique, JC303, SquelchBox'],
    ['303, tb-303, acid', 'JC303, SquelchBox'],
    ['808, 808 bass', 'Bombo, Niner, Geonkick'],
    ['kick, kick drum', 'ChowKick, Geonkick, Bombo, Niner'],
    ['drum machine', 'Bombo, Niner, Geonkick, Simple 606'],
    ['drums, drum kit', 'Pro Punk Drums, Geonkick, Bombo, Niner'],
    ['strings, violin, viola, cello', 'Viola Ex Machina'],
    ['choir', 'Chorus Ex Machina, MonkSynth'],
    ['organ', 'Aeolus, Organ'],
    ['hammond, tonewheel', 'Organ'],
    ['chiptune, 8-bit, gameboy', 'PAPU'],
    ['granular', 'gRainbow, Prism'],
    ['sampler', 'INTERSECT, Sfizioso Player, SMS Anville Sampler'],
    ['reverb, room, hall, plate', 'Dragonfly Reverb, Cloud Reverb, RoomReverb, DuskVerb 2, Vitalium Verb'],
    ['shimmer', 'DuskVerb 2'],
    ['delay, echo', 'QDelay, WSTD DLAY, dm-SpaceEcho'],
    ['tape echo, tape delay, space echo', 'dm-SpaceEcho, QDelay'],
    ['tape', 'Chow Tape Model, The Kiss of Shame Rev2, dm-SpaceEcho, QDelay'],
    ['compressor', 'ZL Compressor, Multi-Comp, Valentine, lamb'],
    ['multiband compressor', 'Multi-Comp'],
    ['limiter, loudness, maximizer', 'ZL Limiter, lamb, PeakEater'],
    ['mastering', 'ZL Equalizer 2, ZL Limiter, 4K EQ, Multi-Comp'],
    ['eq, equalizer', 'ZL Equalizer 2, 4K EQ, Pult EQ'],
    ['saturation, warmth', 'ZL Warm, ZL Inflator, Pult EQ'],
    ['distortion', 'Fire, BYOD, Wolf Shaper, dm-TubeScreamer'],
    ['overdrive, tube screamer', 'dm-TubeScreamer, TS-M1N3, ChowCentaur'],
    ['klon', 'ChowCentaur'],
    ['fuzz', 'dm-BigMuff'],
    ['lo-fi, bitcrusher', 'Crrshrr, WSTD CRSHR'],
    ['guitar amp, amp sim, bass amp', 'AIDA-X, NeuralRack, Neural Amp Modeler, AmpForge'],
    ['cabinet', 'LoadBox, AmpForge'],
    ['autotune, pitch correction', 'SnapTune, QPitch'],
    ['vocal, voice', 'SnapTune, Gala, Noise Suppression For Voice'],
    ['de-esser', 'Gala'],
    ['noise reduction, noise suppression, denoise', 'Noise Suppression For Voice'],
    ['noise gate', 'Vocal Gate'],
    ['pitch shifter, harmonizer', 'stftPitchShift'],
    ['chorus', 'Lupex Chorus BBD, VitalChorus'],
    ['flanger', 'Steep Flanger'],
    ['phaser', 'LongPhaser, ChowPhaser'],
    ['filter', 'FILT-R, Two Filters'],
    ['trance gate, sidechain, pumping', 'GATE-12'],
    ['stereo width, widener', 'InstaWidth'],
    ['tuner', 'Trace Tuner'],
    ['analyzer, spectrum, loudness meter', 'Open Audio Analyzer'],
    ['arpeggiator', 'Ostinato'],
];

const listed = (said: string) => said.split(', ');

/** By plugin: the words it is good for, and its place among those that are, over all rows. */
export const GOOD_FOR: ReadonlyMap<string, Readonly<Record<string, number>>> = (() => {
    const by = new Map<string, Record<string, number>>();
    GOOD.forEach(([words, plugins], row) => listed(plugins).forEach((name, place) => {
        const mine = by.get(name) ?? {};
        for (const word of listed(words)) mine[word] = row * 10 + place;
        by.set(name, mine);
    }));
    return by;
})();
