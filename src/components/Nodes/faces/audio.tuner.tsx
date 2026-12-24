/**
 * The card of `audio.tuner`: the key that is heard, large, over a needle that
 * moves with every cent, left of the middle when it is flat. The card is lit
 * when the string is in tune. `E` brings it up to fill the canvas, to be read from afar.
 */

import { useEffect, useRef } from 'react';
import type { GraphNode } from '../../../engine/types';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreValue } from '../../../core/useCoreValue';
import { noteLabel, noteName } from '../../controls/noteNames';
import './audio.tuner.css';

/** As near as an ear tells two notes one after the other apart. */
const IN_TUNE = 4;

export default function TunerPanel({ node }: { node: GraphNode }) {
    const key = Math.round(Number(useCoreValue(`${node.id}.key`) ?? 0));
    const hub = useCoreRuntime((state) => state.hub);
    const card = useRef<HTMLDivElement>(null);
    // Many times a second, with no React work for each.
    useEffect(() => {
        if (!hub) return undefined;
        const cents = `${node.id}.cents`;
        const show = (value: string | undefined) => {
            const off = key ? Number(value ?? 0) : 0;
            const element = card.current;
            if (!element) return;
            element.style.setProperty('--off', String(off));
            element.toggleAttribute('data-in-tune', key > 0 && Math.abs(off) <= IN_TUNE);
            element.setAttribute('aria-valuenow', String(Math.round(off)));
            element.setAttribute('aria-valuetext', key ? `${noteLabel(key)}, ${Math.abs(off) <= IN_TUNE ? 'in tune' : `${Math.round(Math.abs(off))} cents ${off < 0 ? 'flat' : 'sharp'}`}` : 'nothing heard');
        };
        show(hub.get(cents));
        return hub.subscribe(cents, show);
    }, [hub, node.id, key]);

    return <div ref={card} className="core-tuner" data-core-live-panel="audio.tuner" role="meter" aria-label={`${node.id} tuning`} aria-valuemin={-50} aria-valuemax={50} aria-valuenow={0}>
        <div className="core-tuner__scale" />
        <div className="core-tuner__needle" />
        <div className="core-tuner__middle" />
        <div className="core-tuner__key" data-core-tuner-key>{key ? <>{noteName(key)}<small>{noteLabel(key).slice(noteName(key).length)}</small></> : null}</div>
    </div>;
}
