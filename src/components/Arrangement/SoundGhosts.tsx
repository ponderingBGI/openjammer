/**
 * Where the sounds held over the timeline will be. How long they are nobody
 * knows before they are read, so each runs out of sight to the right; let go,
 * it says its name and breathes until the sound is there.
 */

import type { SoundGhost } from './useSoundDrop';

/** A sound as a hand would draw one: a hit that dies away, again and again. */
const WAVE = (() => {
    const steps = 96;
    const reach = (at: number) => {
        const hit = (at % 24) / 24;
        return 3 + 41 * Math.exp(-3.4 * hit) * (0.55 + 0.45 * Math.abs(Math.sin(at * 1.9)));
    };
    const along = (sign: 1 | -1) => Array.from({ length: steps + 1 }, (_, at) => `${at},${(50 + sign * reach(sign > 0 ? at : steps - at)).toFixed(1)}`);
    const back = along(-1).map((point, at) => `${steps - at},${point.split(',')[1]}`);
    return `M${along(1).join('L')}L${back.join('L')}Z`;
})();

export function SoundGhosts({ ghosts, pxPerTick, barWidth }: { ghosts: readonly SoundGhost[]; pxPerTick: number; barWidth: number }) {
    const width = Math.min(420, Math.max(160, barWidth * 2));
    return ghosts.map(({ key, tick, top, height, name }) => (
        <div key={key} className={`arrangement-sound-ghost${name === undefined ? '' : ' is-coming'}`} aria-hidden="true" style={{ transform: `translate(${tick * pxPerTick}px, ${top + 4}px)`, width, height: height - 8 }}>
            <svg viewBox="0 0 96 100" preserveAspectRatio="none"><path d={WAVE} /></svg>
            {name && <span>{name}</span>}
        </div>
    ));
}
