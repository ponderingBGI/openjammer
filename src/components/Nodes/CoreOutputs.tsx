/**
 * What a core node's value outputs hold now, under its face: a number as a
 * readout, a `level` as a meter, a colour as a chip, text as text. Each output
 * is watched only while this is on screen (`CoreValueHub`).
 *
 * Streams and events cannot be watched (the engine says so): a sound is
 * metered by an `audio.envelope` behind it, whose `level` this draws.
 */

import { memo, useEffect, useRef } from 'react';
import { Meter, NodeFold, type MeterHandle } from '@openjammer/oj-ui';
import type { KindPort } from '../../core/protocol';
import { isLevel, readout } from '../../core/readout';
import { useCoreMeter, useCoreValue } from '../../core/useCoreValue';
import { PictureThumb } from './CorePicture';
import './CoreOutputs.css';

function colourOf(value: string | undefined): string | undefined {
    const parts = value?.split(',').map(Number);
    if (!parts || parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
    const [r, g, b, a = 1] = parts.map((n) => Math.max(0, Math.min(1, n)));
    return `rgb(${Math.round(r! * 255)} ${Math.round(g! * 255)} ${Math.round(b! * 255)} / ${a})`;
}

const LevelRow = memo(function LevelRow({ nodeId, port }: { nodeId: string; port: KindPort }) {
    const meter = useRef<MeterHandle>(null);
    useCoreMeter(`${nodeId}.${port.name}`, meter);
    return <li className="core-outputs__row">
        <span className="core-outputs__name">{port.name}</span>
        <Meter ref={meter} bars={10} height={12} barWidth={4} label={`${nodeId} ${port.name}`} />
    </li>;
});

const ValueRow = memo(function ValueRow({ nodeId, port }: { nodeId: string; port: KindPort }) {
    const value = useCoreValue(`${nodeId}.${port.name}`);
    const colour = port.type === 'colour' ? colourOf(value) : undefined;
    return <li className="core-outputs__row">
        <span className="core-outputs__name">{port.name}</span>
        {colour && <span className="core-outputs__chip" style={{ background: colour }} aria-hidden="true" />}
        <output className="core-outputs__value" aria-label={`${nodeId} ${port.name}`}>{readout(port, value)}</output>
    </li>;
});

/** A picture output: its name and a thumbnail of what it holds. */
const PictureRow = memo(function PictureRow({ nodeId, port }: { nodeId: string; port: KindPort }) {
    return <li className="core-outputs__row core-outputs__row--picture" data-picture-output={port.name}>
        <span className="core-outputs__name">{port.name}</span>
        <PictureThumb refName={`${nodeId}.${port.name}`} />
    </li>;
});

/** The live value outputs of a core node. Renders nothing for a kind with none. */
export const CoreOutputs = memo(function CoreOutputs({ nodeId, outputs }: { nodeId: string; outputs: readonly KindPort[] }) {
    const shown = outputs.filter((port) => port.flow === 'value');
    const list = useRef<HTMLDivElement>(null);
    // The canvas measures itself again on any `transitionend` that reaches its
    // surface: a forced layout of the whole canvas. A meter's transitions (the
    // clip colour; the bars have none here, see the CSS) end here instead.
    useEffect(() => {
        const element = list.current;
        if (!element) return undefined;
        const stop = (event: Event) => event.stopPropagation();
        element.addEventListener('transitionend', stop);
        return () => element.removeEventListener('transitionend', stop);
    }, [shown.length]);
    if (!shown.length) return null;
    // A meter, a colour and a picture are seen at a glance and stay on the card; a number waits until it is opened.
    const seen = shown.filter((port) => port.type === 'picture' || port.type === 'colour' || isLevel(port));
    const read = shown.filter((port) => !seen.includes(port));
    return <div ref={list} className="core-outputs__all">
        {seen.length > 0 && <ul className="core-outputs" aria-label="Outputs">
            {seen.map((port) => (port.type === 'picture'
                ? <PictureRow key={port.name} nodeId={nodeId} port={port} />
                : isLevel(port)
                    ? <LevelRow key={port.name} nodeId={nodeId} port={port} />
                    : <ValueRow key={port.name} nodeId={nodeId} port={port} />))}
        </ul>}
        {read.length > 0 && <NodeFold><ul className="core-outputs" aria-label="Values">
            {read.map((port) => <ValueRow key={port.name} nodeId={nodeId} port={port} />)}
        </ul></NodeFold>}
    </div>;
});
