/**
 * Which family of voices a catalogue instrument belongs to. The voice picker and
 * the importer set it on an `audio.voice`; the engine draws the voice itself
 * (`core/kinds/audio.voice`).
 */

/** The timbre families every selectable instrument maps onto. */
export type VoiceFamily =
    | 'keys'
    | 'piano'
    | 'epiano'
    | 'organ'
    | 'mallet'
    | 'bell'
    | 'pluck'
    | 'bass'
    | 'strings'
    | 'brass'
    | 'reed'
    | 'flute'
    | 'lead'
    | 'pad'
    | 'percussion'
    | 'world';

/** Keyword → family rules, checked in order against a lowercased id+name. */
const FAMILY_KEYWORDS: ReadonlyArray<readonly [RegExp, VoiceFamily]> = [
    [/electric[ -]?piano|rhodes|wurli|\bep\b/, 'epiano'],
    [/organ|accordion|harmonica|harmonium/, 'organ'],
    [/harpsichord|clavinet|clavi/, 'pluck'],
    [/vibraphone|marimba|xylophone|glockenspiel|kalimba|steel ?drum|timpani|celesta|music box/, 'mallet'],
    [/bell|tubular|chime/, 'bell'],
    [/\bkeys\b/, 'keys'],
    [/piano|grand|honky/, 'piano'],
    // `\bbass\b` (word-bounded) so real basses ("acoustic bass", "synth bass")
    // match, but "contra<bass>" and "<bass>oon" do NOT — a bowed contrabass falls
    // through to the `strings` rule and a bassoon to `reed`, instead of being
    // misrouted to the plucked-bass family.
    [/\bbass\b/, 'bass'],
    [/guitar|harp|banjo|sitar|koto|shamisen|\blute\b|mandolin|dulcimer|pluck|pizz/, 'pluck'],
    [/violin|viola|cello|contrabass|fiddle|string|orchestra|ensemble|erhu/, 'strings'],
    [/choir|voice|vocal|aah|ooh|pad|warm|sweep|halo|atmosphere|new age/, 'pad'],
    [/trumpet|trombone|tuba|horn|brass|cornet|bugle/, 'brass'],
    [/sax|clarinet|oboe|bassoon|english horn|reed|bagpipe|shanai|duduk|wind/, 'reed'],
    [/flute|piccolo|recorder|whistle|ocarina|pan ?flute|shakuhachi|blown/, 'flute'],
    [/lead|saw|square|synth ?lead|sawtooth|chiff/, 'lead'],
    [/drum|kick|snare|tom|cymbal|hat|clap|perc|agogo|woodblock|taiko|conga|bongo|tabla/, 'percussion'],
];

/** Coarse catalogue-category → family, the fallback when no keyword matches. */
const CATEGORY_FAMILY: Record<string, VoiceFamily> = {
    piano: 'piano',
    strings: 'strings',
    woodwinds: 'reed',
    brass: 'brass',
    guitar: 'pluck',
    bass: 'bass',
    synth: 'lead',
    percussion: 'mallet',
    world: 'world',
};

/**
 * Resolve an `instrumentId` (and optional display name + catalogue category) to a
 * timbre {@link VoiceFamily}. Keyword rules win (so "Church Organ" → organ even
 * though its catalogue category is "piano"); the category is the fallback; an
 * unknown input lands on the warm default `keys`.
 */
export function resolveVoiceFamily(
    instrumentId: string | undefined,
    name?: string,
    category?: string,
): VoiceFamily {
    const hay = `${instrumentId ?? ''} ${name ?? ''}`.toLowerCase();
    for (const [re, fam] of FAMILY_KEYWORDS) {
        if (re.test(hay)) return fam;
    }
    if (category && CATEGORY_FAMILY[category]) return CATEGORY_FAMILY[category];
    return 'keys';
}
