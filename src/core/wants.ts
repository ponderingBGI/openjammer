/**
 * What somebody wants when a thing is the answer: "like in a cave" for a
 * reverb. The search by meaning reads these (`ai/meaning`), each phrase by
 * itself. What people call a thing stands with its card (`cards/`, `words`)
 * and in `recorded.ts`, for those are its names.
 */

import { listed } from './listed';

const WANTS: Readonly<Record<string, string>> = {
    // What changes a sound.
    'audio.reverb': 'like in a cave, in a tunnel, far away, in a big empty space, in a church, dreamy and spacious, make it less dry, atmosphere around the sound, underwater cathedral, floating, distant',
    'audio.delay': 'repeats that fade away, call and answer, bouncing off mountains, rhythmic repeats, spacey dub, longer tail on the voice',
    'audio.convolution': 'sound like a real room, sound of a speaker cabinet, through an old radio, inside a real place',
    'audio.lowpass': 'muffled, behind a wall, from the next room, under water, less bright, darker, take the harshness out, dull, softer highs, warmer',
    'audio.filter': 'through a telephone, thin it out, remove the rumble, only the middle, less boomy, tinny, brighter, darker',
    'audio.eq': 'too much sibilance, voice is too thin, more bass, less bass, more treble, take out the boxiness, clearer voice, muddy sound, brighter and clearer, shape the tone, sounds harsh, cleaner vocals, more presence',
    'audio.isolator': 'take the bass out for the drop, dj style bass cut, only the highs, turn off the low end',
    'audio.sweep': 'filter that opens slowly, build up before the drop, wah that follows my playing, rising tension',
    'audio.distortion': 'angry, aggressive, dirty, rock guitar, louder and rougher, warm and fuzzy, broken amplifier, crunchy, heavy metal, more grit',
    'audio.crush': 'old video game, dusty old record, broken digital, cheap toy, vintage sampler, gritty, retro console, low quality on purpose',
    'audio.compressor': 'my kick is weak, even out the volume, make quiet parts louder, more punch, voice jumps in volume, tighter drums, keep it steady, sit in the mix',
    'audio.limiter': 'stop it from clipping, protect the speakers, never too loud, red peaks',
    'audio.master': 'make the whole song louder, sound finished, ready to release, sound like on Spotify, final polish',
    'audio.duck': 'make room for the kick, music goes down when I speak, breathing with the beat, pumping house music, quieter under the voice',
    'audio.chorus': 'thicker, wider, more voices at once, shimmering, eighties guitar, lush, like a choir of itself, fuller',
    'audio.flanger': 'jet plane, metallic swoosh, psychedelic guitar, sweeping robot',
    'audio.phaser': 'swirling, moving, psychedelic, funky guitar, spinning, seventies',
    'audio.tremolo': 'wobbling volume, trembling, pulsing in time, chopped up, surf guitar, shaking, flicker, wobbly',
    'audio.pitch': 'higher voice, lower voice, chipmunk, deep monster voice, demon, one octave down, sing in harmony with myself',
    'audio.tune': 'fix my singing, off key, out of tune voice, modern pop vocals, sing perfectly, wrong notes in my singing',
    'audio.vocoder': 'sound like a robot, talking synthesizer, android, machine that sings, electronic voice',
    'audio.width': 'wider, bigger stereo, narrower, mono, fill the whole room from left to right, all around me',
    'audio.pan': 'move it to the left, move it to the right, only in one ear, place it in the room',
    'audio.gain': 'louder, quieter, turn it up, turn it down, more volume',
    'audio.repeat': 'stuttering, stuck on a beat, machine gun fill, freeze the sound, glitchy fill',
    'audio.brake': 'record slowing down, tape stop, power cut, stop like a turntable, ending that dies',
    'audio.multiply': 'metallic bells, alien, dalek, science fiction, inharmonic',
    // What makes one.
    'audio.noise': 'wind, rain, ocean waves, static of an old television, a riser, air, hiss of a tape',
    'audio.sampler': 'play my own sounds on pads, finger drumming, trigger sounds, sound effects on buttons',
    'audio.slicer': 'cut up a loop, rearrange a break, old school hip hop beat, jungle drums',
    'audio.looper': 'build a song alone, layer myself, record and repeat, one man band, stack my voice',
    'audio.synth': 'sci-fi, electronic, retro analog, acid, techno, squelchy, buzzing',
    'instrument.synth': 'electronic, eighties, buzzing, techno, retro, futuristic',
    'instrument.synth-pad': 'dreamy, floating, ambient, soft background, wide and slow, atmosphere, meditation, warm blanket of sound, outer space, dark and slow, calm',
    'instrument.synth-lead': 'cutting melody, trance, solo over everything, bright electronic melody',
    'instrument.synth-bass': 'deep electronic low end, dubstep, techno bass, sub that shakes the room, fat, wobble bass',
    'instrument.synth-strings': 'eighties film, soft electronic orchestra, wide and warm, synth pop, slow and dreamy',
    'instrument.synth-pluck': 'short bouncy notes, tropical house, playful electronic, rain drops, happy dance music',
    'instrument.synth-brass': 'eighties fanfare, big electronic horns, stadium intro',
    'instrument.piano': 'sad ballad, emotional, classical, singer and songwriter, intimate, lonely, wedding, something sad',
    'instrument.electric-grand': 'eighties ballad, bright piano, rock ballad',
    'instrument.electric-piano': 'smooth soul, late night jazz, warm keys, neo soul, r&b, lounge, mellow, cozy',
    'instrument.harpsichord': 'baroque, royal court, old europe, period film, haunted castle',
    'instrument.organ': 'gospel, sixties rock, soul, jazz trio, spinning speaker',
    'instrument.pipe-organ': 'church, cathedral, vampire castle, solemn, funeral, holy, dramatic, horror film',
    'instrument.harmonica': 'campfire, cowboy, western, blues, lonely train',
    'instrument.guitar': 'rock, indie band, riff, clean electric, surf',
    'instrument.acoustic-guitar': 'campfire, folk, singer and songwriter, strumming, country, summer evening, intimate',
    'instrument.nylon-guitar': 'spanish, flamenco, bossa nova, beach, romantic dinner, latin',
    'instrument.bass': 'groove, low end of a band, funk, foundation, rock band',
    'instrument.double-bass': 'jazz club, walking low notes, rockabilly, smoky bar, film noir',
    'instrument.violin': 'crying melody, romantic, gypsy, fiddle tune, sad solo, folk dance',
    'instrument.cello': 'deep and emotional, melancholic, film music, sorrow, warm and sad, noble',
    'instrument.strings': 'battle music, goosebumps, orchestra, epic, cinematic, film score, big and emotional, dramatic, tears, hollywood, tension',
    'instrument.pizzicato': 'sneaking, playful, cartoon, curious, tiptoe, comedy',
    'instrument.harp': 'heaven, dream sequence, angels, fairy tale, water drops, magical',
    'instrument.trumpet': 'fanfare, victory, mariachi, jazz solo, heroic, king arrives',
    'instrument.french-horn': 'heroic, epic adventure, hunting, star wars, noble, mountains',
    'instrument.brass': 'battle music, big band, triumphant, funk horns, marching band, bold, celebration, action film',
    'instrument.saxophone': 'late night, sexy, jazz club, smooth, eighties solo, smoky bar, careless',
    'instrument.clarinet': 'klezmer, swing, woody and soft, old new york, gershwin',
    'instrument.flute': 'forest, birds, light and airy, nature, morning, innocent, medieval',
    'instrument.oboe': 'nostalgic, longing, pastoral, delicate melody',
    'instrument.vibraphone': 'cool jazz, dreamy metal, elevator, lounge, soft bells',
    'instrument.marimba': 'jungle, rain forest, wooden, playful, africa, tropical, phone ringtone',
    'instrument.glockenspiel': 'lullaby, music box, christmas, snow, music for children, sparkling, winter, tiny bells, magic',
    'instrument.tubular-bells': 'church bell, wedding, clock tower, horror, midnight, christmas',
    'instrument.kalimba': 'lullaby, falling asleep, thumb piano, africa, soft and playful, rain drops, relaxing',
    'instrument.drums': 'beat, real drummer, rock band, groove, rhythm section',
    'instrument.drum-machine': 'rap, hip hop beat, techno kick, trap, electronic beat, house, eighties beat, 808',
    'instrument.brushes': 'soft jazz drums, quiet drummer, ballad beat, smoky club, gentle rhythm',
    // What plays by itself, and what moves things.
    'note.arp': 'notes one after the other, play chords by itself, running notes, eighties sequence, tron, stranger things',
    'note.steps': 'plays by itself, repeating pattern, robot drummer, techno pattern, melody that loops',
    'note.chord': 'play whole chords with one finger, make it fuller, harmonise my melody, I can not play piano',
    'ctl.lfo': 'moves by itself, slowly changing, breathing, dubstep wobble, alive, up and down on its own',
    'ctl.morph': 'go from calm to wild with one knob, fade between two moods, change everything at once',
};

/** What people want when they mean this kind. */
export const wantsFor = (kind: string): readonly string[] => (WANTS[kind] ? listed(WANTS[kind]) : []);
/** For the test: every kind named here is one there is. */
export const WANTED = Object.keys(WANTS);
