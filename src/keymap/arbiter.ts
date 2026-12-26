import { ownsPointer } from '../components/Arrangement/pointerGestureLifetime';
import { useCanvasStore } from '../store/canvasStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { matchesKeyCombo, UNBOUND_KEY, useKeybindingsStore, type Pressed } from '../store/keybindingsStore';
import { useUiViewStore } from '../store/uiViewStore';
import { hasNativeTextSelection, isEditableTarget, isFocusableInOpenDialog } from '../utils/editableTarget';
import { getBindingSets } from './registry';
import type { BindingEntry, BindingSet } from './types';

/**
 * `Tab` opens and closes the timeline, every time, from wherever the hands are:
 * the canvas, a card on it, a clip, or a button that was just clicked.
 *
 * Walking the controls by keyboard starts with `Shift+Tab`. From then on `Tab`
 * walks forward too, until a press of the pointer or `Escape` ends the walk.
 * Inside a dialog or a menu, `Tab` is always the browser's.
 */
let walking = false;

/** The page says it too: cards seen from far away can be walked to only then (`FarCards.css`). */
function walk(goes: boolean): void {
    if (goes === walking) return;
    walking = goes;
    document.documentElement.toggleAttribute('data-walking', goes);
}

/** The pointer took over: the next `Tab` is the timeline's again. */
export function endWalk(): void {
    walk(false);
}

function tabIsTheBrowsers(target: EventTarget | null): boolean {
    if (walking) return true;
    if (!(target instanceof Element)) return false;
    return isFocusableInOpenDialog(target) || target.closest('[role="menu"], [role="menubar"], [role="listbox"]') !== null;
}

function runSets(event: KeyboardEvent, pressed: Pressed, sets: readonly BindingSet[], only?: (entry: BindingEntry) => boolean | undefined): boolean {
    const bindings = useKeybindingsStore.getState();
    for (const set of sets) {
        for (const entry of set.entries) {
            if (only && !only(entry)) continue;
            if (bindings.customBindings[entry.actionId]?.key === UNBOUND_KEY) continue;
            const configured = bindings.getBinding(entry.actionId);
            if (!(configured ? matchesKeyCombo(pressed, configured) : entry.defaultBinding && matchesKeyCombo(pressed, entry.defaultBinding)) || entry.guard?.(event) === false) continue;
            if (!entry.run(event)) continue;
            event.preventDefault();
            return true;
        }
    }
    return false;
}

export function resolveKeydown(event: KeyboardEvent): boolean {
    // Before any early return, so a walk that starts or ends in a text field counts.
    // The Linux app hears Shift and Tab as a key without a name.
    const tab = event.key === 'Tab' || event.code === 'Tab';
    if (tab && event.shiftKey) walk(true);
    if (event.key === 'Escape') walk(false);

    const isNativeCopy = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && hasNativeTextSelection();
    if (isEditableTarget(event.target) || isNativeCopy) return false;

    const allSets = getBindingSets();

    if (tab && tabIsTheBrowsers(event.target)) return false;

    /*
     * While dragging, Escape may reach the normal ladder; every other key is
     * deliberately consumed so no edit can land beneath the pointer gesture.
     *
     * `Tab` is the ONE exception, and U8 is why. `isConnecting` is now raised by
     * the KEYBOARD route as well as the pointer one — `Enter` on a socket arms a
     * cable — and walking to the card you mean to land on is `Tab`. Swallowing it
     * left the keyboard player armed and unable to move, i.e. the gesture failing
     * at exactly the step that matters. So a mid-gesture `Tab` FALLS THROUGH to
     * native focus traversal rather than being consumed — it still never reaches
     * the surface toggle, which is the half of this guard that was load-bearing
     * (swapping the visible surface out from under a live drag). Safe for the
     * pointer case too: a drag follows the mouse, not the focus ring, and no EDIT
     * can land from a Tab.
     */
    const canvas = useCanvasStore.getState();
    const dragActive = canvas.isDragging || canvas.isPanning || canvas.isConnecting;
    if (dragActive && event.key !== 'Escape') {
        if (tab) return false;
        event.preventDefault();
        return true;
    }

    if (runs(event, event, allSets)) return true;
    // Shift and a letter that mean nothing together are the letter alone. While a keyboard is on,
    // its letters are notes (`core/coreKeys.ts`), and this is how each shortcut is still at hand.
    if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || !/^\p{L}$/u.test(event.key)) return false;
    return runs(event, { key: event.key, code: event.code, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false }, allSets);
}

/** Run the innermost binding for what was pressed. */
function runs(event: KeyboardEvent, pressed: Pressed, allSets: readonly BindingSet[]): boolean {
    // Resolution is inside-out: the focused binding set, each enclosing DOM
    // surface, the active app surface when it is not already in that path,
    // then global. An unhandled child shortcut therefore never walls off its
    // parent editor, while a handled child shortcut still wins immediately.
    // Fall-through is allowlisted, not blanket: only the FIRST (innermost)
    // surface runs its whole set. Every enclosing surface contributes just its
    // `inherit: true` entries, so a key the piano roll does not consume can
    // reach undo, transport or the Escape cascade — and can never reach the
    // arrangement's editing letters (`s` split, `0` mute).
    const surfacePath: Array<{ surface: string; setId?: string }> = [];
    let element = document.activeElement?.closest<HTMLElement>('[data-keymap-surface]') ?? null;
    while (element) {
        const surface = element.dataset.keymapSurface;
        if (surface) surfacePath.push({ surface, setId: element.dataset.keymapSetId });
        element = element.parentElement?.closest<HTMLElement>('[data-keymap-surface]') ?? null;
    }
    const activeSurface = useUiViewStore.getState().surface;
    if (!surfacePath.some((entry) => entry.surface === activeSurface)) surfacePath.push({ surface: activeSurface });
    const { isDragging, isPanning, isConnecting } = useCanvasStore.getState();
    const free = !event.defaultPrevented && !isDragging && !isPanning && !isConnecting && !useEditingContextStore.getState().dragActive && !ownsPointer() && !isFocusableInOpenDialog(event.target);
    if (free && runSets(event, pressed, allSets, (binding) => binding.first)) return true;
    for (const [depth, entry] of surfacePath.entries()) {
        const surfaceSets = allSets.filter((set) => set.scope === 'surface' && set.surface === entry.surface && (!entry.setId || set.id === entry.setId));
        if (runSets(event, pressed, surfaceSets, (binding) => !binding.first && (depth === 0 || binding.inherit))) return true;
    }
    // The song goes on below the canvas, with the timeline open or not: the keys that are about it answer from there too.
    if (activeSurface === 'canvas') {
        const timeline = allSets.filter((set) => set.scope === 'surface' && set.surface === 'arrangement');
        if (runSets(event, pressed, timeline, (binding) => !binding.first && binding.fromCanvas)) return true;
    }

    // What was asked first and had nothing to do, or was not asked because something is held, is not asked again.
    return runSets(event, pressed, allSets.filter((set) => set.scope === 'global'), (binding) => !binding.first);
}
