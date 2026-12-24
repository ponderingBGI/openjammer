/**
 * A panel beside the canvas: the library, the settings. It hangs under the top
 * bar on the right and ends above the dock. Nothing behind it is dimmed or
 * blocked: the canvas stays live, so what is changed here is heard and seen at
 * once. There is room for one at a time.
 *
 * Its keys are the canvas's while nothing in it is being written in. Escape in
 * it closes it.
 */

import { useCallback, useEffect, useRef, type Ref } from 'react';
import { Surface, type SurfaceProps } from '@openjammer/oj-ui';
import { setCanvasCovered } from '../../store/canvasStore';
import { useFollowsDock } from '../Dock/dockMotion';
import './Beside.css';

interface BesideProps extends Omit<SurfaceProps, 'ref'> {
    label: string;
    onClose: () => void;
    ref?: Ref<HTMLDivElement>;
}

export function Beside({ label, onClose, ref, className, ...rest }: BesideProps) {
    const panel = useRef<HTMLDivElement | null>(null);
    const follow = useFollowsDock<HTMLDivElement>();
    const root = useCallback((element: HTMLDivElement | null) => {
        panel.current = element;
        follow(element);
        if (typeof ref === 'function') ref(element);
        else if (ref) ref.current = element;
    }, [follow, ref]);

    // A card that is made meanwhile does not go under it; where it is most of the window, there is nowhere else.
    useEffect(() => {
        const width = window.innerWidth - (panel.current?.getBoundingClientRect().left ?? window.innerWidth);
        setCanvasCovered({ right: width * 2 < window.innerWidth ? width : 0 });
        return () => setCanvasCovered({ right: 0 });
    }, []);

    return <Surface
        elevation="overlay"
        role="region"
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            onClose();
        }}
        {...rest}
        ref={root}
        className={`oj-beside${className ? ` ${className}` : ''}`}
    />;
}
