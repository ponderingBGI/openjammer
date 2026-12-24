/**
 * How a song will come in, drawn over its wave while its button is pulled
 * (`SongDeck.tsx`): the bars are the ruler, the song rises to the one that is
 * chosen, and its lows are there from half way on.
 */

import { useEffect, useRef } from 'react';
import type { FoundSong } from '../../../core/coreSongs';
import { LENGTHS, SHOWN } from '../../../core/decks';
import { BAR, COLUMNS } from '../../../core/songGrid';
import type { Colours } from './songHooks';
import { loudest, paintWave, SHARP } from './songTiles';

interface Props {
    song: FoundSong;
    bpm: number;
    /** Where the song begins, in seconds. */
    begins: number;
    bars: number;
    width: number;
    height: number;
    colours: Colours;
}

export function BringCurve({ song, bpm, begins, bars, width, height, colours }: Props) {
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const to = canvas.current?.getContext('2d');
        if (!to) return;
        const [right, tall] = [width * SHARP, height * SHARP];
        const xOf = (bar: number) => Math.round((bar / SHOWN) * right);
        const end = xOf(bars);
        const share = (x: number) => (bars ? Math.sin((Math.min(1, x / end) * Math.PI) / 2) : 0);
        to.clearRect(0, 0, right, tall);
        const each = ((SHOWN * BAR * 60) / bpm) * COLUMNS / right;
        to.globalAlpha = bars ? 1 : 0.25;
        paintWave(to, song.bands, Math.round((begins * COLUMNS) / each), right, each, tall, loudest(song.bands), colours.wave, (band, x) => (!bars ? 1 : band === 0 && x < end / 2 ? 0 : share(x)));
        to.globalAlpha = 1;
        // The bars that can be chosen, and the one that is.
        to.fillStyle = colours.ink;
        for (const length of LENGTHS) {
            to.globalAlpha = length === bars ? 1 : 0.4;
            const wide = length === bars ? 6 : 3;
            to.fillRect(xOf(length) - (wide >> 1), 0, wide, tall);
        }
        to.globalAlpha = 1;
        if (!bars) return;
        to.beginPath();
        for (let x = 0; x <= end; x += 2) to.lineTo(x, tall - 6 - share(x) * (tall - 12));
        to.lineWidth = 6;
        to.lineJoin = 'round';
        to.strokeStyle = colours.ink;
        to.stroke();
    }, [song, bpm, begins, bars, width, height, colours]);
    return <div className="song-deck__bring" aria-hidden="true">
        <canvas ref={canvas} width={width * SHARP} height={height * SHARP} />
        {LENGTHS.map((length) => <span key={length} className={length === bars ? 'is-chosen' : ''} style={{ left: `${(length / SHOWN) * 100}%` }}>{length}</span>)}
    </div>;
}
