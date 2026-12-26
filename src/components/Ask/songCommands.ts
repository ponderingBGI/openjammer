/** What a hand does to the song all the time, by its name: typed or said, it is done at once and nobody is asked. */

import { hearTake } from '../../core/audition';
import { coreParts } from '../../core/coreParts';
import { backwards, toFullLevel } from '../../core/workOnSounds';
import { silence, toggleTransport } from '../../core/toggleTransport';
import { beginSong, laneOf } from '../../song/beginSong';
import { bringIn } from '../../song/bringIn';
import { chosenInSong } from '../../song/chosen';
import { carryPart, chosenClips, chosenSounds, chosenTracks, deleteSelection, duplicateSelection, editPoint, fadeSelection, loopFromSelection, muteSelection, splitSelectionAt } from '../../song/editingActions';
import { removeTracks } from '../../song/groups';
import { playedForSong, useInk } from '../../song/ink';
import { addMarker, deleteTime, moveTime } from '../../song/ops';
import { fadedOut } from '../../song/fadeOut';
import { goBySections, goTo, plainName, sectionMeant, sectionNamed, stayHere, stayIn, staying } from '../../song/goTo';
import { canDrop, dropPlayed } from '../../song/hands';
import { keepShown, playSong, shownNotes, showsInk } from '../../song/playInk';
import { recordNow } from '../../song/recordNow';
import { tapTempo } from '../../song/tapTempo';
import type { SectionSpan } from '../../song/sections';
import { slowedAtEnd, steady, tempoFrom } from '../../song/tempoChanges';
import { meterFrom, oneBar, oneMeter } from '../../song/meterChanges';
import { barEnd, barStart, barToTick, meterAt, tickToBarBeat, timebase } from '../../song/time';
import type { Arrangement } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useAskStore } from '../../store/askStore';
import { tempoNow, useArrangementStore } from '../../store/arrangementStore';
import type { Action } from '../../store/commandRegistry';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { saveTake } from '../Export/saveTake';
import { share, SHARED } from '../Arrangement/sending';
import { openFiles } from '../Canvas/filesToCanvas';
import { showAll } from '../Canvas/showWhole';
import { zoomBy } from '../Canvas/zoomBy';
import { panOf, sayPan, setPan, turnUp } from '../Arrangement/laneLevel';
import { laneTools } from '../Arrangement/laneTools';
import { nameCard, nameTrack } from '../Nodes/naming';
import { isAddonOn } from '../../core/addons';
import { useDevices } from '../../midi/deviceStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { canCue, canRecordMix, cardsTaking, cueCard, endTakes, hearOnly, muteSpeakers, newestTake, openSpeaker, recordMix, someSilent, speakerIs, withTake } from './cardCommands';
import { INTERVALS, type Mode } from '../../music/scale';
import { findKey, keyName, MODE_NAMES, type Key } from '../../music/key';
import { endMidiLearn, midiLearn } from './midiLearn';
import { openAsk } from './openAsk';
import { duplicateNotes, loosenTunes, notesToQuantize, quantizeChosenNotes, quantizeClips, reverseTunes, splitChosenNotes, swingTunes, transposeChosenNotes, transposeTunes, tunesInHand, tunesJustPlayed } from '../PianoRoll/actions';
import { songKey } from '../PianoRoll/songKey';

const song = () => useArrangementStore.getState();
/** Something to loop: a song, or what was just played. */
const loops = () => song().arrangement !== null || useInk.getState().phrases.length > 0;
const oneCard = () => useGraphStore.getState().selectedNodeIds.size === 1;
const chosenCard = () => (oneCard() ? useGraphStore.getState().nodes.get([...useGraphStore.getState().selectedNodeIds][0]!) : undefined);
const notesChosen = () => 'noteIds' in (chosenInSong() ?? {});
const clipsChosen = () => !notesChosen() && chosenClips().length > 0;
/** With nothing chosen the whole song is meant, and with it what was just played: what is seen there is heard, and so it is changed. */
const onAll = (run: () => void) => () => {
    if (!chosenInSong()) void keepShown();
    run();
};
const justPlayed = () => !chosenInSong() && shownNotes().length > 0;
/** Whether there are notes to move up or down: those that are chosen, or the tunes of the song. */
export const hasTunes = () => notesChosen() || tunesInHand().length > 0 || (!chosenInSong() && tunesJustPlayed());
const hasNotes = () => notesChosen() || notesToQuantize().length > 0 || justPlayed();
/** The tempos that can be said, in beats a minute. */
const [SLOWEST, FASTEST] = [20, 300];
const bpm = () => tempoNow() ?? 120;
const tempo = (bpm?: number) => window.dispatchEvent(new CustomEvent('openjammer:tempo', { detail: bpm }));

/** Put the playhead at the beginning of `bar`: the first is 1. */
const goToBar = (bar: number) => song().seek(barToTick(timebase(song().arrangement ?? { tempoBpm: bpm() }), bar));
const barNow = () => tickToBarBeat(timebase(song().arrangement ?? { tempoBpm: bpm() }), song().currentTick()).bar;
/** The clips of the song itself, without the finished one it is compared with. */
const clipsOfSong = () => (song().arrangement?.tracks ?? []).filter((track) => !track.aside).flatMap((track) => track.clips);
const endOfSong = () => Math.max(0, ...clipsOfSong().map((clip) => clip.startTick + clip.lengthTick));
/** All of the song once more behind it, from the next bar line on, with its tempos, its meters and what it moves: the clips of the copy are chosen, so that the next word is about them. */
const repeatSong = () => {
    const { arrangement, apply } = song();
    const clips = clipsOfSong();
    const there = new Set(clips.map(({ id }) => id));
    if (!arrangement || !there.size) return;
    const tb = timebase(arrangement);
    const from = barStart(tb, Math.min(...clips.map(({ startTick }) => startTick)));
    const to = barEnd(tb, endOfSong());
    apply(moveTime(arrangement, from, to, to, true).verbs);
    useEditingContextStore.getState().setSelection('arrangement', { clipIds: clipsOfSong().flatMap(({ id }) => (id === undefined || there.has(id) ? [] : id)) });
};
/** The clip whose notes are meant: the chosen one, else the one under the playhead, else the first, of the chosen track if there is one. */
const clipToOpen = () => {
    const { arrangement, currentTick } = song();
    const [chosen] = chosenClips();
    const [track] = chosenTracks();
    const clips = (arrangement?.tracks ?? []).filter((one) => !track || one === track)
        .flatMap((one) => one.clips.filter((clip) => arrangement!.sources?.[clip.sourceId]?.kind === 'midi').map((clip) => ({ trackId: one.id ?? one.ref, clip })));
    const now = currentTick();
    return clips.find(({ clip }) => clip.id === chosen?.id) ?? clips.find(({ clip }) => clip.startTick <= now && now < clip.startTick + clip.lengthTick) ?? clips[0];
};
const openNotes = () => {
    const open = clipToOpen();
    if (!open) return;
    useUiViewStore.getState().setDockOpen(true);
    useTrackLaneViewStore.getState().enterClip(open.trackId, open.clip.id!);
};
const timelineOpen = () => useUiViewStore.getState().dockOpen;
const deselect = () => {
    useGraphStore.getState().clearSelection();
    useEditingContextStore.getState().clearSelection('arrangement');
};

/** The song fades out, and the lines that make it are shown: there it is made longer or shorter. */
const fadeOut = () => {
    const verbs = fadedOut(song().arrangement!, song().mintId);
    song().apply(verbs);
    const lanes = new Set(verbs.flatMap((verb) => (verb.kind === 'addAutomationLane' ? [verb.lane.id] : 'laneId' in verb ? [verb.laneId] : [])));
    for (const track of song().arrangement!.tracks) {
        const lane = track.automation?.find(({ id }) => lanes.has(id));
        if (lane?.id) useTrackLaneViewStore.getState().showAutomationLane(track.id ?? track.ref, lane.id);
    }
};
const hasSections = () => song().arrangement?.locations?.some(({ kind }) => kind === 'section') ?? false;
const trackOut = () => song().arrangement?.tracks.some(({ mute, solo }) => mute || solo) ?? false;
/** Every track is heard again, every speaker and every card. */
const allIn = () => {
    if (speakerIs(true)) muteSpeakers(false);
    if (someSilent()) hearOnly();
    if (trackOut()) song().apply(song().arrangement!.tracks.flatMap(({ id, ref, mute, solo }): Verb[] => [
        ...(mute ? [{ kind: 'setTrackMute' as const, trackId: id ?? ref, mute: false }] : []),
        ...(solo ? [{ kind: 'setTrackSolo' as const, trackId: id ?? ref, solo: false }] : []),
    ]));
};
const command = (id: string, title: string, run: () => void, more: Pick<Action, 'aka' | 'enabled' | 'keywords'> = {}): Action =>
    ({ id, title, group: 'Song', targets: ['global'], surfaces: ['palette'], run, ...more });

export function songCommands(): Action[] {
    return [
        command('edit.undo', 'Undo', () => useGraphStore.getState().undo(), { aka: ['cancel', 'cancel that', 'oops', 'take that back', 'never mind'], keywords: ['back'] }),
        command('edit.redo', 'Redo', () => useGraphStore.getState().redo()),
        command('transport.play', 'Play', toggleTransport, { aka: ['start'], enabled: () => !song().isPlaying }),
        command('transport.stop', 'Stop', toggleTransport, { aka: ['pause'], enabled: () => song().isPlaying }),
        command('transport.from-start', 'Play from the start', () => {
            song().returnToStart();
            if (!song().isPlaying) toggleTransport();
        }, { aka: ['from the top', 'play from the top', 'from the beginning', 'start over', 'start again'], enabled: () => song().arrangement !== null || showsInk() }),
        command('transport.to-start', 'Go to the start', () => song().returnToStart(), { aka: ['rewind', 'go to start', 'back to the start', 'back to the top'], enabled: () => song().arrangement !== null }),
        command('transport.to-end', 'Go to the end', () => song().seek(endOfSong()), { aka: ['go to end', 'end of the song', 'to the end', 'last bar'], enabled: () => endOfSong() > 0 }),
        command('transport.next-bar', 'Next bar', () => goToBar(barNow() + 1), { aka: ['forward', 'skip ahead', 'go forward'] }),
        command('transport.previous-bar', 'Previous bar', () => goToBar(barNow() - 1), { aka: ['back a bar', 'go back a bar'] }),
        command('transport.record', 'Record', () => recordNow(), { aka: ['start recording'], enabled: () => !song().isRecording }),
        command('transport.record-mix', 'Record the mix', () => void recordMix(), {
            aka: ['record my set', 'record the set', 'record set', 'record my mix', 'record mix', 'record everything', 'record all', 'record the jam', 'record my jam', 'record the whole song', 'record what i hear', 'record the speaker'],
            enabled: canRecordMix,
        }),
        command('transport.record-stop', 'Stop recording', () => {
            endTakes(song().isRecording);
            if (song().isRecording) recordNow();
        }, { aka: ['record', 'end the take'], enabled: () => song().isRecording || cardsTaking().length > 0 }),
        command('take.hear', 'Play the recording', () => withTake(hearTake), {
            aka: ['hear the recording', 'listen to the recording', 'play recording', 'play my recording', 'play the take', 'play take', 'play my set', 'listen to my set', 'listen back', 'play it back', 'playback'],
            enabled: () => newestTake() !== null,
        }),
        command('take.save', 'Save the recording', () => withTake(saveTake), {
            aka: ['save recording', 'save my recording', 'export the recording', 'export recording', 'download the recording', 'download recording', 'save the take', 'save take', 'export take', 'download take', 'save my set', 'export my set', 'download my set'],
            enabled: () => newestTake() !== null,
        }),
        command('transport.silence', 'Stop all sound', silence, { aka: ['panic', 'silence', 'quiet', 'shut up', 'kill', 'all notes off', 'stop everything'] }),
        command('transport.metronome', 'Metronome', () => {
            if (!song().arrangement) beginSong();
            song().setClick(true);
        }, { aka: ['click track', 'metronome on', 'click on'], enabled: () => !song().clickEnabled }),
        command('transport.metronome-off', 'Metronome off', () => song().setClick(false), { aka: ['metronome', 'click off', 'click track', 'no click'], enabled: () => song().clickEnabled }),
        command('transport.count-in', 'Count in', () => {
            if (!song().arrangement) beginSong();
            song().setCountIn(1);
        }, { aka: ['count me in', 'count in one bar', 'one bar count in', 'pre roll'], enabled: () => song().countInBars !== 1 }),
        command('transport.count-in-two', 'Count in two bars', () => {
            if (!song().arrangement) beginSong();
            song().setCountIn(2);
        }, { aka: ['two bar count in', 'two bars count in'], enabled: () => song().countInBars !== 2 }),
        command('transport.count-in-off', 'No count-in', () => song().setCountIn(0), { aka: ['count in off', 'do not count in', 'stop counting in'], enabled: () => song().countInBars > 0 }),
        command('transport.loop', 'Loop', () => {
            const now = performance.now();
            loopFromSelection(now, now);
            // The key turns a loop off that is on already; the word never does.
            if (!song().loopEnabled) song().setLoopEnabled(true);
        }, { aka: ['loop what i played', 'loop what i just played', 'make a loop'], enabled: loops }),
        command('transport.loop-off', 'Loop off', () => song().setLoopEnabled(false), { aka: ['stop looping', 'stop the loop', 'stop loop', 'no loop', 'end the loop', 'unloop', 'go on', 'move on', 'carry on'], enabled: () => song().loopEnabled }),
        command('section.next', 'Next section', () => goBySections(1), { aka: ['next part', 'on to the next part'], enabled: hasSections }),
        command('section.previous', 'Previous section', () => goBySections(-1), { aka: ['previous part', 'last section', 'back a section'], enabled: hasSections }),
        command('track.all-in', 'Unmute all', allIn, {
            aka: ['unmute everything', 'everything in', 'all in', 'everybody in', 'solo off', 'unsolo', 'no solo', 'unsolo all'],
            enabled: () => trackOut() || speakerIs(true) || someSilent(),
        }),
        command('speaker.volume', 'Master volume', openSpeaker, { aka: ['main volume', 'overall volume', 'output volume', 'volume'], enabled: () => speakerIs(true) || speakerIs(false) }),
        command('speaker.mute-all', 'Mute everything', () => muteSpeakers(true), { aka: ['mute all', 'mute the song', 'mute master', 'mute speakers', 'mute output'], enabled: () => speakerIs(false) }),
        command('song.stay', 'Stay here', () => { if (!staying()) stayHere(); }, {
            aka: ['stay', 'hold this part', 'loop this part', 'repeat this part', 'stay in this part', 'one more time', 'once more', 'again'],
            enabled: hasSections,
        }),
        command('transport.tempo', 'Tempo', () => tempo(), { aka: ['bpm', 'speed'] }),
        command('song.slow-end', 'Slow down at the end', () => {
            song().apply(slowedAtEnd(song().arrangement!));
        }, { aka: ['ritardando', 'rit', 'slow the end down', 'slow down to the end', 'slower at the end', 'slow ending'], enabled: () => song().arrangement?.tracks.some(({ clips }) => clips.length) ?? false }),
        command('song.fade-out', 'Fade the song out', fadeOut, {
            aka: ['fade out at the end', 'fade the end', 'fade ending', 'end with a fade'], enabled: () => clipsOfSong().length > 0,
        }),
        command('song.steady', 'One tempo all through', () => song().apply(steady(song().arrangement!)), { aka: ['steady tempo', 'same tempo', 'no tempo changes', 'one tempo', 'keep the tempo'], enabled: () => song().arrangement?.tempos !== undefined }),
        command('transport.tap', 'Tap tempo', () => tapTempo(), { aka: ['tap the tempo'] }),
        command('heard.pad', 'Keep on a pad', () => void coreParts()?.keepLast(0), { aka: ['sample that', 'keep that', 'resample', 'skip back'], keywords: ['sampler', 'phrase', 'heard'] }),
        ...[1, 2, 4, 8].map((bars) => command(`heard.bars${bars}`, bars === 1 ? 'Keep the last bar' : `Keep the last ${bars} bars`, () => void coreParts()?.keepLast(bars), { aka: [`loop ${bars === 1 ? 'that bar' : `the last ${bars} bars`}`], keywords: ['loop', 'heard', 'resample', 'skip back'] })),
        ...([['half', 'Half time', 0.5], ['double', 'Double time', 2]] as const).map(([id, title, by]) =>
            command(`transport.${id}-time`, title, () => tempo(bpm() * by), { aka: [`${id} speed`, `${id} tempo`], enabled: () => bpm() * by >= SLOWEST && bpm() * by <= FASTEST })),
        // A track is what something plays: which is asked for next.
        command('song.track', 'New track', () => openAsk({ track: true }), { aka: ['track', 'add track', 'add a track', 'another track', 'new instrument', 'add instrument', 'add an instrument'] }),
        command('song.marker', 'Add marker', () => {
            const { arrangement, currentTick, mintId, apply } = song();
            apply(addMarker(arrangement ?? beginSong(), currentTick(), mintId).verbs);
        }, { aka: ['marker', 'mark this', 'cue point', 'mark here'], keywords: ['cue', 'section', 'verse', 'chorus part'] }),
        ...[[4, 4], [3, 4], [6, 8], [5, 4], [7, 8]].map(([beats, unit]) => meter(beats!, unit!)),
        command('midi.learn', 'MIDI learn', () => void midiLearn(), {
            aka: ['midi map', 'midi mapping', 'map midi', 'learn midi', 'map a knob', 'assign a knob', 'assign a pad', 'map a pad', 'map controller', 'control mapping'],
            keywords: ['controller', 'bind'], enabled: () => !useDevices.getState().learning,
        }),
        command('midi.learn-off', 'MIDI learn off', endMidiLearn, { aka: ['midi learn', 'midi map', 'stop learning', 'done'], enabled: () => useDevices.getState().learning }),
        command('collab.share', 'Share', () => window.dispatchEvent(new CustomEvent('openjammer:share')), { aka: ['invite', 'play together', 'jam together'], keywords: ['link', 'collaborate', 'friend', 'band', 'online'] }),
        command('files.open', 'Open file…', openFiles, { aka: ['import', 'load', 'import midi', 'import audio', 'import a song'], keywords: ['sample', 'sound', 'midi', 'picture', 'workflow', 'patch'] }),
        command('card.cue', 'Cue in the headphones', () => cueCard(chosenCard()), {
            aka: ['cue', 'cue this', 'pre listen', 'pre-listen', 'prelisten', 'pfl', 'cue in headphones', 'headphone cue', 'listen in headphones', 'hear in headphones', 'to headphones', 'send to headphones'],
            enabled: () => canCue(chosenCard()),
        }),
        command('card.rename', 'Rename', () => nameCard([...useGraphStore.getState().selectedNodeIds][0]!), { aka: ['name'], enabled: oneCard }),
        command('track.rename', 'Rename', () => nameTrack(chosenTracks().map((track) => track.id ?? track.ref)[0]!), { aka: ['name', 'rename track', 'name track'], enabled: () => !oneCard() && chosenTracks().length === 1 }),
        ...([
            ['group', 'Group tracks', ['group', 'make a group', 'bus']],
            ['ungroup', 'Ungroup tracks', ['ungroup']],
            ['duplicate', 'Duplicate track', ['duplicate', 'copy', 'copy track', 'double track', 'layer', 'twice']],
            ['automation', 'Automation', ['automate', 'level line', 'volume line', 'draw the volume']],
        ] as const).map(([id, title, aka]) => {
            const tool = () => oneCard() ? undefined : laneTools().find((one) => one.id === id);
            return command(`track.${id}`, title, () => tool()?.run(), { aka: [...aka], enabled: () => tool() !== undefined });
        }),
        command('song.notes', 'Piano roll', onAll(openNotes), { aka: ['edit notes', 'edit the notes', 'open clip', 'open the clip', 'note editor', 'midi editor'], enabled: () => clipToOpen() !== undefined || justPlayed() }),
        command('view.timeline', 'Show timeline', () => useUiViewStore.getState().setDockOpen(true), { aka: ['timeline', 'open timeline', 'arrangement', 'tracks', 'mixer', 'mixing board'], enabled: () => isAddonOn('timeline') && !timelineOpen() }),
        command('view.timeline-away', 'Hide timeline', () => useUiViewStore.getState().setDockOpen(false), { aka: ['timeline', 'close timeline'], enabled: () => isAddonOn('timeline') && timelineOpen() }),
        command('view.deselect', 'Deselect', deselect, { aka: ['select none', 'deselect all', 'choose nothing'], enabled: () => useGraphStore.getState().selectedNodeIds.size > 0 || chosenTracks().length > 0 || chosenInSong() !== undefined }),
        command('view.show-all', 'Show everything', showAll, { aka: ['zoom to fit', 'zoom out', 'fit', 'reset view', 'show all'], keywords: ['lost', 'where'] }),
        command('view.zoom-in', 'Zoom in', () => zoomBy(1.5), { aka: ['closer', 'bigger', 'nearer'] }),
        command('assistant.anew', 'New conversation', () => void useAskStore.getState().anew(), { aka: ['new chat', 'forget this conversation', 'start over with the assistant', 'clear the conversation'], keywords: ['assistant', 'ai', 'context', 'chat', 'reset'] }),
        command('view.full-screen', 'Full screen', () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {}), { aka: ['fullscreen'], enabled: () => document.fullscreenEnabled }),
        // For a dark stage, or a bright day.
        ...([
            ['duplicate', 'Duplicate', duplicateSelection, duplicateNotes, ['copy', 'repeat', 'twice']],
            ['remove', 'Remove', deleteSelection, deleteSelection, ['delete', 'erase']],
            ['split', 'Split', () => splitSelectionAt(editPoint()), () => splitChosenNotes(editPoint()), ['cut', 'chop', 'slice']],
            ['quantize', 'Quantize', quantizeClips, quantizeChosenNotes, ['tighten', 'on the grid', 'timing']],
        ] as const).flatMap(([id, does, clips, notes, aka]) => [
            command(`clip.${id}`, `${does} clip`, clips, { aka: aka.flatMap((word) => [word, `${word} clip`]), enabled: clipsChosen }),
            command(`note.${id}`, `${does} notes`, notes, { aka: aka.flatMap((word) => [word, `${word} notes`]), enabled: notesChosen }),
        ]),
        command('song.repeat', 'Repeat the song', onAll(repeatSong), { aka: ['repeat', 'duplicate', 'twice', 'repeat it', 'again', 'repeat everything', 'duplicate song', 'double the song'], enabled: () => !chosenInSong() && (endOfSong() > 0 || justPlayed()) }),
        command('song.fetch', 'Get back what I just sang', () => { const { playheadTick, playOriginTick, transportPending } = song(); useInk.getState().fetch(transportPending === 'seek' ? playOriginTick : playheadTick); }, { aka: ['keep what I just sang', 'use what I just sang', 'that was good', 'bring back my voice', 'the last recording'], keywords: ['voice', 'microphone', 'sing', 'vocals', 'take'], enabled: () => useInk.getState().aside.length > 0 && !song().isPlaying }),
        command('song.drop', 'Drop what you played', () => void dropPlayed(), { aka: ['drop that', 'scrap that', 'not that one', 'delete the last take', 'forget that take'], enabled: canDrop }),
        command('song.quantize', 'Quantize', onAll(quantizeClips), { aka: ['tighten', 'on the grid', 'timing'], enabled: () => !notesChosen() && !clipsChosen() && hasNotes() }),
        command('song.swing', 'Swing notes', onAll(swingTunes), { aka: ['swing', 'shuffle', 'groove'], enabled: hasNotes }),
        command('song.humanize', 'Humanize', onAll(loosenTunes), { aka: ['loosen', 'less robotic', 'less like a machine', 'more human'], enabled: hasNotes }),
        ...([
            ['Semitone up', 1, ['up a semitone', 'half step up', 'key up', 'transpose up']],
            ['Semitone down', -1, ['down a semitone', 'half step down', 'key down', 'transpose down']],
            ['Octave up', 12, ['up an octave', 'octave higher']],
            ['Octave down', -12, ['down an octave', 'octave lower']],
        ] as const).map(([title, by, aka]) =>
            command(`song.transpose.${by}`, title, onAll(() => (notesChosen() ? transposeChosenNotes : transposeTunes)(by)), {
                aka: [...aka], keywords: ['transpose', 'key change', 'change key', 'pitch'], enabled: hasTunes,
            })),
        ...(['in', 'out'] as const).map((edge) =>
            command(`clip.fade-${edge}`, `Fade ${edge}`, () => fadeSelection(edge), { enabled: () => clipsChosen() && chosenSounds().length > 0 })),
        command('clip.normalize', 'Normalize', () => void toFullLevel(), {
            aka: ['normalise', 'full level', 'as loud as it goes', 'too quiet', 'make it louder', 'normalize clip', 'gain staging'], enabled: () => clipsChosen() && chosenSounds().length > 0,
        }),
        command('clip.reverse', 'Reverse', () => {
            reverseTunes();
            if (!notesChosen()) void backwards();
        }, { aka: ['backwards', 'play it backwards', 'reversed', 'flip', 'reverse clip', 'reverse notes'], enabled: () => notesChosen() || clipsChosen() }),
        command('clip.mute', 'Mute clip', muteSelection, { aka: ['silence'], enabled: clipsChosen }),
        // By what other programs call it too.
        ...SHARED.map((one) => {
            const what = one.name.toLowerCase();
            return command(`track.share.${what}`, `${one.name} for all`, () => share(one), { aka: [`shared ${what}`, `${what} send`, `${what} bus`], keywords: ['send', 'aux', 'return', 'bus'], enabled: () => Boolean(song().arrangement?.tracks.length) });
        }),
    ];
}

/** What one asking for louder or quieter hears at once, in decibels. */
const LOUDER_DB = 3;

/** What is done to a track by its name: "mute drums", "turn up the bass". A lane that is no track yet becomes one with it. */
export function trackCommands(tracks: Arrangement['tracks'], playing = false): Action[] {
    return tracks.flatMap((track) => {
        const trackId = track.id ?? track.ref;
        const isThere = () => song().arrangement?.tracks.find((item) => (item.id ?? item.ref) === trackId || item.ref === track.ref);
        const on = (does: (trackId: string) => void) => () => {
            if (!isThere()) void keepShown();
            const there = isThere();
            if (there) does(there.id ?? there.ref);
        };
        // On the bar line while the song plays, and else at once, as what it is then.
        const back = [`${track.name} back in`, `bring back ${track.name}`, `bring ${track.name} back`];
        return [
            command(`track.mute.${trackId}`, `${track.mute ? 'Unmute' : 'Mute'} ${track.name}`, on((trackId) => song().apply({ kind: 'setTrackMute', trackId, mute: !track.mute })), { aka: track.mute ? ['mute', `${track.name} on`, `turn on ${track.name}`, ...(playing ? [] : back)] : ['silence', `${track.name} off`, `turn off ${track.name}`, `no ${track.name}`] }),
            command(`track.bring.${trackId}`, `${track.mute ? 'Bring in' : 'Drop'} ${track.name}`, on((trackId) => { bringIn([trackId], Boolean(track.mute)); }), { aka: track.mute ? [`${track.name} in`, `bring ${track.name} in`, ...(playing ? back : [])] : [`${track.name} out`, `take ${track.name} out`, `take out ${track.name}`, `${track.name} away`] }),
            ...(track.shared ? [] : [
                // With another alone already, solo would add this one to it: then this comes first.
                command(`track.only.${trackId}`, `Only ${track.name}`, on((trackId) => song().apply(song().arrangement!.tracks.flatMap(({ id, ref, solo }): Verb[] => {
                    const one = id ?? ref;
                    return Boolean(solo) === (one === trackId) ? [] : [{ kind: 'setTrackSolo', trackId: one, solo: one === trackId }];
                }))), { aka: [`just ${track.name}`, `${track.name} only`, `${track.name} alone`], enabled: () => song().arrangement?.tracks.some((other) => other.solo && (other.id ?? other.ref) !== trackId) ?? false }),
                command(`track.solo.${trackId}`, `${track.solo ? 'Unsolo' : 'Solo'} ${track.name}`, on((trackId) => song().apply({ kind: 'setTrackSolo', trackId, solo: !track.solo })), { aka: track.solo ? ['solo'] : ['only', 'alone', `only ${track.name}`, `just ${track.name}`, `${track.name} only`, `${track.name} alone`] }),
            ]),
            ...([['up', LOUDER_DB, 'louder'], ['down', -LOUDER_DB, 'quieter']] as const).map(([way, by, word]) =>
                command(`track.${word}.${trackId}`, `Turn ${way} ${track.name}`, on((trackId) => turnUp(trackId, by)), { aka: [word, `${word} ${track.name}`, `${track.name} ${word}`, `${track.name} ${way}`, `turn ${track.name} ${way}`, `bring ${way} ${track.name}`, `${by > 0 ? 'more' : 'less'} ${track.name}`] })),
            command(`track.remove.${trackId}`, `Remove track ${track.name}`, on((trackId) => song().apply(removeTracks(song().arrangement!, [trackId]))), { aka: ['delete track', `delete track ${track.name}`, `delete ${track.name} track`] }),
        ];
    });
}

/** The parts of the song by their names: "go to the chorus" waits for the next line of the song, "chorus now" for the next bar. */
export function sectionCommands(locations: Arrangement['locations']): Action[] {
    const names = (locations ?? []).filter(({ kind }) => kind === 'section').flatMap(({ name }) => [name, plainName(name)]);
    const go = (name: string, now = false) => { const id = sectionNamed(name); if (id) goTo(id, now); };
    const ways = (name: string) => ['', 'jump to ', 'back to ', 'skip to '].map((how) => how + name);
    const work = (name: string, does: (arrangement: Arrangement, part: SectionSpan) => Verb[]) => () => {
        const { arrangement, apply } = song();
        const part = sectionMeant(name);
        if (arrangement && part) apply(does(arrangement, part));
    };
    return [...new Set(names)].flatMap((name) => [
        command(`section.go.${name}`, `Go to ${name}`, () => go(name), { aka: ways(name) }),
        command(`section.now.${name}`, `Go to ${name} now`, () => go(name, true), { aka: ways(`${name} now`), enabled: () => song().isPlaying }),
        command(`section.loop.${name}`, `Loop ${name}`, () => { const id = sectionMeant(name)?.location.id; if (id) stayIn(id); }, { aka: [`stay in ${name}`, `repeat ${name}`] }),
        command(`section.double.${name}`, `Double ${name}`, work(name, (arrangement, part) => carryPart(arrangement, part, part.toTick, true)), { aka: [`copy ${name}`, `duplicate ${name}`, `${name} twice`] }),
        command(`section.remove.${name}`, `Remove section ${name}`, work(name, (arrangement, { fromTick, toTick }) => deleteTime(arrangement, fromTick, toTick).verbs), { aka: [`remove ${name}`, `delete ${name}`, `delete section ${name}`, `cut ${name}`] }),
        command(`section.play.${name}`, `Play ${name}`, () => { go(name); if (!song().isPlaying) playSong(); }, { aka: [`play from ${name}`] }),
    ]);
}

/** The same for the lanes of what was just played, that are no track yet, while the timeline shows them. What goes into a loop becomes none: there the card is meant. */
export const laneCommands = (): Action[] => trackCommands(playedForSong(useInk.getState()).flatMap((instrument) => {
    const lane = laneOf(instrument);
    return typeof lane === 'object' ? [{ ref: lane.instrument, name: lane.name, clips: [] }] : [];
})).map((action) => ({ ...action, enabled: showsInk }));

function meter(beats: number, unit: number): Action {
    return command(`transport.meter.${beats}-${unit}`, `${beats}/${unit} time`, () => {
        if (!song().arrangement) beginSong();
        const { arrangement, currentTick, apply } = song();
        // Where the song changes its meter, it is the one at the playhead that is said.
        apply(arrangement!.meters ? meterFrom(arrangement!, currentTick(), [beats, unit]) : oneMeter([beats, unit]));
    }, { aka: ['time signature', 'meter', 'metre', 'measure', ...(beats === 3 ? ['waltz'] : [])] });
}

/** "90 bpm", "tempo 90", "5/8", "bar 9": the tempo or the meter those words set, or the place they go to, if they do. */
export function timeSaid(words: string): Action | undefined {
    const said = words.trim().toLowerCase();
    const [, beats, unit] = /^(?:(?:time signature|meter|metre) )?(\d{1,2})\/(2|4|8|16)(?: time)?$/.exec(said) ?? [];
    if (Number(beats) > 0 && Number(beats) <= 32) return { ...meter(Number(beats), Number(unit)), aka: [said] };
    const changed = meterSaid(said);
    if (changed) return changed;
    const bar = Number(/^(?:(?:go to |jump to |from )?(?:bar|measure)) (\d{1,4})$/.exec(said)?.[1]);
    if (bar > 0) return command('transport.bar-said', `Go to bar ${bar}`, () => goToBar(bar), { aka: [said] });
    // "90 bpm from here", "tempo 90 from bar 9": the song changes it there.
    const [, told, place, at] = /^(.+?) (?:from |at )?(here|(?:from |at )bar (\d{1,4})|now on)$/.exec(said) ?? [];
    const there = place && song().arrangement ? bpmSaid(told!) : undefined;
    if (there) {
        const bar = Number(at ?? barNow());
        return command('song.tempo-from', `Tempo ${there} from bar ${bar}`, () => {
            const { arrangement, apply } = song();
            if (arrangement) apply(tempoFrom(arrangement, barToTick(timebase(arrangement), bar), there));
        }, { aka: [said] });
    }
    const bpm = bpmSaid(said) ?? quickerSaid(said);
    return bpm ? command('transport.tempo-said', `Tempo ${bpm}`, () => tempo(bpm), { aka: [said] }) : undefined;
}

const MODES = Object.entries({ ...MODE_NAMES, maj: 'maj', min: 'min' }).map(([mode, name]) => [name, mode === 'maj' ? 'major' : mode === 'min' ? 'minor' : mode] as [string, Mode]);
const KEY = new RegExp(`^(?:(change (?:the )?key to|transpose (?:it |the song |everything )?to|move (?:it |the song )?to) |(?:(?:set (?:the )?)?key(?: to| of)?|(?:the )?song is in|in) )?(?:the key of )?([a-g])( ?(?:#|♯|sharp)| ?(?:b|♭|flat))?(?: (${MODES.map(([name]) => name).join('|')}))?$`);
const inIt = ({ root, mode }: Key) => INTERVALS[mode].map((step) => (step + root) % 12).sort((a, b) => a - b).join();

/** The key of the song, else of what was just played. */
const keyNow = () => (song().arrangement && songKey(song().arrangement!)) ?? findKey(tunesJustPlayed() ? shownNotes().flatMap(({ notes }) => notes) : []);

/** "a minor", "key of e flat major": what the song is in. "Change key to d minor" moves its tunes there. */
export function keySaid(words: string): Action | undefined {
    const [, moves, letter, bent = '', scale] = KEY.exec(words.trim().toLowerCase()) ?? [];
    if (!letter || !(moves || scale)) return undefined;
    const now = keyNow();
    const mode = MODES.find(([name]) => name === scale)?.[1] ?? now?.mode;
    if (!mode) return undefined;
    const root = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[letter]! + (/[#♯]|sharp/.test(bent) ? 1 : bent ? -1 : 0);
    const key: Key = { root: (root + 12) % 12, mode };
    const setKey: Verb = { kind: 'setKey', key: keyName(key) };
    if (!moves || !now || inIt(now) === inIt(key)) return command('song.key', `Key ${keyName(key)}`, () => {
        if (!song().arrangement) beginSong();
        song().apply(setKey);
    }, { aka: [words] });
    // Another scale is another tune: moving the notes does not make it.
    if (now.mode !== mode || !hasTunes()) return undefined;
    return command('song.key-move', `Move the song to ${keyName(key)}`, onAll(() => {
        // The shorter way there.
        transposeTunes(((key.root - (keyNow() ?? now).root + 18) % 12) - 6);
    }), { aka: [words] });
}

/** How far further to a side one goes at once, by how it is said. */
const ASIDE: Readonly<Record<string, number>> = { hard: 2, 'all the way': 2, 'fully': 2, 'a little': 0.15, 'a bit': 0.15, slightly: 0.15 };

/** "pan drums left", "bass a bit to the right", "guitar in the middle", and "pan left" for the tracks that are chosen. */
export function panSaid(words: string): Action | undefined {
    const [, pan, name, far, side] = new RegExp(`^(pan |move |put )?(?:(.+?) )??(?:(${Object.keys(ASIDE).join('|')}) )?(?:(?:to|in|on) )?(?:the )?(left|right|middle|cent(?:er|re))$`).exec(words.trim().toLowerCase()) ?? [];
    if (!side || !(pan || name)) return undefined;
    const tracks = name ? (song().arrangement?.tracks ?? []).filter((track) => track.name?.toLowerCase() === name).slice(0, 1) : chosenTracks();
    const ids = tracks.map((track) => track.id ?? track.ref);
    if (!ids.length) return undefined;
    const way = { left: -1, right: 1 }[side] ?? 0;
    // What is on the other side comes over to this one at once.
    const to = Math.round(way * Math.min(1, Math.max(0, panOf(ids[0]!) * way) + (ASIDE[far ?? ''] ?? 0.3)) * 100) / 100;
    const what = tracks.length > 1 ? `${tracks.length} tracks` : tracks[0]!.name;
    return command('track.pan-said', `Pan ${what} ${to ? sayPan(to) : 'to the middle'}`, () => setPan(ids, to), { aka: [words] });
}

/** What a meter is called: "7/8", "in 3", "a bar of 5", which are as many beats of the kind the song has there. */
const METER = '(?:in |a |an |one |single )*(?:(bar|measure) (?:of|in) )?(?:in )?(\\d{1,2})(?:/(2|4|8|16))?(?: time)?';

/** "7/8 from here", "in 3 from bar 9", "one bar of 2/4", "4/4 all through": the song changes its meter there. */
function meterSaid(said: string): Action | undefined {
    const { arrangement } = song();
    const [, one, beats, unit, place, at] = new RegExp(`^${METER}(?: (here|now|from here(?: on)?|from now on|(?:from |at |in )?bar (\\d{1,4})(?: on)?|all through|throughout|everywhere))?$`).exec(said) ?? [];
    const perBar = Number(beats);
    if (!arrangement || !(perBar > 0 && perBar <= 32) || !(one || place)) return undefined;
    const tb = timebase(arrangement);
    const bar = Number(at ?? barNow());
    const tick = barToTick(tb, bar);
    const meter = [perBar, Number(unit ?? meterAt(tb, tick).unit)] as const;
    const name = meter.join('/');
    const through = !one && /^(all through|throughout|everywhere)$/.test(place!);
    const [title, verbs]: [string, () => Verb | Verb[]] = through ? [`${name} all through`, () => oneMeter(meter)]
        : one ? [`Bar ${bar} in ${name}`, () => oneBar(song().arrangement!, tick, meter)]
        : [`${name} from bar ${bar}`, () => meterFrom(song().arrangement!, tick, meter)];
    return command('song.meter-said', title, () => song().apply(verbs()), { aka: [said] });
}

const SOME = '(?: (a bit|a little|a lot))?';
const QUICKER = new RegExp(`^(?:play )?(?:it )?(?:(a bit|a little|a lot|much) )?(faster|slower)(?: tempo)?$`);
const SPEED = new RegExp(`^(?:speed (?:it |the song )?(up)|slow (?:it |the song )?(down))${SOME}$`);
const TEMPO_UP = new RegExp(`^(?:turn |bring )?(?:the )?(?:tempo|bpm|speed) (up|down)(?: (?:by )?(\\d{1,2})(?: bpm)?)?${SOME}$`);
const BEATS_UP = /^(\d{1,2}) (?:bpm )?(faster|slower)$/;

/** The tempo that "faster", "slow down a bit", "tempo up 3" or "10 bpm slower" makes of the one there is. */
function quickerSaid(said: string): number | undefined {
    const [, far1, way1] = QUICKER.exec(said) ?? [];
    const [, up, down, far2] = SPEED.exec(said) ?? [];
    const [, way3, by3, far3] = TEMPO_UP.exec(said) ?? [];
    const [, by4, way4] = BEATS_UP.exec(said) ?? [];
    const way = way1 ?? up ?? down ?? way3 ?? way4;
    if (!way) return undefined;
    const far = far1 ?? far2 ?? far3 ?? '';
    const by = Number(by3 ?? by4 ?? (/bit|little/.test(far) ? 2 : far ? 15 : 5));
    return Math.max(SLOWEST, Math.min(FASTEST, Math.round(bpm()) + (/faster|up/.test(way) ? by : -by)));
}

/** The tempo that "90 bpm" or "set the tempo to 90" says. */
function bpmSaid(said: string): number | undefined {
    const [, after, before] = /^(?:(?:set )?(?:the )?(?:tempo|bpm)(?: to)? (\d{2,3})(?: bpm)?|(\d{2,3}) ?bpm)$/.exec(said) ?? [];
    const bpm = Number(after ?? before);
    return bpm >= SLOWEST && bpm <= FASTEST ? bpm : undefined;
}
