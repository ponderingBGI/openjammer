/**
 * Keybindings Store - Manages customizable keyboard shortcuts
 */

import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { inDesktopCore } from '../core/coreSwitch';
import type { KeymapScope, KeymapSurface } from '../keymap/types';

// ============================================================================
// Constants
// ============================================================================

// Sentinel value for explicitly unbound keybindings (cleared conflicts)
export const UNBOUND_KEY = '__UNBOUND__';

// ============================================================================
// Types
// ============================================================================

export interface KeyCombo {
    key: string;           // The main key (e.g., 'z', 'Delete', '=')
    ctrl?: boolean;        // Ctrl key (Windows/Linux)
    meta?: boolean;        // Cmd key (Mac)
    shift?: boolean;       // Shift key
    alt?: boolean;         // Alt key
}

export interface KeybindingAction {
    id: string;
    label: string;         // Display name
    category: string;      // For grouping in UI
    defaultBinding: KeyCombo;
    /** Surface where the shortcut is active. Global shortcuts overlap every scope. */
    scope: Exclude<KeymapScope, 'text'>;
    surface?: KeymapSurface;
    /**
     * Mutually-exclusive editing mode inside a surface. Two actions on the same
     * surface whose modes are BOTH set and DIFFERENT can never be live at the
     * same moment (the step-entry keybed inside a clip vs its tool letters are
     * guarded on `stepEntry.trackId`), so they are not a conflict even when they
     * share a combo. An action with no mode is ambient on its surface and
     * conflicts with everything there.
     */
    mode?: string;
}

// ============================================================================
// Default Keybindings
// ============================================================================

export const keybindingActions: KeybindingAction[] = [
    // In a browser Ctrl+Shift+N opens a private window and never reaches the page,
    // which opens no folders either: only the desktop app has these two.
    ...(inDesktopCore() ? [
        { id: 'file.new', label: 'New Project', category: 'File', defaultBinding: { key: 'n', ctrl: true, shift: true }, scope: 'global' },
        { id: 'file.open', label: 'Open Project Folder', category: 'File', defaultBinding: { key: 'o', ctrl: true, shift: true }, scope: 'global' },
    ] satisfies KeybindingAction[] : []),
    // What a pedal that turns pages sends.
    { id: 'set.next', label: 'Next Song', category: 'File', defaultBinding: { key: 'PageDown' }, scope: 'global' },
    { id: 'set.back', label: 'Song Before', category: 'File', defaultBinding: { key: 'PageUp' }, scope: 'global' },
    {
        id: 'file.export',
        label: 'Export Song',
        category: 'File',
        defaultBinding: { key: 'e', ctrl: true, shift: true },
        scope: 'global',
    },

    // Edit actions
    {
        id: 'edit.delete',
        label: 'Delete Selected',
        category: 'Edit',
        defaultBinding: { key: 'Delete' },
        scope: 'surface', surface: 'canvas',
    },
    {
        id: 'edit.undo',
        label: 'Undo',
        category: 'Edit',
        defaultBinding: { key: 'z', ctrl: true },
        scope: 'surface', surface: 'canvas',
    },
    {
        id: 'edit.redo',
        label: 'Redo',
        category: 'Edit',
        defaultBinding: { key: 'z', ctrl: true, shift: true },
        scope: 'surface', surface: 'canvas',
    },

    // View actions
    {
        id: 'view.zoomIn',
        label: 'Zoom In',
        category: 'View',
        // Alt is cancellable by Chromium; Ctrl/Cmd +/-/0 are reserved browser zoom.
        defaultBinding: { key: '=', alt: true },
        scope: 'global',
    },
    {
        id: 'view.zoomOut',
        label: 'Zoom Out',
        category: 'View',
        defaultBinding: { key: '-', alt: true },
        scope: 'global',
    },
    {
        id: 'view.resetView',
        label: 'Show Everything',
        category: 'View',
        defaultBinding: { key: '0', alt: true },
        scope: 'global',
    },
    {
        id: 'view.ghostMode',
        label: 'Toggle Ghost Mode',
        category: 'View',
        defaultBinding: { key: 'w' },
        scope: 'surface', surface: 'canvas',
    },

    // Canvas actions
    {
        id: 'canvas.multiConnect',
        label: 'Multi-Connect Mode',
        category: 'Canvas',
        defaultBinding: { key: 'a' },
        scope: 'surface', surface: 'canvas',
    },
    { id: 'canvas.selectAll', label: 'Select All Nodes', category: 'Canvas', defaultBinding: { key: 'a', ctrl: true }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.duplicate', label: 'Duplicate Nodes', category: 'Canvas', defaultBinding: { key: 'd', ctrl: true }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.group', label: 'Group Nodes', category: 'Canvas', defaultBinding: { key: 'g', ctrl: true }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.ungroup', label: 'Ungroup Nodes', category: 'Canvas', defaultBinding: { key: 'g', ctrl: true, shift: true }, scope: 'surface', surface: 'canvas' },
    { id: 'view.toggleArrangement', label: 'Timeline', category: 'View', defaultBinding: { key: 'Tab' }, scope: 'global' },
    { id: 'transport.tap', label: 'Tap the Tempo', category: 'View', defaultBinding: { key: 't' }, scope: 'global' },
    { id: 'transport.silence', label: 'Stop All Sound', category: 'View', defaultBinding: { key: '.', ctrl: true }, scope: 'global' },
    { id: 'heard.pad', label: 'Keep the Last Phrase on a Pad', category: 'View', defaultBinding: { key: 'p', alt: true }, scope: 'global' },
    ...([1, 2, 4, 8] as const).map((bars): KeybindingAction => ({
        id: `heard.bars${bars}`,
        label: `Keep the Last ${bars === 1 ? 'Bar' : `${bars} Bars`} as a Loop`,
        category: 'View',
        defaultBinding: { key: String(bars), alt: true },
        scope: 'global',
    })),
    { id: 'timeline.dropInk', label: 'Drop What You Played', category: 'Arrangement', defaultBinding: { key: 'Escape' }, scope: 'global' },
    { id: 'timeline.keepInk', label: 'Keep What You Played', category: 'Arrangement', defaultBinding: { key: 'Enter' }, scope: 'global' },
    { id: 'window.focusHost', label: 'Return to OpenJammer', category: 'View', defaultBinding: { key: 'F6' }, scope: 'global' },
    { id: 'commandBar.toggle', label: 'Open Command Bar', category: 'View', defaultBinding: { key: 'k', ctrl: true }, scope: 'global' },
    { id: 'panel.library', label: 'Library', category: 'View', defaultBinding: { key: 'b', ctrl: true }, scope: 'global' },
    { id: 'panel.steps', label: 'History', category: 'View', defaultBinding: { key: 'h' }, scope: 'global' },
    // The character is typed with Shift on every layout that has it there.
    { id: 'panel.help', label: 'Help', category: 'View', defaultBinding: { key: '?', shift: true }, scope: 'global' },
    { id: 'panel.devLog', label: 'Toggle Developer Log', category: 'View', defaultBinding: { key: 'l', ctrl: true, shift: true }, scope: 'global' },
    { id: 'panel.audioHealth', label: 'Toggle Audio Health', category: 'View', defaultBinding: { key: 'h', ctrl: true, shift: true }, scope: 'global' },
    { id: 'canvas.escape', label: 'Escape Canvas Action', category: 'Canvas', defaultBinding: { key: 'Escape' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.exitLevel', label: 'Exit Node Level', category: 'Canvas', defaultBinding: { key: 'q' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.enterNode', label: 'Open Selected Node', category: 'Canvas', defaultBinding: { key: 'e' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.switchEffect', label: 'Switch the Selected Effects Off or On', category: 'Canvas', defaultBinding: { key: '0' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.renameNode', label: 'Rename Selected Node', category: 'Canvas', defaultBinding: { key: 'F2' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.tools', label: 'Tools of the Selected Node', category: 'Canvas', defaultBinding: { key: 'ContextMenu' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.confirmNode', label: 'Confirm Selected Node', category: 'Canvas', defaultBinding: { key: 'Enter' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.transport', label: 'Toggle Canvas Transport', category: 'Canvas', defaultBinding: { key: ' ' }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.copy', label: 'Copy Nodes', category: 'Canvas', defaultBinding: { key: 'c', ctrl: true }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.paste', label: 'Paste Nodes', category: 'Canvas', defaultBinding: { key: 'v', ctrl: true }, scope: 'surface', surface: 'canvas' },
    { id: 'canvas.deleteBackspace', label: 'Delete Selected (Backspace)', category: 'Canvas', defaultBinding: { key: 'Backspace' }, scope: 'surface', surface: 'canvas' },
    { id: 'arrangement.transport', label: 'Toggle Arrangement Transport', category: 'Arrangement', defaultBinding: { key: ' ' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.undo', label: 'Undo Arrangement Edit', category: 'Arrangement', defaultBinding: { key: 'z', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.redo', label: 'Redo Arrangement Edit', category: 'Arrangement', defaultBinding: { key: 'z', ctrl: true, shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.selectionUndo', label: 'Undo Selection', category: 'Arrangement', defaultBinding: { key: 'z', ctrl: true, alt: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.selectionRedo', label: 'Redo Selection', category: 'Arrangement', defaultBinding: { key: 'z', ctrl: true, alt: true, shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.cut', label: 'Cut Selection', category: 'Arrangement', defaultBinding: { key: 'x', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.copy', label: 'Copy Selection', category: 'Arrangement', defaultBinding: { key: 'c', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.paste', label: 'Paste', category: 'Arrangement', defaultBinding: { key: 'v', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.delete', label: 'Delete Arrangement Selection', category: 'Arrangement', defaultBinding: { key: 'Delete' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.deleteBackspace', label: 'Delete Arrangement Selection (Backspace)', category: 'Arrangement', defaultBinding: { key: 'Backspace' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.zoomToSelection', label: 'Zoom to Arrangement Selection', category: 'Arrangement', defaultBinding: { key: 'z', shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.group', label: 'Group Tracks', category: 'Arrangement', defaultBinding: { key: 'g', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.ungroup', label: 'Ungroup Tracks', category: 'Arrangement', defaultBinding: { key: 'g', ctrl: true, shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.duplicate', label: 'Duplicate Clips or Tracks', category: 'Arrangement', defaultBinding: { key: 'd', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.nudgeLeft', label: 'Nudge Clips Left', category: 'Arrangement', defaultBinding: { key: 'ArrowLeft' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.nudgeRight', label: 'Nudge Clips Right', category: 'Arrangement', defaultBinding: { key: 'ArrowRight' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.nudgeLeftFine', label: 'Fine Nudge Clips Left', category: 'Arrangement', defaultBinding: { key: 'ArrowLeft', shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.nudgeRightFine', label: 'Fine Nudge Clips Right', category: 'Arrangement', defaultBinding: { key: 'ArrowRight', shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.split', label: 'Split Clips at Edit Point', category: 'Arrangement', defaultBinding: { key: 's' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.tools', label: 'Tools of the Selected Clip, Note or Track', category: 'Arrangement', defaultBinding: { key: 'ContextMenu' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.compare', label: 'Hear the Song to Compare With, or Your Own', category: 'Arrangement', defaultBinding: { key: 'c' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.nextTake', label: 'Hear the Next Take', category: 'Arrangement', defaultBinding: { key: '.' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.previousTake', label: 'Hear the Take Before', category: 'Arrangement', defaultBinding: { key: ',' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.toggleRipple', label: 'Toggle Ripple Mode', category: 'Arrangement', defaultBinding: { key: 'r' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.escape', label: 'Clear Arrangement Selection', category: 'Arrangement', defaultBinding: { key: 'Escape' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.openPianoRoll', label: 'Go Inside the Selected Clip', category: 'Arrangement', defaultBinding: { key: 'Enter' }, scope: 'surface', surface: 'arrangement' },
    ...Array.from({ length: 9 }, (_, index): KeybindingAction => ({
        id: `mode.${index + 1}`,
        label: `Switch to Mode ${index + 1}`,
        category: 'Modes',
        defaultBinding: { key: String(index + 1) },
        scope: 'global',
    })),

    // The rebuilt timeline's own actions (Waves 3-4). Every entry below is
    // REGISTERED by the timeline's binding sets at runtime; the
    // catalogue exists so all of them are visible, rebindable and conflict-
    // checked in Settings -> Keybindings instead of being invisible surface
    // trivia. `keybindingsCatalogue.test.ts` fails if a registered id is missing.

    // Arrangement - editing and navigation
    { id: 'arrangement.enter', label: 'Go Inside the Selected Clip or Group, or Out', category: 'Arrangement', defaultBinding: { key: 'e' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.exit', label: 'Leave the Clip, or the Timeline', category: 'Arrangement', defaultBinding: { key: 'q' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.selectAll', label: 'Select All Clips', category: 'Arrangement', defaultBinding: { key: 'a', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.muteClips', label: 'Mute Selected Clips', category: 'Arrangement', defaultBinding: { key: '0' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.insertTime', label: 'Make Room', category: 'Arrangement', defaultBinding: { key: 'e', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.deleteTime', label: 'Take Time Out', category: 'Arrangement', defaultBinding: { key: 'Backspace', ctrl: true, shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.moveTrackUp', label: 'Move Track Up', category: 'Arrangement', defaultBinding: { key: 'ArrowUp' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.moveTrackDown', label: 'Move Track Down', category: 'Arrangement', defaultBinding: { key: 'ArrowDown' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.nudgeBarLeft', label: 'Nudge Clips One Bar Left', category: 'Arrangement', defaultBinding: { key: 'ArrowLeft', alt: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.nudgeBarRight', label: 'Nudge Clips One Bar Right', category: 'Arrangement', defaultBinding: { key: 'ArrowRight', alt: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.selectSpatialLeft', label: 'Extend Clip Selection Left', category: 'Arrangement', defaultBinding: { key: 'ArrowLeft', ctrl: true, alt: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.selectSpatialRight', label: 'Extend Clip Selection Right', category: 'Arrangement', defaultBinding: { key: 'ArrowRight', ctrl: true, alt: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.selectSpatialUp', label: 'Extend Clip Selection Up', category: 'Arrangement', defaultBinding: { key: 'ArrowUp', ctrl: true, alt: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.selectSpatialDown', label: 'Extend Clip Selection Down', category: 'Arrangement', defaultBinding: { key: 'ArrowDown', ctrl: true, alt: true }, scope: 'surface', surface: 'arrangement' },

    // Arrangement - transport, loop/punch and markers
    { id: 'arrangement.playFromSelection', label: 'Play From Selection', category: 'Arrangement Transport', defaultBinding: { key: ' ', shift: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.loop', label: 'Loop What Was Played or Chosen', category: 'Arrangement Transport', defaultBinding: { key: 'l' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.loopIn', label: 'Set Loop In', category: 'Arrangement Transport', defaultBinding: { key: 'i' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.loopOut', label: 'Set Loop Out', category: 'Arrangement Transport', defaultBinding: { key: 'o' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.punch', label: 'Toggle Punch Recording', category: 'Arrangement Transport', defaultBinding: { key: 'p' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.metronome', label: 'Toggle Metronome', category: 'Arrangement Transport', defaultBinding: { key: 'm' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.addMarker', label: 'Name a Section or Add a Marker', category: 'Arrangement Transport', defaultBinding: { key: 'm', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.markerPrevious', label: 'Previous Marker', category: 'Arrangement Transport', defaultBinding: { key: 'ArrowLeft', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.markerNext', label: 'Next Marker', category: 'Arrangement Transport', defaultBinding: { key: 'ArrowRight', ctrl: true }, scope: 'surface', surface: 'arrangement' },

    // Arrangement - the view: zoom, scroll and grid
    { id: 'arrangement.zoomIn', label: 'Zoom In Timeline', category: 'Arrangement View', defaultBinding: { key: '=' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.zoomOut', label: 'Zoom Out Timeline', category: 'Arrangement View', defaultBinding: { key: '-' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.fitSong', label: 'Fit Song to Window', category: 'Arrangement View', defaultBinding: { key: '0', ctrl: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.home', label: 'Go to Song Start', category: 'Arrangement View', defaultBinding: { key: 'Home' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.end', label: 'Go to Song End', category: 'Arrangement View', defaultBinding: { key: 'End' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.follow', label: 'Follow the Playhead', category: 'Arrangement View', defaultBinding: { key: 'f' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.snapToggle', label: 'Toggle Snap', category: 'Arrangement View', defaultBinding: { key: 'g', alt: true }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.gridCoarser', label: 'Coarser Grid', category: 'Arrangement View', defaultBinding: { key: '[' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.gridFiner', label: 'Finer Grid', category: 'Arrangement View', defaultBinding: { key: ']' }, scope: 'surface', surface: 'arrangement' },

    // Arrangement - tools
    { id: 'arrangement.tool.select', label: 'Select Tool', category: 'Arrangement Tools', defaultBinding: { key: 'v' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.tool.draw', label: 'Draw Tool', category: 'Arrangement Tools', defaultBinding: { key: 'b' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.tool.erase', label: 'Erase Tool', category: 'Arrangement Tools', defaultBinding: { key: 'x' }, scope: 'surface', surface: 'arrangement' },
    { id: 'arrangement.tool.knife', label: 'Knife Tool', category: 'Arrangement Tools', defaultBinding: { key: 'k' }, scope: 'surface', surface: 'arrangement' },
    // `arrangement.tool.time` was here. It armed a tool no code path read, had
    // no button, and did nothing when pressed — so it is gone rather than
    // rebound (U11 / HA-13; code-value #8).

    // Inside a clip - its notes
    { id: 'pianoroll.escape', label: 'Let Notes Go, Then Leave the Clip', category: 'Inside a Clip', defaultBinding: { key: 'Escape' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.selectAll', label: 'Select All Notes', category: 'Inside a Clip', defaultBinding: { key: 'a', ctrl: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.cut', label: 'Cut Notes', category: 'Inside a Clip', defaultBinding: { key: 'x', ctrl: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.copy', label: 'Copy Notes', category: 'Inside a Clip', defaultBinding: { key: 'c', ctrl: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.paste', label: 'Paste Notes', category: 'Inside a Clip', defaultBinding: { key: 'v', ctrl: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.delete', label: 'Delete Notes', category: 'Inside a Clip', defaultBinding: { key: 'Delete' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.deleteBackspace', label: 'Delete Notes (Backspace)', category: 'Inside a Clip', defaultBinding: { key: 'Backspace' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.duplicate', label: 'Duplicate Notes', category: 'Inside a Clip', defaultBinding: { key: 'd', ctrl: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.nudgeLeft', label: 'Nudge Notes Left', category: 'Inside a Clip', defaultBinding: { key: 'ArrowLeft' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.nudgeRight', label: 'Nudge Notes Right', category: 'Inside a Clip', defaultBinding: { key: 'ArrowRight' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.nudgeLeftFine', label: 'Fine Nudge Notes Left', category: 'Inside a Clip', defaultBinding: { key: 'ArrowLeft', shift: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.nudgeRightFine', label: 'Fine Nudge Notes Right', category: 'Inside a Clip', defaultBinding: { key: 'ArrowRight', shift: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.transposeUp', label: 'Transpose Notes Up', category: 'Inside a Clip', defaultBinding: { key: 'ArrowUp' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.transposeDown', label: 'Transpose Notes Down', category: 'Inside a Clip', defaultBinding: { key: 'ArrowDown' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.transposeOctaveUp', label: 'Transpose Notes Up an Octave', category: 'Inside a Clip', defaultBinding: { key: 'ArrowUp', alt: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.transposeOctaveDown', label: 'Transpose Notes Down an Octave', category: 'Inside a Clip', defaultBinding: { key: 'ArrowDown', alt: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.velocityUp', label: 'Raise Note Velocity', category: 'Inside a Clip', defaultBinding: { key: 'ArrowUp', ctrl: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.velocityDown', label: 'Lower Note Velocity', category: 'Inside a Clip', defaultBinding: { key: 'ArrowDown', ctrl: true }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.resizeShorter', label: 'Shorten Notes', category: 'Inside a Clip', defaultBinding: { key: ',' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.resizeLonger', label: 'Lengthen Notes', category: 'Inside a Clip', defaultBinding: { key: '.' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.quantize', label: 'Quantize Notes', category: 'Inside a Clip', defaultBinding: { key: 'q', ctrl: true }, scope: 'surface', surface: 'pianoroll' },

    { id: 'pianoroll.chord', label: 'Build a Chord on Notes', category: 'Inside a Clip', defaultBinding: { key: 'c' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.chop', label: 'Chop Notes Along the Grid', category: 'Inside a Clip', defaultBinding: { key: 'u' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.join', label: 'Join Notes', category: 'Inside a Clip', defaultBinding: { key: 'j' }, scope: 'surface', surface: 'pianoroll' },
    { id: 'pianoroll.ghosts', label: 'Show Notes of Other Tracks', category: 'Inside a Clip', defaultBinding: { key: 'v', alt: true }, scope: 'surface', surface: 'pianoroll' },

    // Inside a clip the tools are the timeline's. Step entry is left by its own Escape.
    { id: 'pianoroll.tool.step', label: 'Step Entry Tool', category: 'Inside a Clip', defaultBinding: { key: 't' }, scope: 'surface', surface: 'pianoroll', mode: 'edit' },

    // Inside a clip - step entry keybed (live only while step entry is ON)
    { id: 'pianoroll.step.a', label: 'Step Entry C (A)', category: 'Step Entry', defaultBinding: { key: 'a' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.w', label: 'Step Entry C# (W)', category: 'Step Entry', defaultBinding: { key: 'w' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.s', label: 'Step Entry D (S)', category: 'Step Entry', defaultBinding: { key: 's' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.e', label: 'Step Entry D# (E)', category: 'Step Entry', defaultBinding: { key: 'e' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.d', label: 'Step Entry E (D)', category: 'Step Entry', defaultBinding: { key: 'd' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.f', label: 'Step Entry F (F)', category: 'Step Entry', defaultBinding: { key: 'f' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.t', label: 'Step Entry F# (T)', category: 'Step Entry', defaultBinding: { key: 't' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.g', label: 'Step Entry G (G)', category: 'Step Entry', defaultBinding: { key: 'g' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.y', label: 'Step Entry G# (Y)', category: 'Step Entry', defaultBinding: { key: 'y' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.h', label: 'Step Entry A (H)', category: 'Step Entry', defaultBinding: { key: 'h' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.u', label: 'Step Entry A# (U)', category: 'Step Entry', defaultBinding: { key: 'u' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.j', label: 'Step Entry B (J)', category: 'Step Entry', defaultBinding: { key: 'j' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.advance', label: 'Step Entry: Rest and Advance', category: 'Step Entry', defaultBinding: { key: ' ' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.retreat', label: 'Step Entry: Step Back', category: 'Step Entry', defaultBinding: { key: 'Backspace' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.octaveDown', label: 'Step Entry: Octave Down', category: 'Step Entry', defaultBinding: { key: 'z' }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
    { id: 'pianoroll.step.octaveUp', label: 'Step Entry: Octave Up', category: 'Step Entry', defaultBinding: { key: 'z', shift: true }, scope: 'surface', surface: 'pianoroll', mode: 'step' },
];

// ============================================================================
// Helpers
// ============================================================================

export function keyComboToString(combo: KeyCombo): string {
    const parts: string[] = [];

    if (combo.ctrl) parts.push('Ctrl');
    if (combo.meta) parts.push('Cmd');
    if (combo.alt) parts.push('Alt');
    if (combo.shift) parts.push('Shift');

    // Format the key nicely
    let keyDisplay = combo.key;
    if (combo.key === ' ') keyDisplay = 'Space';
    else if (combo.key === 'Delete') keyDisplay = 'Del';
    else if (combo.key === 'Backspace') keyDisplay = 'Backspace';
    else if (combo.key === 'Escape') keyDisplay = 'Esc';
    // Arrow keys are spelled out rather than drawn as glyphs: a keycap is read
    // aloud as often as it is looked at, and "Left" survives a screen reader.
    else if (combo.key.startsWith('Arrow')) keyDisplay = combo.key.slice('Arrow'.length);
    else if (combo.key.length === 1) keyDisplay = combo.key.toUpperCase();

    parts.push(keyDisplay);

    return parts.join('+');
}

/** The key a person has for an action now, not the one it came with. */
export function keysOf(actionId: string): string | undefined {
    const combo = useKeybindingsStore.getState().getBinding(actionId);
    return combo ? keyComboToString(combo) : undefined;
}

/** What of a key press says which shortcut it is. */
export type Pressed = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

export function matchesKeyCombo(e: Pressed, combo: KeyCombo): boolean {
    // Check modifiers (convert to boolean to handle undefined)
    const ctrlOrMeta = e.ctrlKey || e.metaKey;
    const wantsCtrlOrMeta = Boolean(combo.ctrl || combo.meta);

    if (wantsCtrlOrMeta !== ctrlOrMeta) return false;
    if (Boolean(combo.shift) !== e.shiftKey) return false;
    if (Boolean(combo.alt) !== e.altKey) return false;

    // Check main key (case-insensitive for letters)
    const comboKey = combo.key.toLowerCase();

    // Option modifies the produced character on macOS (for example Alt+= is ≠),
    // while the physical key code remains stable across keyboard layouts.
    if (combo.alt) {
        const codeForKey: Record<string, string> = { '=': 'Equal', '-': 'Minus', '0': 'Digit0' };
        const expectedCode = codeForKey[comboKey];
        if (expectedCode) return e.code === expectedCode;
    }

    const eventKey = e.key.toLowerCase();

    return eventKey === comboKey;
}

/**
 * Compare two key combos for equality
 */
export function keyComboEquals(a: KeyCombo, b: KeyCombo): boolean {
    return (
        a.key.toLowerCase() === b.key.toLowerCase() &&
        Boolean(a.ctrl || a.meta) === Boolean(b.ctrl || b.meta) &&
        Boolean(a.shift) === Boolean(b.shift) &&
        Boolean(a.alt) === Boolean(b.alt)
    );
}

// ============================================================================
// Store Interface
// ============================================================================

interface KeybindingsStore {
    // Custom bindings override defaults (action id -> KeyCombo)
    customBindings: Record<string, KeyCombo>;

    // Get the current binding for an action (custom or default)
    getBinding: (actionId: string) => KeyCombo | undefined;

    /**
     * Gives one action, or all that are on one key, these keys. Whatever had them
     * there takes the ones that become free, so that nothing is left without.
     */
    setBinding: (actionId: string | readonly string[], combo: KeyCombo) => void;

    /** Back to the keys it came with; what has those now takes its own in turn. */
    resetBinding: (actionId: string) => void;

    // Reset all to defaults
    resetAllBindings: () => void;
}

// ============================================================================
// Whose keys are whose
// ============================================================================

type Bindings = Readonly<Record<string, KeyCombo>>;

/** The keys an action has among these: its own, or the ones it came with. */
export function bindingIn(custom: Bindings, actionId: string): KeyCombo | undefined {
    const own = custom[actionId];
    if (!own) return keybindingActions.find((action) => action.id === actionId)?.defaultBinding;
    if (own.key === UNBOUND_KEY) return undefined;
    if (typeof own.key !== 'string' || own.key === '') {
        console.error(`Invalid keybinding for action "${actionId}": missing or empty key`);
        return undefined;
    }
    return own;
}

/** The letters that lay down notes step by step in a clip: they are played, as an instrument is, and are no shortcuts. */
export const PLAYED = 'Step Entry';

const placeOf = (action: KeybindingAction | undefined) => (action?.scope === 'surface' ? action.surface : 'global');

/** The actions that have these keys where this one would want them: a key may do one thing on a card and another in a clip. */
export function alsoOn(custom: Bindings, actionId: string, combo: KeyCombo): KeybindingAction[] {
    const target = keybindingActions.find((action) => action.id === actionId);
    return keybindingActions.filter((action) => {
        if (action.id === actionId || (action.category === PLAYED) !== (target?.category === PLAYED)) return false;
        // Two different modes on one surface are never live together.
        if (target?.mode && action.mode && target.mode !== action.mode) return false;
        const [here, there] = [placeOf(target), placeOf(action)];
        const binding = here === there || here === 'global' || there === 'global' ? bindingIn(custom, action.id) : undefined;
        return binding !== undefined && keyComboEquals(binding, combo);
    });
}

/** These bindings, with the keys given to these actions and theirs to the ones that had them. */
function withKeys(custom: Bindings, ids: readonly string[], combo: KeyCombo): Record<string, KeyCombo> {
    const next = { ...custom };
    const giveUp = new Map<string, KeyCombo | undefined>();
    for (const id of ids) {
        for (const other of alsoOn(custom, id, combo)) {
            if (!ids.includes(other.id) && !giveUp.has(other.id)) giveUp.set(other.id, bindingIn(custom, id));
        }
    }
    for (const id of giveUp.keys()) next[id] = { key: UNBOUND_KEY };
    for (const id of ids) next[id] = combo;
    for (const [id, free] of giveUp) {
        // What is at hand everywhere gives way where its keys do something else, as `T` does inside a clip.
        const place = placeOf(keybindingActions.find((action) => action.id === id));
        if (free && !alsoOn(next, id, free).some((action) => placeOf(action) === place)) next[id] = free;
    }
    // Back on the keys it came with, it is no change any more.
    for (const id of [...ids, ...giveUp.keys()]) {
        const came = keybindingActions.find((action) => action.id === id)?.defaultBinding;
        if (came && keyComboEquals(came, next[id]!)) delete next[id];
    }
    return next;
}

// ============================================================================
// Store Implementation
// ============================================================================

// Custom storage with validation
const validatedStorage = {
    getItem: (name: string) => {
        try {
            const item = localStorage.getItem(name);
            if (!item) return null;

            const parsed = JSON.parse(item);
            if (!parsed || typeof parsed !== 'object') return null;

            // Validate customBindings structure
            if (parsed.state?.customBindings) {
                const bindings = parsed.state.customBindings;
                if (typeof bindings !== 'object' || Array.isArray(bindings)) {
                    parsed.state.customBindings = {};
                } else {
                    // Validate each binding has required 'key' property
                    // Collect invalid keys first, then delete in separate pass to avoid mutation during iteration
                    const invalidKeys: string[] = [];
                    for (const [actionId, combo] of Object.entries(bindings)) {
                        if (!combo || typeof combo !== 'object' || typeof (combo as KeyCombo).key !== 'string') {
                            invalidKeys.push(actionId);
                        }
                        // Note: UNBOUND_KEY sentinel is valid and passes validation
                    }
                    for (const key of invalidKeys) {
                        delete bindings[key];
                    }
                }
            }

            return parsed;
        } catch {
            // On any error, return null to use default state
            return null;
        }
    },
    setItem: (name: string, value: { state: KeybindingsStore }): void => {
        try {
            localStorage.setItem(name, JSON.stringify(value));
        } catch {
            // Ignore storage errors (quota exceeded, etc.)
        }
    },
    removeItem: (name: string): void => {
        try {
            localStorage.removeItem(name);
        } catch {
            // Ignore errors
        }
    },
};

export const useKeybindingsStore = create<KeybindingsStore>()(
    persist(
        (set, get) => ({
            customBindings: {},

            getBinding: (actionId: string) => bindingIn(get().customBindings, actionId),

            setBinding: (actionId, combo) => set(({ customBindings }) => ({
                customBindings: withKeys(customBindings, typeof actionId === 'string' ? [actionId] : actionId, combo),
            })),

            resetBinding: (actionId) => set(({ customBindings }) => {
                const came = keybindingActions.find((action) => action.id === actionId)?.defaultBinding;
                if (came) return { customBindings: withKeys(customBindings, [actionId], came) };
                const { [actionId]: _, ...rest } = customBindings;
                return { customBindings: rest };
            }),

            resetAllBindings: () => {
                set({ customBindings: {} });
            },
        }),
        {
            name: 'openjammer-keybindings',
            storage: validatedStorage,
        }
    )
);
