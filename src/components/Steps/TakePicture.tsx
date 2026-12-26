/** What was played, as small as a word: its notes, or its wave. */

import { memo } from 'react';
import type { Played } from '../../song/played';

const HEIGHT = 24;

export const TakePicture = memo(function TakePicture({ take, width: inner }: { take: Played; width: number }) {
    if (take.sound) {
        const { peaks } = take.sound;
        const most = Math.max(0.05, ...peaks);
        const count = Math.min(peaks.length, Math.floor(inner / 3));
        return (
            <svg width={inner} height={HEIGHT} aria-hidden="true">
                {Array.from({ length: count }, (_, i) => {
                    const tall = Math.max(1, (Math.max(...peaks.slice(Math.floor((i * peaks.length) / count), Math.floor(((i + 1) * peaks.length) / count))) / most) * (HEIGHT));
                    return <rect key={i} x={(i * inner) / count} y={(HEIGHT - tall) / 2} width={2} height={tall} />;
                })}
            </svg>
        );
    }
    const [low, high] = [Math.min(...take.notes.map(({ pitch }) => pitch)), Math.max(...take.notes.map(({ pitch }) => pitch))];
    const end = Math.max(1, ...take.notes.map(({ tick, durTick }) => tick + durTick));
    const row = (HEIGHT - 3) / Math.max(6, high - low);
    return (
        <svg width={inner} height={HEIGHT} aria-hidden="true">
            {take.notes.map(({ tick, durTick, pitch }, i) => (
                <rect key={i} x={(tick / end) * inner} y={(HEIGHT - 3) / 2 + ((high + low) / 2 - pitch) * row} width={Math.max(2, (durTick / end) * inner)} height={3} />
            ))}
        </svg>
    );
});
