/** What a hand does to the song all the time, by its name: typed or said, it is done at once and nobody is asked. */

import { toggleTransport } from '../../core/toggleTransport';
import { beginSong } from '../../song/beginSong';
import { useArrangementStore } from '../../store/arrangementStore';
import type { Action } from '../../store/commandRegistry';
import { useGraphStore } from '../../store/graphStore';
import { openFiles } from '../Canvas/filesToCanvas';

const song = () => useArrangementStore.getState();
const loops = () => song().arrangement?.locations?.some(({ kind, endTick }) => kind === 'loop' && endTick !== undefined) ?? false;
const tempo = (bpm?: number) => window.dispatchEvent(new CustomEvent('openjammer:tempo', { detail: bpm }));

const command = (id: string, title: string, run: () => void, more: Pick<Action, 'aka' | 'enabled' | 'keywords'> = {}): Action =>
    ({ id, title, group: 'Song', targets: ['global'], surfaces: ['palette'], run, ...more });

export function songCommands(): Action[] {
    return [
        command('edit.undo', 'Undo', () => useGraphStore.getState().undo(), { keywords: ['back'] }),
        command('edit.redo', 'Redo', () => useGraphStore.getState().redo()),
        command('transport.play', 'Play', toggleTransport, { aka: ['start'], enabled: () => !song().isPlaying }),
        command('transport.stop', 'Stop', toggleTransport, { aka: ['pause'], enabled: () => song().isPlaying }),
        command('transport.metronome', 'Metronome', () => {
            if (!song().arrangement) beginSong();
            song().setClick(!song().clickEnabled);
        }, { aka: ['click track'] }),
        command('transport.loop', 'Loop', () => song().setLoopEnabled(!song().loopEnabled), { enabled: loops }),
        command('transport.tempo', 'Tempo', () => tempo(), { aka: ['bpm'], keywords: ['speed', 'slower', 'faster'] }),
        command('collab.share', 'Share', () => window.dispatchEvent(new CustomEvent('openjammer:share')), { aka: ['invite', 'play together', 'jam together'], keywords: ['link', 'collaborate', 'friend', 'band', 'online'] }),
        command('files.open', 'Open file…', openFiles, { aka: ['import', 'load'], keywords: ['sample', 'sound', 'midi', 'picture', 'workflow', 'patch'] }),
    ];
}

/** "90 bpm", "tempo 90": the tempo those words set, if they do. */
export function tempoSaid(words: string): Action | undefined {
    const said = words.trim().toLowerCase();
    const [, after, before] = /^(?:(?:set )?(?:the )?(?:tempo|bpm)(?: to)? (\d{2,3})(?: bpm)?|(\d{2,3}) ?bpm)$/.exec(said) ?? [];
    const bpm = Number(after ?? before);
    return bpm >= 20 && bpm <= 300 ? command('transport.tempo-said', `Tempo ${bpm}`, () => tempo(bpm), { aka: [said] }) : undefined;
}
