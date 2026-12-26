/** What a person adds is heard without a cable drawn by hand, wherever there is one place for it. */

import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadLibrary, useDevices } from '../../midi/deviceStore';
import shipped from './fixtures/kinds';
import { goesOnAWire } from '../kindActions';
import { planEdit } from '../../ai/ask/patchText';
import { jointsOf, patchAfter, wiresInto } from '../joins';
import { copyBehind, firstSets, heardToo, joinLines, playsAtOnce, playsOnCanvas } from '../playsAtOnce';
import { padHasJob } from '../drumPads';
import { handLines } from '../keyboardInHand';
import { againLines, emptyOverlay, takeCopy } from '../projection';
import { docFromLines, type Kind } from '../protocol';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
/** The patch a new project opens with. */
const START = ['node keys keys.in', 'node voice audio.voice', 'node out audio.out', 'wire keys.notes -> voice.notes', 'wire voice.audio -> out.audio'];
const add = (kind: string, patch: string[] = START, beside?: string, sets?: ReadonlyMap<string, number | string>) =>
    playsAtOnce({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) }, new Set(), kind, sets, beside);

describe('what talks to the assistant', () => {
    it('is one card that speaks where the music plays', () => {
        const alone = add('audio.talkback')!;
        expect(alone[0]).toBe('node talkback audio.talkback');
        expect(alone).toContain('wire talkback.ears -> out.audio');
        expect(alone.join()).not.toContain('audio.in');
    });

    it('goes behind the microphone there is, and speaks over what is in the headphones', () => {
        const stage = [...START, 'node mic audio.in', 'node room audio.reverb', 'node phones audio.cue', 'wire mic.audio -> room.audio', 'wire voice.audio -> phones.audio'];
        expect(add('audio.talkback', stage)).toEqual(['node talkback audio.talkback', 'wire mic.audio -> talkback.audio', 'wire talkback.audio -> room.audio', 'wire voice.audio -> talkback.mix', 'wire talkback.ears -> phones.audio']);
        // With two microphones it is the one that is chosen.
        expect(add('audio.talkback', [...stage, 'node other audio.in'], 'other')).toContain('wire other.audio -> talkback.audio');
    });
});

describe('an effect', () => {
    it('goes before the speaker, where it is heard in all that plays', () => {
        expect(add('audio.reverb')).toEqual(['node reverb audio.reverb', 'wire voice.audio -> reverb.audio', 'wire reverb.audio -> out.audio']);
        expect(add('audio.reverb', START, 'out')).toEqual(add('audio.reverb'));
        expect(add('audio.duck')).toEqual(['node duck audio.duck', 'wire voice.audio -> duck.audio', 'wire duck.audio -> out.audio']);
        // With a drum kit it steps back for that, and the kit itself does not.
        const kit = [...START, 'node kit audio.drums', 'node mix audio.mix', 'wire voice.audio -> mix.a', 'wire kit.audio -> mix.b', 'wire mix.audio -> out.audio'];
        const pumps = ['node duck audio.duck', 'wire voice.audio -> duck.audio', 'wire duck.audio -> mix.a', 'wire kit.audio -> duck.by'];
        expect(add('audio.duck', kit)).toEqual(pumps);
        expect(add('audio.duck', kit, 'voice')).toEqual(pumps);
        expect(add('audio.duck', kit, 'kit')).toEqual(['node duck audio.duck', 'wire kit.audio -> duck.audio', 'wire duck.audio -> mix.b']);
    });

    it('goes behind the card that is chosen, before everything that hears it', () => {
        const two = ['node a audio.sine', 'node b audio.sine', 'node mix audio.mix', 'node out audio.out', 'wire a.audio -> mix.a', 'wire b.audio -> mix.b', 'wire mix.audio -> out.audio'];
        expect(add('audio.delay', two, 'b')).toEqual(['node delay audio.delay', 'wire b.audio -> delay.audio', 'wire delay.audio -> mix.b']);
        expect(add('audio.delay', [...two, 'node also audio.gain', 'wire b.audio -> also.audio'], 'b')).toEqual(['node delay audio.delay', 'wire b.audio -> delay.audio', 'wire delay.audio -> mix.b', 'wire delay.audio -> also.audio']);
    });

    it('goes behind the fader of an instrument that has a track', () => {
        const track = [
            'node keys keys.in', 'node voice audio.voice', 'node lane timeline.track', 'node lane-pan audio.pan', 'node lane-gain audio.gain', 'node out audio.out',
            'wire keys.notes -> lane.input', 'wire lane.notes -> voice.notes', 'wire voice.audio -> lane-pan.audio', 'wire lane.pan -> lane-pan.pan',
            'wire lane-pan.audio -> lane-gain.audio', 'wire lane.level -> lane-gain.gain', 'wire lane-gain.audio -> out.audio',
        ];
        expect(add('audio.reverb', track, 'voice')).toEqual(['node reverb audio.reverb', 'wire lane-gain.audio -> reverb.audio', 'wire reverb.audio -> out.audio']);
    });

    it('takes a sound nobody hears yet to a speaker that is free, and never away from one that is not', () => {
        expect(add('audio.delay', ['node a audio.sine', 'node out audio.out'], 'a')).toContain('wire delay.audio -> out.audio');
        expect(add('audio.delay', [...START, 'node a audio.sine'], 'a')).toEqual(['node delay audio.delay', 'wire a.audio -> delay.audio']);
    });

    it('lets a loop of a microphone be heard, and not the voice as it is sung', () => {
        const mic = [...START, 'node mic audio.in'];
        const looper = 'node looper audio.looper length=10 dry=0';
        expect(add('audio.looper', mic, 'mic')).toEqual([looper, 'wire mic.audio -> looper.audio', 'wire looper.audio -> out.audio']);
        expect(add('audio.looper', ['node out audio.out', 'node mic audio.in'], 'mic')).toEqual([looper, 'wire mic.audio -> looper.audio', 'wire looper.audio -> out.audio']);
        expect(add('audio.looper', [...mic, 'node room audio.reverb', 'wire mic.audio -> room.audio'], 'room')).toEqual([looper, 'wire room.audio -> looper.audio', 'wire looper.audio -> out.audio']);
        // A guitar in the same socket is heard as it is played.
        const called = (name: string) => playsAtOnce({ kinds: KINDS, patch: docFromLines(mic), layout: docFromLines([`node mic place x=0 y=0 text="${name}"`]) }, new Set(), 'audio.looper', undefined, 'mic');
        expect(called('Guitar')).toEqual(['node looper audio.looper length=10', 'wire mic.audio -> looper.audio', 'wire looper.audio -> out.audio']);
        expect(called('Mic Anna')![0]).toBe(looper);
        // Somebody who hears the microphone already goes on hearing it.
        expect(add('audio.looper', ['node out audio.out', 'node mic audio.in', 'wire mic.audio -> out.audio'], 'mic')).toEqual(['node looper audio.looper length=10', 'wire mic.audio -> looper.audio', 'wire looper.audio -> out.audio']);
        expect(add('audio.looper')![0]).toBe('node looper audio.looper length=10');
    });

    it('goes behind the loop of a microphone, before the speaker', () => {
        const loop = ['node out audio.out', 'node mic audio.in', 'node loop audio.looper dry=0', 'wire mic.audio -> loop.audio', 'wire loop.audio -> out.audio'];
        expect(add('audio.reverb', loop, 'loop')).toEqual(['node reverb audio.reverb', 'wire loop.audio -> reverb.audio', 'wire reverb.audio -> out.audio']);
    });

    it('stays loose where there is no sound, or no one place for it', () => {
        expect(add('audio.reverb', ['node out audio.out'])).toBeNull();
        expect(add('audio.reverb', [...START, 'node out2 audio.out'])).toBeNull();
    });
});

describe('what changes notes', () => {
    it('goes between the keyboard and what it plays', () => {
        expect(add('note.chord')).toEqual(['node chord note.chord', 'wire keys.notes -> chord.notes', 'unwire voice.notes', 'wire chord.notes -> voice.notes']);
    });

    it('goes behind the track, so that what is kept is what the hand did', () => {
        const track = ['node keys keys.in', 'node voice audio.voice', 'node lane timeline.track', 'wire keys.notes -> lane.input', 'wire lane.notes -> voice.notes'];
        for (const chosen of [undefined, 'voice']) {
            expect(add('note.arp', track, chosen)).toEqual(['node arp note.arp', 'wire lane.notes -> arp.notes', 'unwire voice.notes', 'wire arp.notes -> voice.notes']);
        }
    });

    it('goes behind what changes the notes already', () => {
        const chords = ['node keys keys.in', 'node chord note.chord', 'node voice audio.voice', 'wire keys.notes -> chord.notes', 'wire chord.notes -> voice.notes'];
        for (const chosen of [undefined, 'chord', 'voice']) {
            expect(add('note.arp', chords, chosen)).toEqual(['node arp note.arp', 'wire chord.notes -> arp.notes', 'unwire voice.notes', 'wire arp.notes -> voice.notes']);
        }
    });

    it('stays loose where no notes go', () => {
        expect(add('note.chord', ['node voice audio.voice', 'node out audio.out'])).toBeNull();
    });
});

describe('light', () => {
    it('comes as a show with its lamps, whichever is asked for', () => {
        expect(add('light.show')).toEqual(['node show light.show', 'node out2 light.out', 'wire show.picture -> out2.picture']);
        expect(add('light.out')).toEqual(['node out2 light.out', 'node show light.show', 'wire show.picture -> out2.picture']);
    });

    it('takes what is free, and shows the picture that is chosen', () => {
        expect(add('light.show', [...START, 'node lamps light.out'])).toEqual(['node show light.show', 'wire show.picture -> lamps.picture']);
        expect(add('light.out', [...START, 'node show light.show'])).toEqual(['node out2 light.out', 'wire show.picture -> out2.picture']);
        expect(add('light.out', [...START, 'node cam video.in'], 'cam')).toEqual(['node out2 light.out', 'wire cam.picture -> out2.picture']);
        const lit = [...START, 'node show light.show', 'node lamps light.out', 'wire show.picture -> lamps.picture'];
        expect(add('light.show', lit)).toEqual(['node show2 light.show', 'node out2 light.out', 'wire show2.picture -> out2.picture']);
    });
});

describe('a tuner', () => {
    it('listens to the microphone, and brings one where there is none', () => {
        expect(add('audio.tuner', [...START, 'node mic audio.in'])).toEqual(['node tuner audio.tuner', 'wire mic.audio -> tuner.audio']);
        const alone = ['node tuner audio.tuner', 'node in audio.in', 'wire in.audio -> tuner.audio'];
        expect(add('audio.tuner')).toEqual(alone);
        // An instrument of the app is in tune.
        expect(add('audio.tuner', START, 'voice')).toEqual(alone);
    });

    it('listens beside what is chosen, and takes nothing out of the way of its sound', () => {
        const chain = ['node mic audio.in', 'node amp audio.distortion', 'node out audio.out', 'wire mic.audio -> amp.audio', 'wire amp.audio -> out.audio'];
        expect(add('audio.tuner', chain, 'amp')).toEqual(['node tuner audio.tuner', 'wire amp.audio -> tuner.audio']);
    });
});

describe('an instrument', () => {
    it('leaves the keyboard to what it plays while it is a sampler with no sound yet, and takes one that plays nothing', () => {
        const song = ['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio'];
        expect(add('audio.sampler', song)!.join()).not.toContain('keys.');
        expect(add('audio.sampler', song, undefined, new Map([['zone1', 'blob:ab:Phrase.wav']]))!.join()).toContain('wire keys.notes -> sampler.notes');
        expect(add('audio.sampler', song.filter((line) => !line.includes('synth')))!.join()).toContain('wire keys.notes -> sampler.notes');
    });

    it('hears the keyboard, its bend and its pedal, and goes to the speaker', () => {
        expect(add('audio.voice', ['node keys keys.in', 'node out audio.out'], undefined, new Map([['family', 1]]))).toEqual([
            'node voice audio.voice family=1', 'wire keys.notes -> voice.notes', 'wire keys.bend -> voice.bend', 'wire keys.sustain -> voice.pedal', 'wire voice.audio -> out.audio',
        ]);
    });

    it('takes the keyboard from what it plays, which sounds on beside it', () => {
        expect(add('audio.string')).toEqual(['node string audio.string', 'unwire voice.notes', 'wire keys.notes -> string.notes', 'wire keys.sustain -> string.pedal', 'wire string.audio -> out.audio']);
    });

    it('goes into the looper that loops what is played already, so that it is laid over the loop', () => {
        const loops = (...sets: string[]) => [...START.slice(0, -1), ['node loop audio.looper', ...sets].join(' '), 'wire voice.audio -> loop.audio', 'wire loop.audio -> out.audio'];
        const sound = (patch: string[]) => add('audio.string', patch)!.at(-1);
        expect(sound(loops())).toBe('wire string.audio -> loop.audio');
        // Also with an effect on the way in, or on the way out.
        const room = ['node room audio.reverb', 'wire room.audio -> out.audio', 'wire loop.audio -> room.audio'];
        expect(sound([...loops().slice(0, -1), ...room])).toBe('wire string.audio -> loop.audio');
        expect(sound([...loops().slice(0, -2), 'wire loop.audio -> out.audio', 'node room audio.reverb', 'wire voice.audio -> room.audio', 'wire room.audio -> loop.audio'])).toBe('wire string.audio -> loop.audio');
        // It would not be heard while it is played, or it is not that looper's to loop, or nobody can say which.
        expect(sound(loops('dry=0'))).toBe('wire string.audio -> out.audio');
        expect(sound([...START, 'node loop audio.looper', 'node mic audio.in', 'wire mic.audio -> loop.audio'])).toBe('wire string.audio -> out.audio');
        expect(sound([...loops().slice(0, -1), 'node loop2 audio.looper', 'wire loop.audio -> loop2.audio', 'wire loop2.audio -> out.audio'])).toBe('wire string.audio -> out.audio');
    });

    it('sounds beside what is there, also with the metronome on, whose speaker nobody sees', () => {
        const ticking = [...START, 'node transport ctl.transport', 'node click audio.click', 'node ticks audio.out mute=1', 'wire click.audio -> ticks.audio'];
        expect(add('audio.string', ticking)).toEqual(add('audio.string'));
    });

    it('takes the keyboard when it stands on the canvas already, as from a file dropped there', () => {
        const model = { kinds: KINDS, patch: docFromLines([...START, 'node string audio.string']), layout: docFromLines([]) };
        expect(joinLines(model, new Set(), 'string')).toEqual([
            'unwire voice.notes', 'wire keys.notes -> string.notes', 'wire keys.sustain -> string.pedal',
            'node mix audio.mix', 'wire voice.audio -> mix.a', 'wire string.audio -> mix.b', 'unwire out.audio', 'wire mix.audio -> out.audio',
        ]);
    });

    it('takes the keyboard that plays when there are two, or the one that is chosen', () => {
        const two = [...START, 'node pads midi.in'];
        expect(add('audio.string', two)).toContain('wire keys.notes -> string.notes');
        expect(add('audio.string', two, 'pads')).toContain('wire pads.notes -> string.notes');
    });

    it('leaves a controller alone when it is hit on its own card, unless that plays nothing yet or is the one chosen', () => {
        const box = (lines: string[]) => lines.map((line) => line.replace('keys.in', 'midi.in'));
        expect(add('audio.drums', box(START))).toEqual(['node drums audio.drums', 'wire drums.audio -> out.audio']);
        expect(add('audio.drums', box(['node keys keys.in', 'node out audio.out']))).toContain('wire keys.notes -> drums.notes');
        expect(add('audio.drums', box(START), 'keys')).toContain('wire keys.notes -> drums.notes');
        // The keys of the computer go there: they hit what is in hand.
        expect(add('audio.drums')).toEqual(['node drums audio.drums', 'unwire voice.notes', 'wire keys.notes -> drums.notes', 'wire drums.audio -> out.audio']);
        expect(add('audio.drums', ['node out audio.out'])).toEqual(['node drums audio.drums', 'wire drums.audio -> out.audio']);
    });

    it('is heard before a keyboard comes, and stays loose where there are two and none of them plays', () => {
        expect(add('audio.string', ['node out audio.out'])).toEqual(['node string audio.string', 'wire string.audio -> out.audio']);
        expect(add('audio.string', ['node out audio.out', 'node keys keys.in', 'node pads midi.in'])).toBeNull();
    });
});

it('a plugin is what it says it is, whatever else it takes in', () => {
    const port = (name: string, flow: string, type: string) => ({ name, flow, type });
    const plugin = (id: string, instrument: boolean) => KINDS.set(id, { id, in: [port('audio', 'stream', 'audio'), port('notes', 'event', 'note')], out: [port('audio', 'stream', 'audio')], plugin: { instrument } } as unknown as Kind);
    plugin('clap.surge', true);
    plugin('clap.vocoder', false);
    expect(add('clap.surge')).toEqual(['node surge clap.surge', 'unwire voice.notes', 'wire keys.notes -> surge.notes', 'wire surge.audio -> out.audio']);
    expect(add('clap.vocoder')).toEqual(['node vocoder clap.vocoder', 'wire voice.audio -> vocoder.audio', 'wire vocoder.audio -> out.audio']);
    // A keyboard that brought a synth when it was plugged into an empty project is taken over from it whole.
    const plugged = ['node box midi.in name="Box"', 'node synth audio.poly', 'node out audio.out', 'wire box.notes -> synth.notes', 'wire box.bend -> synth.bend', 'wire synth.audio -> out.audio'];
    expect(add('clap.surge', plugged)).toEqual(['node surge clap.surge', 'unwire synth.notes', 'unwire synth.bend', 'wire box.notes -> surge.notes', 'wire surge.audio -> out.audio']);
    expect(['clap.surge', 'clap.vocoder'].map((id) => goesOnAWire(KINDS.get(id)!))).toEqual([false, true]);
});

it('a plugin that makes notes is wired like our own: a sequencer beside the keyboard, a chord between it and what it plays', () => {
    const port = (name: string, flow: string, type: string, from?: string) => ({ name, flow, type, from });
    const song = [port('song_playing', 'value', 'number', 'ctl.transport.playing')];
    const notes = port('notes', 'event', 'note');
    const plugin = (id: string, ins: object[]) => KINDS.set(id, { id, in: [...ins, ...song], out: [notes], plugin: { instrument: false } } as unknown as Kind);
    plugin('clap.pattern', []);
    plugin('clap.chords', [notes]);
    expect(add('clap.pattern')).toEqual(['node pattern clap.pattern', 'wire pattern.notes -> voice.notes']);
    expect(add('clap.chords')).toEqual(['node chords clap.chords', 'wire keys.notes -> chords.notes', 'unwire voice.notes', 'wire chords.notes -> voice.notes']);
    // It is no second keyboard: the next instrument still gets the keys.
    const beside = [...START, 'node pattern clap.pattern', 'node kit audio.drums', 'wire pattern.notes -> kit.notes'];
    expect(add('audio.string', beside)).toContain('wire keys.notes -> string.notes');
});

it('a synthesizer that sends notes too is played, and plays nothing until a cable says so', () => {
    const port = (name: string, flow: string, type: string) => ({ name, flow, type });
    const notes = port('notes', 'event', 'note');
    KINDS.set('clap.synth', { id: 'clap.synth', in: [notes], out: [port('audio', 'stream', 'audio'), notes], plugin: { instrument: true } } as unknown as Kind);
    const added = add('clap.synth')!;
    expect(added).toContain('wire keys.notes -> synth.notes');
    expect(added.filter((line) => line.includes('synth.notes ->'))).toEqual([]);
    // Chosen, it is what an instrument is added beside, not what plays it.
    const chosen = ['node keys keys.in', 'node synth clap.synth', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio'];
    expect(add('audio.string', chosen, 'synth')).toContain('wire keys.notes -> string.notes');
    expect(add('note.chord', chosen, 'synth')).toEqual(['node chord note.chord', 'wire keys.notes -> chord.notes', 'unwire synth.notes', 'wire chord.notes -> synth.notes']);
});

it('a sample, which waits to be started, goes to the speaker beside what plays', () => {
    expect(add('audio.sample', ['node out audio.out'])).toEqual(['node sample audio.sample', 'wire sample.audio -> out.audio']);
    expect(add('audio.sample', [...START, 'node out2 audio.out'])).toBeNull();
});

describe('a synthesizer that is plugged in', () => {
    const plugged = (...outputs: string[]) => useDevices.setState({ outputs });
    beforeAll(async () => { await loadLibrary(); });
    afterEach(() => plugged());

    it('is played by the keyboard, and is the one that is there', () => {
        plugged('Midi Through Port-0', 'Minilab3 MIDI', 'Minilogue xd:Minilogue xd MIDI 2 24:1');
        expect(add('midi.out')).toEqual(['node out2 midi.out', 'unwire voice.notes', 'wire keys.notes -> out2.notes', 'wire keys.bend -> out2.bend', 'wire keys.wheel -> out2.wheel', 'wire keys.sustain -> out2.sustain', 'set out2.name "Minilogue xd MIDI 2"']);
        expect(add('midi.out', START, undefined, new Map([['name', 'TR-8S']]))!.join()).not.toContain('Minilogue');
    });

    it('is left to a person where there are two', () => {
        plugged('Minilogue xd MIDI 2', 'TR-8S MIDI');
        expect(add('midi.out')!.join()).not.toContain('name');
    });
});

describe('a sequencer', () => {
    const PATTERN = 's1=57 s2=-1 s3=64 s4=60 s5=-1 s6=67 s7=64 s8=60 beats=0.25';

    it('plays the instrument in hand, or the one that is chosen, with a pattern to begin with', () => {
        expect(add('note.steps')).toEqual([`node steps note.steps ${PATTERN}`, 'wire steps.notes -> voice.notes']);
        const two = [...START, 'node string audio.string'];
        expect(add('note.steps', two, 'string')!.at(-1)).toBe('wire steps.notes -> string.notes');
        expect(add('note.steps', two)).toEqual(add('note.steps'));
        expect(add('note.steps', ['node voice audio.voice', 'node string audio.string'])).toBeNull();
        expect(add('note.steps', ['node out audio.out'])).toBeNull();
    });

    it('plays a beat on drums, and takes them only where there is nothing else to play', () => {
        expect(add('note.steps', ['node kit audio.drums'])).toEqual(['node steps note.steps s1=36 s2=42 s3=-1 s4=42 s5=38 s6=42 s7=36 s8=42 beats=0.25', 'wire steps.notes -> kit.notes']);
        expect(add('note.steps', [...START, 'node kit audio.drums'])).toEqual(add('note.steps'));
    });

    it('plays what is heard in the effect or the looper that is chosen, where that is one instrument', () => {
        const drums = [...START.slice(0, -1), 'node kit audio.drums', 'node room audio.reverb', 'node loop audio.looper', 'node mix audio.mix',
            'wire kit.audio -> room.audio', 'wire room.audio -> loop.audio', 'wire voice.audio -> mix.a', 'wire loop.audio -> mix.b', 'wire mix.audio -> out.audio'];
        for (const beside of ['kit', 'room', 'loop']) {
            const lines = add('note.steps', drums, beside)!;
            expect(lines.at(-1), beside).toBe('wire steps.notes -> kit.notes');
            expect(lines[0], beside).toContain('s1=36');
        }
        // The speaker hears both: the keyboard's own, as ever.
        expect(add('note.steps', drums, 'out')).toEqual(add('note.steps'));
    });

    it('has its pattern where it stays loose too', () => {
        expect([...firstSets('note.steps')].map(([port, value]) => `${port}=${value}`).join(' ')).toBe(PATTERN);
        expect(firstSets('note.arp').size).toBe(0);
    });
});

describe('an arpeggiator', () => {
    const between = (id = 'voice') => ['node arp note.arp', 'wire keys.notes -> arp.notes', `unwire ${id}.notes`, `wire arp.notes -> ${id}.notes`];

    it('goes between the keyboard and the instrument, whichever of the two is chosen', () => {
        for (const beside of [undefined, 'keys', 'voice', 'out']) expect(add('note.arp', START, beside), beside).toEqual(between());
        const two = [...START, 'node string audio.string', 'node pads midi.in', 'wire pads.notes -> string.notes'];
        expect(add('note.arp', two, 'voice')).toEqual(between());
        expect(add('note.arp', two, 'pads')).toEqual(['node arp note.arp', 'wire pads.notes -> arp.notes', 'unwire string.notes', 'wire arp.notes -> string.notes']);
        expect(add('note.arp', two.filter((line) => !line.includes('pads')))).toEqual(between());
    });

    it('takes the keyboard where a sequencer plays the instrument too, whose pattern stays as it is', () => {
        const both = ['node keys keys.in', 'node steps note.steps', 'node voice audio.voice', 'node mix note.mix', 'wire keys.notes -> mix.a', 'wire steps.notes -> mix.b', 'wire mix.notes -> voice.notes'];
        expect(add('note.arp', both)).toEqual(['node arp note.arp', 'wire keys.notes -> arp.notes', 'unwire mix.a', 'wire arp.notes -> mix.a']);
        expect(add('note.arp', both, 'steps')).toContain('wire steps.notes -> arp.notes');
    });

    it('stays loose with nothing to play or nobody to play it', () => {
        expect(add('note.arp', ['node keys keys.in'])).toBeNull();
        expect(add('note.arp', ['node voice audio.voice'])).toBeNull();
    });
});

describe('a recorder', () => {
    it('hears what the speaker does with no cable, or the card that is chosen', () => {
        expect(add('audio.recorder')).toBeNull();
        const two = ['node a audio.sine', 'node b audio.sine', 'node mix audio.mix', 'node out audio.out', 'wire a.audio -> mix.a', 'wire b.audio -> mix.b', 'wire mix.audio -> out.audio'];
        expect(add('audio.recorder', two)).toBeNull();
        expect(add('audio.recorder', two, 'out')).toBeNull();
        expect(add('audio.recorder', two, 'b')!.slice(1)).toEqual(['wire b.audio -> recorder.audio']);
    });
});

describe('headphones', () => {
    it('hear the chosen card before its fader, and the room hears what it did', () => {
        const song = ['node song audio.player', 'node low audio.gain', 'node out audio.out', 'wire song.audio -> low.audio', 'wire low.audio -> out.audio'];
        expect(add('audio.cue', song, 'low')).toEqual(['node cue audio.cue', 'wire low.audio -> cue.audio']);
        // A song by the output it has for them.
        expect(add('audio.cue', song, 'song')).toEqual(['node cue audio.cue', 'wire song.ears -> cue.audio']);
        expect(add('audio.cue', song)).toBeNull();
        expect(add('audio.cue', song, 'out')).toBeNull();
    });
});

describe('a copy', () => {
    /** The wires of the patch once `ids` were copied, those that were there left out. */
    const copied = (patch: string[], ...ids: string[]) => {
        const model = { kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) };
        const { lines, names } = againLines(model, takeCopy(model, emptyOverlay(), ids)!, 0, 0);
        const after = patchAfter(model.patch, lines);
        const all = patchAfter(after, heardToo({ ...model, patch: after }, new Set(), names));
        return [...all.wires].map(([to, from]) => `${from} -> ${to}`).filter((wire) => !patch.includes(`wire ${wire}`)).sort();
    };

    it('of a song that somebody listened to is not in the headphones', () => {
        expect(copied(['node song audio.player', 'node cue audio.cue', 'wire song.ears -> cue.audio'], 'song')).toEqual([]);
    });

    it('of an instrument plays beside it, into the same place', () => {
        expect(copied(START, 'voice')).toEqual(['keys.notes -> voice2.notes', 'mix.audio -> out.audio', 'voice.audio -> mix.a', 'voice2.audio -> mix.b']);
        const room = [...START.slice(0, 4), 'node room audio.reverb', 'wire voice.audio -> room.audio', 'wire room.audio -> out.audio'];
        expect(copied(room, 'voice')).toEqual(['keys.notes -> voice2.notes', 'mix.audio -> room.audio', 'voice.audio -> mix.a', 'voice2.audio -> mix.b']);
        // With its effect, both again, side by side.
        expect(copied(room, 'voice', 'room')).toEqual(['keys.notes -> voice2.notes', 'mix.audio -> out.audio', 'room.audio -> mix.a', 'room2.audio -> mix.b', 'voice2.audio -> room2.audio']);
    });

    it('of an effect goes behind it, set and turned as it is', () => {
        const room = [...START.slice(0, 4), 'node room audio.reverb size=0.9', 'node lfo ctl.lfo', 'wire voice.audio -> room.audio', 'wire lfo.value -> room.mix', 'wire room.audio -> out.audio'];
        const model = (patch: string[]) => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) });
        expect(copyBehind(model(room), new Set(), 'room')).toEqual(['node reverb audio.reverb size=0.9', 'wire room.audio -> reverb.audio', 'wire reverb.audio -> out.audio', 'wire lfo.value -> reverb.mix']);
        expect(copyBehind(model(START), new Set(), 'voice')).toBeNull();
    });

    it('of an effect is moved by a wave as the original is, and each has movement of its own', () => {
        const room = [...START.slice(0, 4), 'node room audio.reverb', 'node lfo ctl.lfo', 'node hand ctl.scale', 'node s ctl.sway rest=0.5 depth=0.4', 'wire voice.audio -> room.audio', 'wire lfo.value -> s.by', 'wire hand.value -> s.at', 'wire s.move -> room.mix', 'wire room.audio -> out.audio'];
        const patch = docFromLines(room);
        const after = patchAfter(patch, copyBehind({ kinds: KINDS, patch, layout: docFromLines([]) }, new Set(), 'room')!);
        const joints = [...jointsOf(after)].filter(([id]) => after.nodes.get(id)!.kind === 'ctl.sway');
        expect(joints.map(([, to]) => to).sort()).toEqual(['reverb.mix', 'room.mix']);
        for (const [id] of joints) {
            expect([after.wires.get(`${id}.by`), after.wires.get(`${id}.at`)]).toEqual(['lfo.value', 'hand.value']);
            expect([...after.nodes.get(id)!.sets]).toEqual([['rest', '0.5'], ['depth', '0.4']]);
        }
    });

    it('of what nobody hears is heard by nobody', () => {
        expect(copied(['node voice audio.voice', 'node out audio.out'], 'voice')).toEqual([]);
        expect(copied(START, 'keys')).toEqual([]);
    });
});

describe('a canvas somebody emptied', () => {
    const onto = (kind: string, patch: string[], beside?: string) => playsOnCanvas({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) }, new Set(), kind, undefined, beside);

    it('gets a speaker with its first sound', () => {
        expect(onto('audio.drums', [])).toEqual(['node drums audio.drums', 'node out audio.out', 'wire drums.audio -> out.audio']);
        expect(onto('audio.string', ['node keys keys.in'])).toEqual(['node string audio.string', 'node out audio.out', 'wire keys.notes -> string.notes', 'wire keys.sustain -> string.pedal', 'wire string.audio -> out.audio']);
        expect(onto('audio.sample', [])).toEqual(['node sample audio.sample', 'node out audio.out', 'wire sample.audio -> out.audio']);
    });

    it('has a Decks take what goes on by itself as its first row, and be heard where nothing does', () => {
        const beat = ['node beat note.steps', 'node kit instrument.drum-machine', 'node out audio.out', 'wire beat.notes -> kit.notes', 'wire kit.audio -> out.audio'];
        expect(onto('audio.decks', beat)).toEqual(['node decks audio.decks', 'wire kit.audio -> decks.in1', 'wire decks.audio -> out.audio']);
        expect(onto('audio.decks', ['node song audio.player', 'node out audio.out', 'wire song.audio -> out.audio'])).toEqual(['node decks audio.decks', 'wire song.audio -> decks.in1', 'wire decks.audio -> out.audio']);
        expect(onto('audio.decks', [])).toEqual(['node decks audio.decks', 'node out audio.out', 'wire decks.audio -> out.audio']);
    });

    it('has a Decks leave what is played by hand beside it, where no song that comes in makes it silent', () => {
        const heard = (patch: string[], beside?: string, song: string[] = []) => {
            const model = { kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]), song: docFromLines(song) };
            const plan = planEdit(model, new Set(), playsOnCanvas(model, new Set(), 'audio.decks', undefined, beside)!.join('\n'), { placeOf: () => ({ x: 0, y: 0 }) });
            if ('refused' in plan) throw new Error(plan.refused);
            const after = patchAfter(model.patch, plan.lines);
            const at = (input: string) => wiresInto(after, input).map(({ from }) => from).sort();
            return { speaker: at('out.audio'), row: at('decks.in1') };
        };
        expect(heard(START)).toEqual({ speaker: ['decks.audio', 'voice.audio'], row: [] });
        expect(heard(START, 'voice')).toEqual({ speaker: ['decks.audio', 'voice.audio'], row: [] });
        // Also where its notes are kept on a track.
        const kept = [...START.slice(0, 3), 'node lead timeline.track', 'wire keys.notes -> lead.input', 'wire lead.notes -> voice.notes', 'wire voice.audio -> out.audio'];
        expect(heard(kept)).toEqual({ speaker: ['decks.audio', 'voice.audio'], row: [] });
        const clip = ['node song song ppq=960', 'node lead track', 'node c clip track="lead" at=0 len=3840'];
        expect(heard(kept, undefined, clip)).toEqual({ speaker: ['decks.audio', 'voice.audio'], row: [] });
        // A clip on a track that no hand plays into gives way to a song as a beat does.
        expect(heard(kept.filter((line) => !line.endsWith('lead.input')), undefined, clip)).toEqual({ speaker: ['decks.audio'], row: ['voice.audio'] });
        // With a beat, only that is what the next song comes after.
        const both = [...START.slice(0, 4), 'node beat note.steps', 'node kit instrument.drum-machine', 'wire beat.notes -> kit.notes', 'node mix audio.mix', 'wire voice.audio -> mix.a', 'wire kit.audio -> mix.b', 'wire mix.audio -> out.audio'];
        expect(heard(both)).toEqual({ speaker: ['decks.audio', 'voice.audio'], row: ['kit.audio'] });
    });

    it('gets none with what is loose or makes no sound, nor a second one', () => {
        for (const kind of ['audio.sine', 'audio.in', 'keys.in', 'audio.reverb']) expect(onto(kind, []), kind).toBeNull();
        expect(onto('audio.drums', START)).toEqual(add('audio.drums'));
        // The metronome's own speaker is no card.
        expect(onto('audio.drums', ['node transport ctl.transport', 'node click audio.click', 'node ticks audio.out mute=1', 'wire click.audio -> ticks.audio'])).toContain('node out audio.out');
    });

    it('has its keyboard play the instrument that is there, unless something does already', () => {
        expect(onto('keys.in', ['node string audio.string', 'node out audio.out'])).toEqual(['node in keys.in', 'wire in.notes -> string.notes', 'wire in.sustain -> string.pedal']);
        expect(onto('keys.in', ['node one audio.string', 'node two audio.string'])).toBeNull();
        expect(onto('keys.in', ['node one audio.string', 'node two audio.string'], 'two')).toEqual(['node in keys.in', 'wire in.notes -> two.notes', 'wire in.sustain -> two.pedal']);
        expect(onto('keys.in', START)).toBeNull();
    });

    it('has its speaker hear what is there, and neither a microphone nor a tone', () => {
        const there = ['node string audio.string', 'node room audio.reverb', 'node kit audio.drums', 'node mic audio.in', 'node tone audio.sine', 'node echo audio.delay', 'wire string.audio -> room.audio', 'wire mic.audio -> echo.audio'];
        expect(onto('audio.out', there)).toEqual(['node out audio.out', 'wire room.audio -> out.audio', 'wire kit.audio -> out.audio']);
        expect(onto('audio.out', START)).toBeNull();
    });
});

it('leaves everything else loose, above all what would sound by itself', () => {
    for (const kind of ['audio.in', 'audio.sine', 'audio.mix', 'keys.in', 'audio.out', 'ctl.lfo', 'audio.click', 'ctl.transport']) expect(add(kind), kind).toBeNull();
});

describe('a drum kit beside a controller with pads', () => {
    beforeAll(loadLibrary);
    const at = (patch: string[]) => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) });
    const LAB = START.map((line) => line.replace('node keys keys.in', 'node keys midi.in name="Minilab3 MIDI"'));

    it('is played by its pads, and its keys stay with the instrument', () => {
        const lines = add('audio.drums', LAB)!;
        expect(lines).toContain('wire keys.pads -> drums.notes');
        expect(lines).not.toContain('unwire voice.notes');
        const joined = [...LAB, ...lines.filter((line) => !line.startsWith('unwire'))];
        // The kit that is chosen has its pads, and leaves the keys alone.
        expect(handLines(at(joined), 'keys', 'drums')).toEqual([]);
        // A second kit finds the pads taken.
        expect(add('audio.drums', joined)!.join()).not.toContain('.pads');
    });

    it('stays loose beside the keys of the computer, and a controller nobody knows', () => {
        expect(add('audio.drums')!.join()).not.toContain('.pads');
        expect(add('audio.drums', LAB.map((line) => line.replace('Minilab3', 'Nameless')))!.join()).not.toContain('.pads');
    });

    it('keeps the pads when the keys go on to an instrument', () => {
        const drums = [...LAB.map((line) => line.replace('keys.notes -> voice', 'keys.notes -> kit')), 'node kit audio.drums', 'node b audio.out', 'wire kit.audio -> b.audio'];
        expect(handLines(at(drums), 'keys', 'voice')).toEqual(expect.arrayContaining(['wire keys.notes -> voice.notes', 'wire keys.pads -> kit.notes']));
    });
});

describe('a pad with a job of its own', () => {
    it('is one whose output is wired, in either bank', () => {
        const graph = {
            nodes: new Map([['m', { data: { map: 'p1=n36|44@10 p2=n37@10' } }]]),
            connections: new Map([['w', { sourceNodeId: 'm', sourcePortId: 'p1' }]]),
        } as unknown as Parameters<typeof padHasJob>[0];
        expect([36, 44, 37, 38].map((key) => padHasJob(graph, 'm', key, 10))).toEqual([true, true, false, false]);
        expect(padHasJob(graph, 'm', 36, 1)).toBe(false);
        // One that presses a button on the screen, on the channel it says.
        const presses = { nodes: new Map([['m', { data: { does: 'loop=n40@10 play=n91' } }]]), connections: new Map() } as unknown as Parameters<typeof padHasJob>[0];
        expect([[40, 10], [40, 1], [91, 1]].map(([key, channel]) => padHasJob(presses, 'm', key!, channel!))).toEqual([true, false, true]);
    });
});
