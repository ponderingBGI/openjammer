/**
 * Where an `audio.out` node plays, on the core: the main output, or an output
 * of its own (a click on the headphones while the mix plays on the speakers).
 * The choice is the engine's `audio route`, made on this computer and kept by
 * its engine, never in the patch: it is not an edit, nothing goes into undo,
 * and a linked collaborator cannot make it. A device that is unplugged is
 * shown as a tinted pill; the node is silent until it is back.
 *
 * The page engine has no devices to choose from, so the speaker face shows
 * none of this there, as it shows no picker for the browser's own output.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Chip, DeviceSelect, Hint, StatusPill } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreLive } from '../../core/coreLiveStore';
import { listDevices, MAIN_OUTPUT, routeItems, routeOutput, useCoreAudioSettings } from '../../core/coreAudioSettings';

/** The picker, in the speaker's route row. `apart` is for headphones, which never play on the main output. */
export function CoreRoutePicker({ node, apart = false }: { node: string; apart?: boolean }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const route = useCoreLive((state) => state.routes[node]);
    const playing = useCoreLive((state) => state.audio !== null);
    const outputs = useCoreAudioSettings((state) => state.outputs);
    const listed = useCoreAudioSettings((state) => state.listed);
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    const own = useRef<HTMLDivElement>(null);
    // A press anywhere outside this picker closes its list.
    useEffect(() => {
        if (!open) return;
        const outside = (e: PointerEvent) => {
            if (!own.current?.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener('pointerdown', outside);
        return () => document.removeEventListener('pointerdown', outside);
    }, [open]);
    useEffect(() => {
        if (session && !listed) void listDevices(session);
    }, [session, listed]);
    const items = useMemo(() => routeItems(outputs, route?.device).slice(apart ? 1 : 0), [outputs, route?.device, apart]);
    const choose = (id: string) => {
        setOpen(false);
        if (id === (route?.device ?? MAIN_OUTPUT)) return;
        setBusy(true);
        void routeOutput(session, node, id === MAIN_OUTPUT ? null : id).then((why) => {
            setBusy(false);
            setRefused(why);
        });
    };
    return <Hint {...(apart ? HINTS.cueRoute : HINTS.speakerRoute)} describe={false}><div ref={own} className="speaker-route__pick" data-core-route={node}>
        <DeviceSelect
            items={items}
            value={route?.device ?? MAIN_OUTPUT}
            open={open}
            onToggle={() => {
                // The list is asked again as it opens: a card plugged in since shows.
                if (!open && session) void listDevices(session);
                setOpen((was) => !was);
            }}
            onSelect={choose}
            ariaLabel={`${node} output device`}
            placeholder={!apart ? 'Main output' : items.length ? 'Choose headphones' : 'No second output'}
            disabled={!session || !playing || busy || !items.length}
        />
        {refused && <p className="core-play__note core-play__note--problem" role="alert">{refused}</p>}
    </div></Hint>;
}

/** On the face, only while the node's own device is away: a tinted pill. */
export function CoreRouteAway({ node }: { node: string }) {
    const away = useCoreLive((state) => state.routes[node]?.state === 'away');
    if (!away) return null;
    return <div className="oj-node__meta"><StatusPill status="warn" hint={HINTS.speakerAway} data-core-route-state="away">Unplugged</StatusPill></div>;
}

/** In the fold: the delay of the node's own device while it plays. */
export function CoreRouteDelay({ node }: { node: string }) {
    const route = useCoreLive((state) => state.routes[node]);
    if (route?.state === 'playing' && route.latencyMs > 0) {
        return <div className="oj-node__meta"><Chip tone={route.latencyMs <= 12 ? 'success' : 'neutral'} hint={HINTS.speakerLatency} data-core-route-state="playing">{`${Math.round(route.latencyMs)} ms out`}</Chip></div>;
    }
    return null;
}
