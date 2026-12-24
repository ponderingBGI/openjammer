/**
 * The wave of a song as pictures: one path for each of its bands, painted once
 * in pieces of a few seconds and moved from then on. What a frame costs is
 * copying two of them (`SongDeck.tsx`).
 */

/** Pixels of a picture for each pixel of the card: a column of the wave is one of them. */
export const SHARP = 2;
/** Columns of the wave in one picture. */
const WIDE = 512;
/** Pictures that are kept: half a minute of the song. */
const KEPT = 10;

/** The colours of a wave: its lows, mids and highs. */
export type Palette = readonly [low: string, mid: string, high: string];

/** How high each band stands: the lows are the body, what is above lies inside it. */
const TALL = [1, 0.8, 0.55] as const;

/** How loud the loudest of a song is, as what its wave is drawn against: a quiet file is seen as well as a loud one. */
export function loudest(bands: Uint8Array): number {
    let most = 40;
    for (const value of bands) if (value > most) most = value;
    return most;
}

/** Paint columns of a wave around the middle of a canvas, `each` columns of the song in every one drawn. `share` is how much of a band is there at a column. */
export function paintWave(to: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, bands: Uint8Array, from: number, count: number, each: number, height: number, most: number, palette: Palette, share: (band: number, at: number) => number = () => 1): void {
    const middle = height / 2;
    const columns = bands.length / 3;
    palette.forEach((colour, band) => {
        const high = (at: number) => {
            let loud = 0;
            const [first, last] = [Math.floor((from + at) * each), Math.max(Math.floor((from + at) * each) + 1, Math.floor((from + at + 1) * each))];
            for (let column = Math.max(0, first); column < Math.min(columns, last); column++) loud = Math.max(loud, bands[3 * column + band]!);
            return loud && share(band, at) ? Math.max(1, (loud / most) ** 0.85 * TALL[band]! * (middle - 2) * share(band, at)) : 0;
        };
        const highs = Array.from({ length: count }, (_, at) => high(at));
        to.beginPath();
        to.moveTo(0, middle);
        highs.forEach((y, x) => { to.lineTo(x, middle - y); to.lineTo(x + 1, middle - y); });
        for (let x = count - 1; x >= 0; x--) { to.lineTo(x + 1, middle + highs[x]!); to.lineTo(x, middle + highs[x]!); }
        to.closePath();
        to.fillStyle = colour;
        to.fill();
    });
}

/** The wave of one song in one set of colours, a picture at a time. */
export class SongTiles {
    private readonly made = new Map<number, OffscreenCanvas>();
    private readonly most: number;
    readonly bands: Uint8Array;
    private readonly height: number;
    private readonly palette: Palette;

    constructor(bands: Uint8Array, height: number, palette: Palette) {
        this.bands = bands;
        this.height = height;
        this.palette = palette;
        this.most = loudest(bands);
    }

    private tile(n: number): OffscreenCanvas {
        let tile = this.made.get(n);
        if (tile) {
            // The one used last goes last.
            this.made.delete(n);
        } else {
            tile = new OffscreenCanvas(WIDE, this.height);
            paintWave(tile.getContext('2d')!, this.bands, n * WIDE, WIDE, 1, this.height, this.most, this.palette);
            if (this.made.size >= KEPT) this.made.delete(this.made.keys().next().value!);
        }
        this.made.set(n, tile);
        return tile;
    }

    /** Copy the wave so that its column `from` lies at `x`, up to `right`. Makes at most one picture more than it shows, ahead of need. */
    draw(to: CanvasRenderingContext2D, from: number, x: number, right: number): void {
        const last = Math.ceil(this.bands.length / 3 / WIDE) - 1;
        const start = Math.floor(from / WIDE);
        let n = Math.max(0, start);
        for (; n <= last; n++) {
            const left = x + n * WIDE - from;
            if (left >= right) break;
            to.drawImage(this.tile(n), Math.round(left), 0);
        }
        if (n <= last && !this.made.has(n)) this.tile(n);
    }
}
