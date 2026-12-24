/**
 * What stands beside the canvas: the library, the settings, an export. It hangs
 * under the top bar on the right and ends above the dock. Nothing behind it is
 * dimmed or blocked: the canvas stays live, so what is changed here is heard
 * and seen at once, and a hand can go on playing. Nothing opens over the canvas
 * instead.
 *
 * There is room for one at a time: the one that comes asks the one before it to
 * close. One that cannot yet (an export still being written) waits behind it.
 *
 * Its keys are the canvas's while nothing in it is being written in. Escape in
 * it closes it.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { Surface, type SurfaceProps } from '@openjammer/oj-ui';
import { setCanvasCovered } from '../../store/canvasStore';
import { useFollowsDock } from '../Dock/dockMotion';
import './Beside.css';

interface Place { close: () => void }

/** What stands here now, the one that shows last. */
const usePlaces = create<{ places: readonly Place[] }>(() => ({ places: [] }));

interface BesideProps extends Omit<SurfaceProps, 'ref'> {
    label: string;
    /** How wide: what is picked from a list, a form, or a table. */
    size?: 'list' | 'form' | 'table';
    onClose: () => void;
    ref?: Ref<HTMLDivElement>;
}

export function Beside({ label, size = 'list', onClose, ref, className, ...rest }: BesideProps) {
    const panel = useRef<HTMLDivElement | null>(null);
    const follow = useFollowsDock<HTMLDivElement>();
    const root = useCallback((element: HTMLDivElement | null) => {
        panel.current = element;
        follow(element);
        if (typeof ref === 'function') ref(element);
        else if (ref) ref.current = element;
    }, [follow, ref]);

    const [place] = useState<Place>(() => ({ close: onClose }));
    useLayoutEffect(() => { place.close = onClose; }, [place, onClose]);
    useLayoutEffect(() => {
        const { places } = usePlaces.getState();
        usePlaces.setState({ places: [...places, place] });
        for (const other of places) other.close();
        return () => usePlaces.setState((now) => ({ places: now.places.filter((other) => other !== place) }));
    }, [place]);
    const shows = usePlaces(({ places }) => !places.includes(place) || places.at(-1) === place);

    // Opened by a key or by its name, the keys go with it; closed, they go back to where they were.
    useEffect(() => {
        const before = document.activeElement;
        (panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current)?.focus({ preventScroll: true });
        return () => {
            if (before instanceof HTMLElement && before.isConnected && document.activeElement === document.body) before.focus({ preventScroll: true });
        };
    }, []);

    // A card that is made meanwhile does not go under it; where it is most of the window, there is nowhere else.
    useEffect(() => {
        if (!shows) return;
        // Where it will lie: it unfolds still, and is smaller on the screen until then.
        const width = window.innerWidth - (panel.current?.offsetLeft ?? window.innerWidth);
        setCanvasCovered({ right: width * 2 < window.innerWidth ? width : 0 });
        return () => { if (!usePlaces.getState().places.length) setCanvasCovered({ right: 0 }); };
    }, [shows]);

    return createPortal(<Surface
        elevation="overlay"
        role="region"
        aria-label={label}
        tabIndex={-1}
        hidden={!shows}
        onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            onClose();
        }}
        {...rest}
        ref={root}
        className={`oj-beside oj-beside--${size}${className ? ` ${className}` : ''}`}
    />, document.body);
}
