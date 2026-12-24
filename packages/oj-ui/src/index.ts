/**
 * @openjammer/oj-ui — OpenJammer's presentational component library.
 *
 * Theme-agnostic React primitives that read ONLY the semantic design-token CSS
 * variables (see @openjammer/oj-tokens). No imports from the app's stores,
 * audio engine, or WASM — these compose upward into the app, Ladle, Figma
 * (Code Connect), and the AI design agent.
 */

// ── Base primitives ────────────────────────────────────────────────────────
export { Button } from './components/Button/Button';
export type { ButtonProps, ButtonVariant } from './components/Button/Button';

export { Input } from './components/Input/Input';
export type { InputProps } from './components/Input/Input';

export { Field } from './components/Field/Field';
export type { FieldProps } from './components/Field/Field';

export { Select } from './components/Select/Select';
export type { SelectProps } from './components/Select/Select';

export { Port } from './components/Port/Port';
export type { PortProps, PortKind, PortDirection } from './components/Port/Port';

export { NodeShell } from './components/NodeShell/NodeShell';
export type { NodeShellProps } from './components/NodeShell/NodeShell';
export { NodeFold } from './components/NodeShell/NodeFold';
export { NodeRestContext, useNodeRest } from './components/NodeShell/nodeRest';
export type { NodeRest } from './components/NodeShell/nodeRest';

// ── Surfaces & feedback ──────────────────────────────────────────────────────
export { Surface } from './components/Surface/Surface';
export type { SurfaceProps, SurfaceElevation, SurfaceRadius } from './components/Surface/Surface';

export { Callout } from './components/Callout/Callout';
export type { CalloutProps, CalloutVariant } from './components/Callout/Callout';

export { Chip } from './components/Chip/Chip';
export type { ChipProps, ChipTone } from './components/Chip/Chip';

export { Kbd } from './components/Kbd/Kbd';
export type { KbdProps } from './components/Kbd/Kbd';

export { StatusPill } from './components/StatusPill/StatusPill';
export type { StatusPillProps, StatusPillStatus } from './components/StatusPill/StatusPill';

export { Spinner } from './components/Spinner/Spinner';
export type { SpinnerProps } from './components/Spinner/Spinner';

export { ProgressBar } from './components/ProgressBar/ProgressBar';
export type { ProgressBarProps, ProgressBarTone } from './components/ProgressBar/ProgressBar';

// ── Hover explanations ─────────────────────────────────────────────────────
export { Hint } from './components/Hint/Hint';
export type { HintProps } from './components/Hint/Hint';
export { HintLayer } from './components/Hint/HintLayer';
export {
    useHintState,
    describeHint,
    getHintState,
    setExplainMode,
    enterHint,
    leaveHint,
    dismissHint,
    resetHints,
    HINT_DELAY_MS,
    focusFromKeyboard,
    trackInputModality,
} from './components/Hint/hintStore';
export type { HintEntry, HintTarget } from './components/Hint/hintStore';

// ── Form controls ────────────────────────────────────────────────────────────
export { Textarea } from './components/Textarea/Textarea';
export type { TextareaProps } from './components/Textarea/Textarea';

export { Slider } from './components/Slider/Slider';
export type { SliderProps } from './components/Slider/Slider';

export { Toggle } from './components/Toggle/Toggle';
export type { ToggleProps } from './components/Toggle/Toggle';

export { Knob } from './components/Knob/Knob';
export type { KnobProps } from './components/Knob/Knob';
export type { Swing } from './components/Swing/Swing';
export { knobNorm, knobValue, knobRotation } from './components/Knob/knobMath';

export { SegmentedControl, Tabs } from './components/SegmentedControl/SegmentedControl';
export type {
    SegmentedControlProps,
    SegmentedOption,
    TabsProps,
} from './components/SegmentedControl/SegmentedControl';

// ── Lists ────────────────────────────────────────────────────────────────────
export { List, ListRow } from './components/ListRow/ListRow';
export type { ListProps, ListRowProps } from './components/ListRow/ListRow';

// ── Canvas & misc ────────────────────────────────────────────────────────────
export { Marquee } from './components/Marquee/Marquee';
export type { MarqueeProps } from './components/Marquee/Marquee';

export { OffscreenPointer } from './components/OffscreenPointer/OffscreenPointer';
export type { OffscreenPointerProps } from './components/OffscreenPointer/OffscreenPointer';

export { Swatch } from './components/Swatch/Swatch';
export type { SwatchProps } from './components/Swatch/Swatch';

export { CodeBlock } from './components/CodeBlock/CodeBlock';
export type { CodeBlockProps } from './components/CodeBlock/CodeBlock';

// ── Icons ────────────────────────────────────────────────────────────────────
export {
    IconAsk,
    IconPlus,
    IconBin,
    IconUndo,
    IconClose,
    IconDuplicate,
    IconFolder,
    IconGroup,
    IconKeep,
    IconFold,
    IconLoop,
    IconInside,
    IconKnob,
    IconRestart,
    IconUngroup,
    IconUnplug,
    IconWindow,
    IconAutomation,
    IconSteps,
    IconRecord,
    IconEraser,
    IconMagnetOff,
    IconChop,
    IconChord,
    IconJoin,
    IconOnGrid,
    IconPencil,
    IconRipple,
    IconScissors,
    IconChevronDown,
    IconChevronRight,
    IconMute,
    IconPower,
    IconSpeaker,
    IconDownload,
    IconCompare,
    IconFlatten,
    IconFollowTempo,
    IconOwnSpeed,
    IconTakes,
    IconMaster,
    IconShare,
    IconBolt,
    IconCheck,
    IconWarning,
    IconWindows,
    IconApple,
    IconLinux,
} from './components/Icons/Icons';
export type { IconProps } from './components/Icons/Icons';

// ── Composites ───────────────────────────────────────────────────────────────
export { IconButton } from './components/IconButton/IconButton';
export type { IconButtonProps, IconButtonVariant } from './components/IconButton/IconButton';

export { Modal } from './components/Modal/Modal';
export { useModalOpen } from './components/Modal/modalStore';
export type { ModalProps, ModalAlign, ModalSize } from './components/Modal/Modal';

export { PanelHeader } from './components/PanelHeader/PanelHeader';
export type { PanelHeaderProps } from './components/PanelHeader/PanelHeader';

export { Menu, MenuItem, MenuCategory, MenuSeparator } from './components/Menu/Menu';
export type {
    MenuProps,
    MenuItemProps,
    MenuCategoryProps,
    MenuSeparatorProps,
} from './components/Menu/Menu';

export { PortRow } from './components/PortRow/PortRow';
export type { PortRowProps } from './components/PortRow/PortRow';
export { Jack } from './components/PortRow/Jack';

export { NodeFrame } from './components/NodeFrame/NodeFrame';
export type { NodeFrameProps, NodeFramePosition } from './components/NodeFrame/NodeFrame';

export { EditableLabel } from './components/EditableLabel/EditableLabel';
export type { EditableLabelProps } from './components/EditableLabel/EditableLabel';

export { ValueScrubber } from './components/ValueScrubber/ValueScrubber';
export type { ValueScrubberProps } from './components/ValueScrubber/ValueScrubber';

export { Cable } from './components/Cable/Cable';
export type { CableProps, CableKind } from './components/Cable/Cable';
export type { CableHandle, CableLook } from './components/Cable/cableLook';
export { CableBundle } from './components/Cable/CableBundle';
export type { CableBundleProps, CableBundleWire } from './components/Cable/CableBundle';
export { bundleGeometry, cableAlong, cableHang, cablePath, cablePoint, sameWay, smoothPath } from './components/Cable/cablePath';
export type { CableHang, CablePoint } from './components/Cable/cablePath';

export { Waveform } from './components/Waveform/Waveform';
export type { WaveformProps } from './components/Waveform/Waveform';

export { WaveformView } from './components/WaveformView/WaveformView';
export type { WaveformViewProps } from './components/WaveformView/WaveformView';

export { WaveformCanvas } from './components/WaveformCanvas/WaveformCanvas';
export type { WaveformCanvasProps } from './components/WaveformCanvas/WaveformCanvas';

export { LaneButton } from './components/LaneButton/LaneButton';
export type { LaneButtonProps, LaneButtonTone } from './components/LaneButton/LaneButton';

export { TimeRuler } from './components/TimeRuler/TimeRuler';
export type { TimeRulerMark, TimeRulerProps } from './components/TimeRuler/TimeRuler';

export { DeviceSelect } from './components/DeviceSelect/DeviceSelect';
export type { DeviceSelectProps, DeviceSelectItem } from './components/DeviceSelect/DeviceSelect';

export { KeyTile } from './components/KeyTile/KeyTile';
export type { KeyTileProps, KeyTileVariant } from './components/KeyTile/KeyTile';

export { Meter } from './components/Meter/Meter';
export type { MeterProps, MeterHandle } from './components/Meter/Meter';

export { TransportPill } from './components/TransportPill/TransportPill';
export { TRANSPORT_HINTS, type TransportHints } from './components/TransportPill/transportHints';
export type {
    TransportPillProps,
    TransportRecord,
    TransportPosition,
    TransportInTime,
    TransportTempo,
    TransportLoop,
    TransportMetronome,
} from './components/TransportPill/TransportPill';

export { Banner } from './components/Banner/Banner';
export type { BannerProps, BannerTone } from './components/Banner/Banner';
export { ParamRow } from './components/ParamRow/ParamRow';
export type { ParamRowProps } from './components/ParamRow/ParamRow';
