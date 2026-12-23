/**
 * Inside a workflow's card: the person's own ComfyUI, its real page, on the
 * workflow the card was made of. What is saved there, the card follows.
 *
 * The page comes through the engine's gate (`comfyui page`,
 * `core/oj/src/comfy/gate.rs`), a site of its own: nothing in it reaches into
 * this one, and the two talk in a few plain messages (`comfy/inside.js`). It
 * is kept once it was opened, so that the next way in is instant and nothing
 * that was not saved is lost on the way out.
 */

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useComfyInside } from '../../core/comfyInside';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import type { Kind } from '../../core/protocol';
import { useBindingSet } from '../../keymap/useKeymap';
import type { BindingSet } from '../../keymap/types';
import { useGraphStore } from '../../store/graphStore';
import { useUiViewStore } from '../../store/uiViewStore';
import './ComfyInside.css';

/** Which workflow ComfyUI is asked to show. */
type Target = { path: string } | { kind: string; title: string };

const targetOf = (kind: Kind | undefined): Target | null => {
    const workflow = kind?.comfyui;
    if (!kind || !workflow) return null;
    return workflow.file ? { path: workflow.file } : { kind: kind.id, title: workflow.title };
};

const leave = () => {
    useUiViewStore.getState().setSurface('canvas');
    document.querySelector<HTMLElement>('[data-surface-root="canvas"]')?.focus({ preventScroll: true });
    return true;
};

const KEYS: BindingSet = {
    id: 'comfyui', scope: 'surface', surface: 'comfyui',
    entries: [{ actionId: 'canvas.exitLevel', run: leave }, { actionId: 'canvas.escape', run: leave }],
};

export default function ComfyInside() {
    const active = useUiViewStore((state) => state.surface === 'comfyui');
    const nodeId = useUiViewStore((state) => state.comfyNodeId);
    const kindId = useGraphStore((state) => (nodeId ? state.nodes.get(nodeId)?.data as Record<string, unknown> | undefined : undefined)?.[CORE_KIND_KEY]);
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const [page, setPage] = useState<string | null>(null);
    const [refused, setRefused] = useState<string | null>(null);
    // Counts the times ComfyUI's page said it is up: a page loaded again is told again what to show.
    const [ready, setReady] = useState(0);
    const room = useRef<HTMLDivElement>(null);
    const frame = useRef<HTMLIFrameElement>(null);

    const target = JSON.stringify(typeof kindId === 'string' ? targetOf(session?.kinds.get(kindId)) : null);

    useEffect(() => {
        if (!active || !session) return undefined;
        let live = true;
        void session.request('comfyui page').then((answer) => {
            const said = answer.lines.find((line) => line.head === 'comfyui-page')?.rest;
            if (!live) return;
            setRefused(answer.ok && said ? null : answer.reasons[0] ?? 'ComfyUI is not open');
            if (answer.ok && said) setPage(said);
        });
        return () => {
            live = false;
        };
    }, [active, session]);

    const tell = (what: object) => {
        if (page) frame.current?.contentWindow?.postMessage({ openjammer: true, ...what }, new URL(page).origin);
    };
    const hear = useEffectEvent((event: MessageEvent) => {
        if (!page || event.source !== frame.current?.contentWindow || event.origin !== new URL(page).origin) return;
        const said = event.data as { openjammer?: unknown; ready?: unknown; changed?: unknown } | null;
        if (said?.openjammer !== true) return;
        if (said.ready) setReady((times) => times + 1);
        if (typeof said.changed === 'boolean') useComfyInside.setState({ changed: said.changed });
    });
    const show = useEffectEvent(() => {
        const what = JSON.parse(target) as Target | null;
        if (what) tell({ open: what });
    });
    const save = useEffectEvent(() => tell({ save: true }));

    useEffect(() => {
        const listener = (event: MessageEvent) => hear(event);
        window.addEventListener('message', listener);
        useComfyInside.setState({ save: () => save() });
        return () => {
            window.removeEventListener('message', listener);
            useComfyInside.setState({ save: null, changed: false });
        };
    }, []);

    useEffect(() => {
        if (ready > 0) show();
    }, [ready, target]);

    // In from its card: the room opens where the card is.
    useLayoutEffect(() => {
        if (!active) return;
        const from = nodeId ? document.querySelector(`[data-canvas-node-root="${CSS.escape(nodeId)}"]`)?.getBoundingClientRect() : undefined;
        const at = room.current?.getBoundingClientRect();
        if (from && at && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            const edge = (space: number) => `${Math.max(0, Math.round(space))}px`;
            room.current?.animate?.([
                { clipPath: `inset(${edge(from.top - at.top)} ${edge(at.right - from.right)} ${edge(at.bottom - from.bottom)} ${edge(from.left - at.left)} round 12px)`, opacity: 0.4 },
                { clipPath: 'inset(0 round 0)', opacity: 1 },
            ], { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
        }
        frame.current?.focus();
    }, [active, nodeId]);

    useBindingSet(useMemo(() => (active ? KEYS : { ...KEYS, entries: [] }), [active]));

    return <div ref={room} className="comfy-inside" data-surface-root="comfyui" hidden={!active} tabIndex={-1} aria-label="ComfyUI">
        {refused && <p className="comfy-inside__refused" role="status">{refused}</p>}
        {page && !refused && <iframe
            ref={frame}
            className="comfy-inside__page"
            title="ComfyUI"
            src={page}
            allow="clipboard-read; clipboard-write; fullscreen"
        />}
    </div>;
}
