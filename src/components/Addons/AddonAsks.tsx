/**
 * Dropped files that wait on the canvas for an add-on: the file's name, where
 * it was let go, still an outline, with Add and Always. Either makes it the
 * node it is about to become. Enter is Add, Esc or a press on the canvas lets it
 * go, and every other key still does what it does; a file nothing opens shakes its head and falls away by itself. A plugin on its way
 * fills up as it comes, and can be stopped.
 */

import { useEffect, useRef, type CSSProperties } from 'react';
import { Button, IconButton, IconClose, NodeFrame } from '@openjammer/oj-ui';
import { dismissAsk, useAddonAsks, type AddonAsk } from '../../core/addonAsks';
import { acceptAsk } from '../../core/dropFiles';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { HINTS } from '../../hints';
import './AddonAsks.css';

const RELEASES = 'https://github.com/ponderingBGI/openjammer/releases';

/** How long a file that was not taken stays, unless the pointer or the keys are on it. */
const LEAVES_AFTER_MS = 6000;

const ending = (name: string) => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? name;

function Ask({ ask }: { ask: AddonAsk }) {
    const root = useRef<HTMLDivElement>(null);
    const waits = ask.state === 'asking' || ask.state === 'adding';
    const leaves = !waits;

    const asks = waits && ask.needs.length > 0;
    useEffect(() => {
        if (asks) root.current?.focus({ preventScroll: true });
    }, [asks]);
    useEffect(() => {
        if (!leaves) return undefined;
        let timer: ReturnType<typeof setTimeout>;
        const look = () => {
            timer = setTimeout(() => (root.current?.matches(':hover, :has(:focus)') ? look() : dismissAsk(ask.id)), LEAVES_AFTER_MS);
        };
        look();
        return () => clearTimeout(timer);
    }, [ask.id, leaves]);
    useEffect(() => {
        if (ask.state === 'adding') return undefined;
        const elsewhere = (event: MouseEvent) => {
            if (event.button === 0 && event.target instanceof Element && event.target.closest('.node-canvas') && !event.target.closest('.addon-ask')) dismissAsk(ask.id);
        };
        document.addEventListener('mousedown', elsewhere, true);
        return () => document.removeEventListener('mousedown', elsewhere, true);
    }, [ask.id, ask.state]);

    const name = ask.names.length === 1 ? ask.names[0]! : `${ask.names.length} ${ending(ask.names[0]!)}`;
    const says = ask.state === 'unknown' ? `Nothing opens ${ending(ask.names[0]!)} yet` : ask.state === 'failed' ? `${name}: ${ask.why ?? 'not taken'}` : name;
    return <NodeFrame position={ask.at} className="addon-ask__frame">
        <div
            ref={root}
            className="addon-ask"
            data-state={ask.state}
            tabIndex={-1}
            role="group"
            aria-label={ask.state === 'asking' ? `${name}: add ${ask.needs.map((addon) => addon.title).join(', ')}?` : says}
            data-filling={ask.done !== undefined || undefined}
            style={{ '--done': ask.done } as CSSProperties}
            aria-busy={ask.state === 'adding'}
            aria-live="polite"
            onMouseDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
                // Enter and Space press the button that has the focus, and no canvas shortcut hears them (nor do the notes: `coreKeys.ts`).
                const onButton = event.target !== event.currentTarget;
                if (event.key === 'Enter' || event.key === 'Escape' || (event.key === ' ' && onButton)) event.stopPropagation();
                if (event.key === 'Enter' && !onButton && ask.state === 'asking') void acceptAsk(ask.id);
                if (event.key === 'Escape') (ask.stop ?? (() => dismissAsk(ask.id)))();
            }}
        >
            <span className="addon-ask__name">{says}</span>
            {asks && <>
                <Button variant="primary" loading={ask.state === 'adding'} onClick={() => void acceptAsk(ask.id)}>Add</Button>
                <Button variant="ghost" disabled={ask.state === 'adding'} hint={HINTS.addonAlways} onClick={() => void acceptAsk(ask.id, true)}>Always</Button>
            </>}
            {ask.stop && <IconButton label={`Stop fetching ${name}`} onClick={ask.stop}><IconClose /></IconButton>}
            {ask.state === 'desktop' && <a className="oj-btn oj-btn--secondary" href={RELEASES} target="_blank" rel="noreferrer">Get the app</a>}
        </div>
    </NodeFrame>;
}

/** Every file that waits at the level the canvas shows. */
export function AddonAsks() {
    const asks = useAddonAsks((state) => state.asks);
    const level = useCanvasNavigationStore((state) => state.currentViewNodeId);
    return <>{asks.filter((ask) => ask.holder === level).map((ask) => <Ask key={ask.id} ask={ask} />)}</>;
}
