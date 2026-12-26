/**
 * Whether the song has its tempo. A new one goes at 120 because it has to go at
 * something; once somebody said another, tapped it or played it, it is the
 * song's, and nothing that is played changes it any more.
 */

import { tempoIsShared } from '../core/coreClock';
import { tempoNow, useArrangementStore } from '../store/arrangementStore';
import { isApplyingHistory } from '../store/historyStore';

/** A song goes at this until somebody says otherwise. */
export const UNSET_BPM = 120;
const unset = (bpm: number) => Math.abs(bpm - UNSET_BPM) < 0.01;

/** Somebody meant the 120. */
let meant = false;
export const meanTempo = (): void => { meant = true; };

export function tempoIsSet(): boolean {
    const { arrangement } = useArrangementStore.getState();
    return meant || tempoIsShared() || arrangement?.tempos !== undefined || arrangement?.tracks.some((track) => track.clips.length) === true || !unset(tempoNow() ?? UNSET_BPM);
}

/** Follow the tempo of the open song. Returns what ends it. */
export function followTempo(): () => void {
    meant = false;
    return useArrangementStore.subscribe(({ arrangement }, { arrangement: before }) => {
        if (arrangement === before) return;
        if (!arrangement || !before) meant = false;
        // Undone, it is as if nobody had said it.
        else if (arrangement.tempoBpm !== before.tempoBpm) meant = !isApplyingHistory();
    });
}
