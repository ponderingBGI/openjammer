/** What a hand does to the song all the time, by its name: typed or said, it is done at once and nobody is asked. */

import { coreParts } from '../../core/coreParts';
import { silence, toggleTransport } from '../../core/toggleTransport';
import { beginSong } from '../../song/beginSong';
import { chosenInSong } from '../../song/chosen';
import { chosenClips, chosenSounds, deleteSelection, duplicateSelection, editPoint, fadeSelection, loopFromSelection, muteSelection, splitSelectionAt } from '../../song/editingActions';
import { removeTracks } from '../../song/groups';
import { useInk } from '../../song/ink';
import { addMarker } from '../../song/ops';
import { recordNow } from '../../song/recordNow';
import { tapTempo } from '../../song/tapTempo';
import type { Arrangement } from '../../song/types';
import { songClock, useArrangementStore } from '../../store/arrangementStore';
import type { Action } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';
import { openFiles } from '../Canvas/filesToCanvas';
import { showAll } from '../Canvas/showWhole';
import { turnUp } from '../Arrangement/laneLevel';
import { nameCard } from '../Nodes/naming';
import { duplicateNotes, loosenTunes, notesToQuantize, quantizeChosenNotes, quantizeClips, splitChosenNotes, swingTunes, transposeChosenNotes, transposeTunes, tunesInHand } from '../PianoRoll/actions';

const song = () => useArrangementStore.getState();
/** Something to loop: a song, or what was just played. */
const loops = () => song().arrangement !== null || useInk.getState().phrases.length > 0;
const oneCard = () => useGraphStore.getState().selectedNodeIds.size === 1;
const notesChosen = () => 'noteIds' in (chosenInSong() ?? {});
const clipsChosen = () => !notesChosen() && chosenClips().length > 0;
/** The tempos that can be said, in beats a minute. */
const [SLOWEST, FASTEST] = [20, 300];
const bpm = () => song().arrangement?.tempoBpm ?? songClock()?.tempoBpm ?? 120;
const tempo = (bpm?: number) => window.dispatchEvent(new CustomEvent('openjammer:tempo', { detail: bpm }));

const command = (id: string, title: string, run: () => void, more: Pick<Action, 'aka' | 'enabled' | 'keywords'> = {}): Action =>
    ({ id, title, group: 'Song', targets: ['global'], surfaces: ['palette'], run, ...more });

export function songCommands(): Action[] {
    return [
        command('edit.undo', 'Undo', () => useGraphStore.getState().undo(), { keywords: ['back'] }),
        command('edit.redo', 'Redo', () => useGraphStore.getState().redo()),
        command('transport.play', 'Play', toggleTransport, { aka: ['start'], enabled: () => !song().isPlaying }),
        command('transport.stop', 'Stop', toggleTransport, { aka: ['pause'], enabled: () => song().isPlaying }),
        command('transport.from-start', 'Play from the start', () => {
            song().returnToStart();
            if (!song().isPlaying) toggleTransport();
        }, { aka: ['from the top', 'play from the top', 'from the beginning', 'start over', 'start again'], enabled: () => song().arrangement !== null }),
        command('transport.to-start', 'Go to the start', () => song().returnToStart(), { aka: ['rewind', 'go to start', 'back to the start', 'back to the top'], enabled: () => song().arrangement !== null }),
        command('transport.record', 'Record', recordNow, { aka: ['start recording'], enabled: () => !song().isRecording }),
        command('transport.record-stop', 'Stop recording', recordNow, { aka: ['record'], enabled: () => song().isRecording }),
        command('transport.silence', 'Stop all sound', silence, { aka: ['panic', 'silence', 'quiet', 'shut up', 'kill', 'all notes off', 'stop everything'] }),
        command('transport.metronome', 'Metronome', () => {
            if (!song().arrangement) beginSong();
            song().setClick(true);
        }, { aka: ['click track', 'metronome on', 'click on'], enabled: () => !song().clickEnabled }),
        command('transport.metronome-off', 'Metronome off', () => song().setClick(false), { aka: ['metronome', 'click off', 'click track', 'no click'], enabled: () => song().clickEnabled }),
        command('transport.loop', 'Loop', () => {
            const now = performance.now();
            loopFromSelection(now, now);
            // The key turns a loop off that is on already; the word never does.
            if (!song().loopEnabled) song().setLoopEnabled(true);
        }, { aka: ['loop what i played', 'loop what i just played', 'make a loop'], enabled: loops }),
        command('transport.loop-off', 'Loop off', () => song().setLoopEnabled(false), { aka: ['stop looping', 'stop the loop', 'stop loop', 'no loop', 'end the loop', 'unloop'], enabled: () => song().loopEnabled }),
        command('transport.tempo', 'Tempo', () => tempo(), { aka: ['bpm', 'speed', 'slower', 'faster', 'slow down', 'speed up'] }),
        command('transport.tap', 'Tap tempo', () => tapTempo(), { aka: ['tap the tempo'] }),
        command('heard.pad', 'Keep on a pad', () => void coreParts()?.keepLast(0), { aka: ['sample that', 'keep that', 'resample', 'skip back'], keywords: ['sampler', 'phrase', 'heard'] }),
        ...[1, 2, 4, 8].map((bars) => command(`heard.bars${bars}`, bars === 1 ? 'Keep the last bar' : `Keep the last ${bars} bars`, () => void coreParts()?.keepLast(bars), { aka: [`loop ${bars === 1 ? 'that bar' : `the last ${bars} bars`}`], keywords: ['loop', 'heard', 'resample', 'skip back'] })),
        ...([['half', 'Half time', 0.5], ['double', 'Double time', 2]] as const).map(([id, title, by]) =>
            command(`transport.${id}-time`, title, () => tempo(bpm() * by), { enabled: () => bpm() * by >= SLOWEST && bpm() * by <= FASTEST })),
        command('song.marker', 'Add marker', () => {
            const { arrangement, currentTick, mintId, apply } = song();
            apply(addMarker(arrangement ?? beginSong(), currentTick(), mintId).verbs);
        }, { aka: ['marker', 'mark this', 'cue point', 'mark here'], keywords: ['cue', 'section', 'verse', 'chorus part'] }),
        ...[[4, 4], [3, 4], [6, 8], [5, 4], [7, 8]].map(([beats, unit]) => meter(beats!, unit!)),
        command('collab.share', 'Share', () => window.dispatchEvent(new CustomEvent('openjammer:share')), { aka: ['invite', 'play together', 'jam together'], keywords: ['link', 'collaborate', 'friend', 'band', 'online'] }),
        command('files.open', 'Open file…', openFiles, { aka: ['import', 'load', 'import midi', 'import audio', 'import a song'], keywords: ['sample', 'sound', 'midi', 'picture', 'workflow', 'patch'] }),
        command('card.rename', 'Rename', () => nameCard([...useGraphStore.getState().selectedNodeIds][0]!), { aka: ['name'], enabled: oneCard }),
        command('view.show-all', 'Show everything', showAll, { aka: ['zoom to fit', 'zoom out', 'fit', 'reset view', 'show all'], keywords: ['lost', 'where'] }),
        command('view.full-screen', 'Full screen', () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}), { aka: ['fullscreen'], enabled: () => document.fullscreenEnabled }),
        ...([
            ['duplicate', 'Duplicate', duplicateSelection, duplicateNotes, ['copy', 'repeat', 'twice']],
            ['remove', 'Remove', deleteSelection, deleteSelection, ['delete', 'erase']],
            ['split', 'Split', () => splitSelectionAt(editPoint()), () => splitChosenNotes(editPoint()), ['cut', 'chop', 'slice']],
            ['quantize', 'Quantize', quantizeClips, quantizeChosenNotes, ['tighten', 'on the grid', 'timing']],
        ] as const).flatMap(([id, does, clips, notes, aka]) => [
            command(`clip.${id}`, `${does} clip`, clips, { aka: aka.flatMap((word) => [word, `${word} clip`]), enabled: clipsChosen }),
            command(`note.${id}`, `${does} notes`, notes, { aka: aka.flatMap((word) => [word, `${word} notes`]), enabled: notesChosen }),
        ]),
        command('song.quantize', 'Quantize', quantizeClips, { aka: ['tighten', 'on the grid', 'timing'], enabled: () => !notesChosen() && !clipsChosen() && notesToQuantize().length > 0 }),
        command('song.swing', 'Swing notes', swingTunes, { aka: ['swing', 'shuffle', 'groove'], enabled: () => notesChosen() || notesToQuantize().length > 0 }),
        command('song.humanize', 'Humanize', loosenTunes, { aka: ['loosen', 'less robotic', 'less like a machine', 'more human'], enabled: () => notesChosen() || notesToQuantize().length > 0 }),
        ...([
            ['Semitone up', 1, ['half step up', 'key up', 'transpose up']],
            ['Semitone down', -1, ['half step down', 'key down', 'transpose down']],
            ['Octave up', 12, ['up an octave', 'octave higher']],
            ['Octave down', -12, ['down an octave', 'octave lower']],
        ] as const).map(([title, by, aka]) =>
            command(`song.transpose.${by}`, title, () => (notesChosen() ? transposeChosenNotes : transposeTunes)(by), {
                aka: [...aka], keywords: ['transpose', 'key change', 'change key', 'pitch'], enabled: () => notesChosen() || tunesInHand().length > 0,
            })),
        ...(['in', 'out'] as const).map((edge) =>
            command(`clip.fade-${edge}`, `Fade ${edge}`, () => fadeSelection(edge), { enabled: () => clipsChosen() && chosenSounds().length > 0 })),
        command('clip.mute', 'Mute clip', muteSelection, { aka: ['silence'], enabled: clipsChosen }),
    ];
}

/** What one asking for louder or quieter hears at once, in decibels. */
const LOUDER_DB = 3;

/** What is done to a track by its name: "mute drums", "turn up the bass". */
export function trackCommands(tracks: Arrangement['tracks']): Action[] {
    return tracks.flatMap((track) => {
        const trackId = track.id ?? track.ref;
        return [
            command(`track.mute.${trackId}`, `${track.mute ? 'Unmute' : 'Mute'} ${track.name}`, () => song().apply({ kind: 'setTrackMute', trackId, mute: !track.mute }), { aka: track.mute ? ['mute'] : ['silence'] }),
            command(`track.solo.${trackId}`, `${track.solo ? 'Unsolo' : 'Solo'} ${track.name}`, () => song().apply({ kind: 'setTrackSolo', trackId, solo: !track.solo }), { aka: track.solo ? ['solo'] : ['only', 'alone'] }),
            ...([['Turn up', LOUDER_DB, 'louder'], ['Turn down', -LOUDER_DB, 'quieter']] as const).map(([does, by, word]) =>
                command(`track.${word}.${trackId}`, `${does} ${track.name}`, () => turnUp(trackId, by), { aka: [word, `${word} ${track.name}`, `${track.name} ${word}`] })),
            command(`track.remove.${trackId}`, `Remove track ${track.name}`, () => song().apply(removeTracks(song().arrangement!, [trackId])), { aka: ['delete track', `delete track ${track.name}`, `delete ${track.name} track`] }),
        ];
    });
}

function meter(beats: number, unit: number): Action {
    return command(`transport.meter.${beats}-${unit}`, `${beats}/${unit} time`, () => {
        if (!song().arrangement) beginSong();
        song().apply({ kind: 'setTimeSignature', timeSignature: [beats, unit] });
    }, { aka: ['time signature', 'meter', 'metre', 'measure', ...(beats === 3 ? ['waltz'] : [])] });
}

/** "90 bpm", "tempo 90", "5/8": the tempo or the meter those words set, if they do. */
export function timeSaid(words: string): Action | undefined {
    const said = words.trim().toLowerCase();
    const [, beats, unit] = /^(?:(?:time signature|meter|metre) )?(\d{1,2})\/(2|4|8|16)(?: time)?$/.exec(said) ?? [];
    if (Number(beats) > 0 && Number(beats) <= 32) return { ...meter(Number(beats), Number(unit)), aka: [said] };
    const [, after, before] = /^(?:(?:set )?(?:the )?(?:tempo|bpm)(?: to)? (\d{2,3})(?: bpm)?|(\d{2,3}) ?bpm)$/.exec(said) ?? [];
    const bpm = Number(after ?? before);
    return bpm >= SLOWEST && bpm <= FASTEST ? command('transport.tempo-said', `Tempo ${bpm}`, () => tempo(bpm), { aka: [said] }) : undefined;
}
