import { Hint, IconClose } from '@openjammer/oj-ui';
import { useShallow } from 'zustand/react/shallow';
import { nodeName } from '../../engine/registry';
import { HINTS } from '../../hints';
import { clipsThrough } from '../../song/through';
import type { ArrangementClip } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useGraphStore } from '../../store/graphStore';
import { showWhole } from '../Canvas/showWhole';
import { isOn } from '../Nodes/switchEffects';

/** Off this clip; with no other clip on it, its card goes too, unless all of the track goes through it. */
function takeOff(clip: ArrangementClip, effect: string): void {
    const { arrangement, apply } = useArrangementStore.getState();
    const card = useGraphStore.getState().nodes.get(effect);
    if (clipsThrough(arrangement, effect).length > 1 || (card && isOn(card))) return void apply({ kind: 'setClipThrough', clipId: clip.id!, through: clip.through?.filter((name) => name !== effect) });
    const { selectNode, deleteSelected } = useGraphStore.getState();
    selectNode(effect);
    deleteSelected();
}

/** The effects a clip alone goes through, by name in its corner: a press shows the card, the cross takes it off. */
export function ClipEffects({ clip, left, bottom, width }: { clip: ArrangementClip; left: number; bottom: number; width: number }) {
    const names = useGraphStore(useShallow((state) => clip.through?.map((id) => {
        const node = state.nodes.get(id);
        return node ? nodeName(node) : '';
    }) ?? []));
    return <span className="arrangement-clip-effects" style={{ left, top: bottom, maxWidth: width - 20 }} onPointerDown={(event) => event.stopPropagation()}>
        {clip.through?.map((id, i) => names[i] && <span key={id} className="arrangement-clip-effect">
            <Hint {...HINTS.clipEffect}><button
                type="button" className="arrangement-clip-effect__name"
                onClick={() => { useGraphStore.getState().selectNode(id); showWhole(); }}
                onKeyDown={(event) => {
                    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
                    event.preventDefault();
                    event.stopPropagation();
                    takeOff(clip, id);
                }}
            >{names[i]}</button></Hint>
            <button type="button" className="arrangement-clip-effect__off" aria-label={`Take ${names[i]} off this clip`} onClick={() => takeOff(clip, id)}><IconClose size={10} /></button>
        </span>)}
    </span>;
}
