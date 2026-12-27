import { useEffect, useRef } from 'react';
import './WaveformCanvas.css';

export interface WaveformCanvasProps {
    peaks?: Float32Array | null;
    width: number;
    height: number;
    /** How loud it is, all of it or by how far along it is (0 to 1). */
    gain?: number | ((at: number) => number);
    /** The stretch of it to draw, in pixels: a wave far wider than the screen draws only what is seen. */
    part?: { left: number; width: number };
    className?: string;
    label: string;
}

export function WaveformCanvas({ peaks, width, height, gain = 1, part, className, label }: WaveformCanvasProps) {
    const { left, width: wide } = part ?? { left: 0, width };
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas) return;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.ceil(wide * ratio));
        canvas.height = Math.max(1, Math.ceil(height * ratio));
        const context = canvas.getContext('2d');
        if (!context) return;
        context.setTransform(ratio, 0, 0, ratio, -left * ratio, 0);
        const styles = getComputedStyle(canvas);
        if (!peaks?.length) {
            context.strokeStyle = styles.getPropertyValue('--timeline-clip-border');
            context.globalAlpha = 0.12;
            for (let x = -height; x < left + wide + height; x += 6) { context.beginPath(); context.moveTo(x, height); context.lineTo(x + height, 0); context.stroke(); }
            context.globalAlpha = 1;
            return;
        }
        const center = height / 2;
        const count = Math.floor(peaks.length / 2);
        // Asked for once: for each column it was half of what a wave costs.
        const [fill, danger] = ['--timeline-waveform-fill', '--accent-danger'].map((name) => styles.getPropertyValue(name)) as [string, string];
        let was: boolean | null = null;
        for (let x = Math.floor(left); x < Math.ceil(left + wide); x++) {
            const index = Math.min(count - 1, Math.floor(x / width * count)) * 2;
            const loud = typeof gain === 'number' ? gain : gain(Math.max(0, Math.min(1, x / width)));
            const min = Math.max(-1, peaks[index]! * loud);
            const max = Math.min(1, peaks[index + 1]! * loud);
            const clipped = Math.abs(min) >= 0.999 || Math.abs(max) >= 0.999;
            if (clipped !== was) context.fillStyle = clipped ? danger : fill;
            was = clipped;
            if (Math.abs(max - min) < 0.0001) { context.globalAlpha = 0.5; context.fillRect(x, Math.round(center), 1, 1); context.globalAlpha = 1; }
            else { const top = center - max * (height - 8) / 2; const bottom = center - min * (height - 8) / 2; context.fillRect(x, top, 1, Math.max(1, bottom - top)); }
        }
    }, [peaks, width, height, gain, left, wide]);
    return <canvas ref={ref} className={['oj-waveform-canvas', className].filter(Boolean).join(' ')} style={{ width: wide, height, marginLeft: left }} role="img" aria-label={label} />;
}
