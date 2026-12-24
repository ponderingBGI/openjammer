/** How far the metronome's rod swings to either side of the middle. */
const SWINGS = 26;

/**
 * Put the metronome's rod where it is in the beat: at one end on each, as a
 * real one is. With `null` it goes back to where it rests.
 */
export function swingRod(rod: SVGGElement | null, beats: number | null): void {
    if (rod) rod.style.rotate = beats === null ? '' : `${(SWINGS * Math.cos(Math.PI * beats)).toFixed(1)}deg`;
}
