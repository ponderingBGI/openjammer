/**
 * The card of `audio.cue`: which output the headphones are on. It takes one by
 * itself only when its name says that it is headphones: any other may be the
 * room's. While it has none it is silent, and says so.
 */

import { useEffect } from 'react';
import { StatusPill } from '@openjammer/oj-ui';
import type { GraphNode } from '../../../engine/types';
import { headphonesIn, routeOutput, useCoreAudioSettings } from '../../../core/coreAudioSettings';
import { useCoreLive } from '../../../core/coreLiveStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { inWebCore } from '../../../core/coreSwitch';
import { HINTS } from '../../../hints';
import { CoreRouteAway, CoreRoutePicker } from '../CoreSpeakerRoute';

export default function CuePanel({ node }: { node: GraphNode }) {
    const session = useCoreRuntime((state) => state.binding?.session ?? null);
    const route = useCoreLive((state) => state.routes[node.id]);
    const playing = useCoreLive((state) => state.audio !== null);
    const phones = useCoreAudioSettings((state) => headphonesIn(state.outputs));
    const none = route === undefined;
    useEffect(() => {
        if (session && playing && none && phones) void routeOutput(session, node.id, phones);
    }, [session, playing, none, phones, node.id]);
    if (inWebCore()) return <div data-core-live-panel="audio.cue"><p className="core-play__note">Silent here: a browser plays on one output. The desktop app has headphones.</p></div>;
    return <div className="speaker-route__pick" data-core-live-panel="audio.cue" onMouseDown={(event) => event.stopPropagation()}>
        <CoreRoutePicker node={node.id} apart />
        {none || route.state === 'main' || route.state === 'off'
            ? <div className="oj-node__meta"><StatusPill status="warn" hint={HINTS.cueSilent}>Silent</StatusPill></div>
            : <CoreRouteAway node={node.id} />}
    </div>;
}
