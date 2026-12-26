/** The project after a step of a version, made ready to be shown in place of today's. */

import { arrangementFromSong } from '../core/coreSong';
import { firstTransport } from '../core/coreTransport';
import { unquoteText } from '../core/protocol';
import { readMap } from '../song/tempoMap';
import type { Looked } from './look';
import type { Recipe } from './recipe';

export function thenOf(recipe: Recipe, at: number, version?: number): Looked {
    const state = recipe.after(at, version);
    const sets = state.patch.nodes.get(firstTransport(state.patch) ?? '')?.sets;
    const map = sets?.get('map');
    const { tempos, meters } = (map && readMap(unquoteText(map), Number([...state.song.nodes.values()].find(({ kind }) => kind === 'song')?.sets.get('ppq')) || undefined)) || {};
    const number = (port: string, otherwise: number) => Number(sets?.get(port)) || otherwise;
    return {
        at, state,
        song: arrangementFromSong(state.song, {
            patch: state.patch,
            tempoBpm: tempos?.[0]?.bpm ?? number('bpm', 120),
            timeSignature: [number('per_bar', 4), number('unit', 4)],
            ...(tempos?.length && { tempos }), ...(meters?.length && { meters }),
        }),
    };
}
