/**
 * The wave of what a microphone hears, growing as it is sung: wet at its
 * front, and dry in its track's colour behind.
 */

import { useEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from '../../motion/spring';
import type { Take } from '../../song/soundInk';
import { partInSight, type Part } from './geometry';
import { registerTimelineFrameWriter } from './sharedAnimationFrame';

/** How long the wave stays wet, in seconds. */
const DRIES = 2.4;
/** How fast its end follows what came in, in ms: that comes a few times a second. */
const FOLLOWS = 60;
/** Room above and below the loudest, as a clip's wave has. */
const EDGE = 4;

export function InkWave({ take, box, left, pxPerSecond, height, sight }: {
    take: Take;
    /** The outline around it, which is as long as it is. */
    box: RefObject<HTMLElement | null>;
    left: number;
    pxPerSecond: number;
    height: number;
    sight: Part;
}) {
    const ref = useRef<HTMLCanvasElement>(null);
    /** How much of it is drawn, in seconds. */
    const long = useRef(take.seconds);
    const { left: from, width: seen } = sight;
    useEffect(() => {
        const canvas = ref.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) return;
        const styles = getComputedStyle(canvas);
        const [dry, wet] = [styles.getPropertyValue('--track-tint'), styles.getPropertyValue(prefersReducedMotion() ? '--track-tint' : '--accent-primary')];
        let last = 0;
        let ended: number | null = null;
        let still = false;
        const draw = (now: number) => {
            if (still) return;
            const toGo = take.seconds - long.current;
            long.current = Math.abs(toGo) < 0.002 ? take.seconds : long.current + toGo * (last ? 1 - Math.exp((last - now) / FOLLOWS) : 0);
            last = now;
            if (take.over) ended ??= now;
            const width = Math.max(1, long.current * pxPerSecond);
            if (box.current) box.current.style.width = `${width}px`;
            const part = partInSight({ left, width }, { left: from, width: seen });
            const ratio = window.devicePixelRatio || 1;
            canvas.width = Math.max(1, Math.ceil(part.width * ratio));
            canvas.height = Math.ceil(height * ratio);
            canvas.style.left = `${part.left}px`;
            canvas.style.width = `${canvas.width / ratio}px`;
            context.setTransform(ratio, 0, 0, ratio, -part.left * ratio, 0);
            // It dries from the back to the front, and once it has ended all the way.
            const dried = ended === null ? 0 : (now - ended) / 1000;
            const front = context.createLinearGradient((long.current - DRIES + dried) * pxPerSecond, 0, (long.current + dried) * pxPerSecond, 0);
            front.addColorStop(0, dry);
            front.addColorStop(1, wet);
            context.fillStyle = front;
            const per = take.rate / pxPerSecond;
            const wave = take.picture(Math.ceil(part.width), per, part.left * per);
            const swing = height / 2 - EDGE;
            for (let x = 0; x * 2 < wave.length; x++) {
                const top = height / 2 - Math.min(1, wave[x * 2 + 1]!) * swing;
                const bottom = height / 2 - Math.max(-1, wave[x * 2]!) * swing;
                context.fillRect(part.left + x, top, 1, Math.max(1, bottom - top));
            }
            still = dried > DRIES && long.current === take.seconds;
        };
        draw(performance.now());
        return registerTimelineFrameWriter(draw);
    }, [take, box, left, pxPerSecond, height, from, seen]);
    return <canvas ref={ref} className="arrangement-ink__wave" style={{ height }} aria-hidden="true" />;
}
