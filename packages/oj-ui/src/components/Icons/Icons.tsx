import type { ReactNode, SVGProps } from 'react';
import './Icons.css';

export interface IconProps extends SVGProps<SVGSVGElement> {
    /** Pixel size of the square glyph. Defaults to 16. */
    size?: number;
    /**
     * Accessible name. When given, the icon is exposed as `role="img"` with a
     * `<title>`; when omitted, the icon is decorative (`aria-hidden`) and the
     * adjacent text/label carries the meaning (Signal-Not-Brand Rule).
     */
    title?: string;
}

/**
 * Shared wrapper for every named icon. Renders a square `<svg>` that inherits
 * the surrounding text color (`currentColor` on stroke/fill), so an icon is
 * never a literal color — it follows the active theme through whatever token
 * colors its parent's text. Handles the decorative-vs-labelled a11y split.
 */
function Icon({ size = 16, title, children, className, ...rest }: IconProps & { children: ReactNode }) {
    const classes = ['oj-icon', className].filter(Boolean).join(' ');
    const a11y = title ? { role: 'img' as const, 'aria-label': title } : { 'aria-hidden': true };

    return (
        <svg
            className={classes}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            {...a11y}
            {...rest}
        >
            {title ? <title>{title}</title> : null}
            {children}
        </svg>
    );
}

/** A close / dismiss cross. */
export function IconClose(props: IconProps) {
    return (
        <Icon {...props}>
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
        </Icon>
    );
}

/** One more. */
export function IconPlus(props: IconProps) {
    return (
        <Icon {...props}>
            <line x1="12" y1="5" x2="12" y2="19" />
            <line x1="5" y1="12" x2="19" y2="12" />
        </Icon>
    );
}

/** Compare: one of two is in front. */
export function IconCompare(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="9" cy="12" r="6.5" fill="currentColor" />
            <path d="M12.5 6.5a6.5 6.5 0 1 1 0 11" />
        </Icon>
    );
}

/** A sound that goes with the beat: its wave between two bar lines, pulled to them. */
export function IconFollowTempo(props: IconProps) {
    return (
        <Icon {...props}>
            <line x1="3" y1="4" x2="3" y2="20" />
            <line x1="21" y1="4" x2="21" y2="20" />
            <polyline points="9 9 6 12 9 15" />
            <polyline points="15 9 18 12 15 15" />
            <line x1="6" y1="12" x2="18" y2="12" />
        </Icon>
    );
}

/** A sound that goes at its own speed, whatever the bars do. */
export function IconOwnSpeed(props: IconProps) {
    return (
        <Icon {...props}>
            <line x1="3" y1="4" x2="3" y2="20" opacity=".45" />
            <line x1="21" y1="4" x2="21" y2="20" opacity=".45" />
            <line x1="8" y1="10" x2="8" y2="14" />
            <line x1="12" y1="7" x2="12" y2="17" />
            <line x1="16" y1="10" x2="16" y2="14" />
        </Icon>
    );
}

/** Takes: one over the other, and what is heard goes from one to the next. */
export function IconTakes(props: IconProps) {
    return (
        <Icon {...props}>
            <polyline points="3 6 10 6 10 18 21 18" />
            <line x1="15" y1="6" x2="21" y2="6" opacity=".45" />
            <line x1="3" y1="18" x2="5" y2="18" opacity=".45" />
        </Icon>
    );
}

/** One out of several: what was chosen of them, in one line. */
export function IconFlatten(props: IconProps) {
    return (
        <Icon {...props}>
            <line x1="3" y1="19" x2="21" y2="19" />
            <path d="M12 4v10M8 10l4 4 4-4" />
        </Icon>
    );
}

/** The master: all that sounds, under one ceiling. */
export function IconMaster(props: IconProps) {
    return (
        <Icon {...props}>
            <line x1="3" y1="4" x2="21" y2="4" />
            <line x1="5" y1="20" x2="5" y2="14" />
            <line x1="10" y1="20" x2="10" y2="9" />
            <line x1="14" y1="20" x2="14" y2="9" />
            <line x1="19" y1="20" x2="19" y2="12" />
        </Icon>
    );
}

/** An effect that several share: their sounds come together in one. */
export function IconShare(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 5h4c4 0 4 7 8 7" />
            <line x1="3" y1="12" x2="15" y2="12" />
            <path d="M3 19h4c4 0 4-7 8-7" />
            <circle cx="18" cy="12" r="3" />
        </Icon>
    );
}

/** Automation: a level that rises and falls along the song, by its points. */
export function IconAutomation(props: IconProps) {
    return (
        <Icon {...props}>
            <polyline points="2 17 8 17 14 7 22 7" />
            <circle cx="8" cy="17" r="2" />
            <circle cx="14" cy="7" r="2" />
        </Icon>
    );
}

/** A line that goes up in steps. */
export function IconSteps(props: IconProps) {
    return (
        <Icon {...props}>
            <polyline points="2 18 8 18 8 12 15 12 15 6 22 6" />
        </Icon>
    );
}

/** Record: the round button of every recorder. */
export function IconRecord(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="12" r="6" fill="currentColor" />
        </Icon>
    );
}

/** Disclosure chevron pointing down (an expanded/expandable region). */
export function IconChevronDown(props: IconProps) {
    return (
        <Icon {...props}>
            <polyline points="6 9 12 15 18 9" />
        </Icon>
    );
}

/** Disclosure chevron pointing right (a collapsed region / forward step). */
export function IconChevronRight(props: IconProps) {
    return (
        <Icon {...props}>
            <polyline points="9 18 15 12 9 6" />
        </Icon>
    );
}

/** A muted speaker — the silenced output state. */
export function IconMute(props: IconProps) {
    return (
        <Icon {...props}>
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <line x1="23" y1="9" x2="17" y2="15" />
            <line x1="17" y1="9" x2="23" y2="15" />
        </Icon>
    );
}

/** A microphone that is open. */
export function IconMic(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0" />
            <line x1="12" y1="18" x2="12" y2="22" />
        </Icon>
    );
}

/** A microphone that is muted. */
export function IconMicOff(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M15 9.3V5a3 3 0 0 0-5.9-.8M9 9v2a3 3 0 0 0 4.6 2.5" />
            <path d="M5 11a7 7 0 0 0 10.7 6M19 11a7 7 0 0 1-.6 2.8" />
            <line x1="12" y1="18" x2="12" y2="22" />
            <line x1="3" y1="3" x2="21" y2="21" />
        </Icon>
    );
}

/** Switched on or off, as on a pedal or an amplifier. */
export function IconPower(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M18.4 6.6a9 9 0 1 1-12.8 0" />
            <line x1="12" y1="2" x2="12" y2="12" />
        </Icon>
    );
}

/** A speaker emitting sound — the live output state. */
export function IconSpeaker(props: IconProps) {
    return (
        <Icon {...props}>
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </Icon>
    );
}

/** A download / save-to-disk arrow into a tray. */
export function IconDownload(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
        </Icon>
    );
}

/** A lightning bolt — the low-latency / fast-path mark. */
export function IconBolt(props: IconProps) {
    return (
        <Icon {...props}>
            <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
        </Icon>
    );
}

/** A check mark — a completed / confirmed state (pair with a label). */
export function IconCheck(props: IconProps) {
    return (
        <Icon {...props}>
            <polyline points="20 6 9 17 4 12" />
        </Icon>
    );
}

/** A warning triangle (pair with a label per Signal-Not-Brand). */
export function IconWarning(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
        </Icon>
    );
}

/** A pencil — drawing. */
export function IconPencil(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 20l1-5L16.5 3.5a2.1 2.1 0 0 1 3 0l1 1a2.1 2.1 0 0 1 0 3L9 19l-5 1Z" />
            <line x1="14" y1="6" x2="18" y2="10" />
        </Icon>
    );
}

/** An eraser. */
export function IconEraser(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M8.5 20 3 14.5 14 3.5l6.5 6.5L10.5 20Z" />
            <line x1="8.5" y1="9" x2="15" y2="15.5" />
            <line x1="10.5" y1="20" x2="21" y2="20" />
        </Icon>
    );
}

/** Scissors — cutting. */
/** Round and round. */
export function IconLoop(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="m17 2 4 4-4 4" />
            <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
            <path d="m7 22-4-4 4-4" />
            <path d="M21 13v1a4 4 0 0 1-4 4H3" />
        </Icon>
    );
}

/** Both sides come together where something was. */
export function IconFold(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M12 3v18" />
            <path d="M2 12h6" />
            <path d="m5 9 3 3-3 3" />
            <path d="M22 12h-6" />
            <path d="m19 9-3 3 3 3" />
        </Icon>
    );
}

export function IconScissors(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="6" cy="6" r="3" />
            <circle cx="6" cy="18" r="3" />
            <line x1="8.5" y1="7.8" x2="20" y2="17" />
            <line x1="8.5" y1="16.2" x2="20" y2="7" />
        </Icon>
    );
}

/** A magnet struck through — nothing snaps. */
export function IconMagnetOff(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 4v8a7 7 0 0 0 14 0V4h-4v8a3 3 0 0 1-6 0V4Z" />
            <line x1="3" y1="21" x2="21" y2="3" />
        </Icon>
    );
}

/** What comes after moves along. */
export function IconRipple(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="3" y="7" width="5" height="10" rx="1" />
            <line x1="12" y1="12" x2="20" y2="12" />
            <polyline points="16 8 20 12 16 16" />
        </Icon>
    );
}

/** Ask: a plucked string. */
export function IconAsk(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M2 12c1.6 0 1.9-2.2 3.2-2.2 1.9 0 2 7.2 4 7.2 2.2 0 2-11 4.2-11 2 0 2 8.2 3.9 8.2 1.4 0 1.7-2.2 4.7-2.2" />
        </Icon>
    );
}

/** Onto the grid: to the line. */
/** One note becomes a chord: three, one over the other. */
export function IconChord(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 6h14" />
            <path d="M5 12h14" />
            <path d="M5 18h14" />
        </Icon>
    );
}
/** How hard notes are played: a stem for each. */
export function IconVelocity(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M5 20v-6" />
            <path d="M12 20V5" />
            <path d="M19 20v-9" />
        </Icon>
    );
}
/** A note that is bent up and stays there. */
export function IconBend(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 18h5c5 0 3-12 8-12h5" />
        </Icon>
    );
}
/** A note that quivers. */
export function IconVibrato(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 12c1.5-6 3-6 4.5 0s3 6 4.5 0 3-6 4.5 0 3 6 4.5 0" />
        </Icon>
    );
}
/** One long note in even pieces. */
export function IconChop(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 12h3" />
            <path d="M10.5 12h3" />
            <path d="M18 12h3" />
            <path d="M8.25 7v10" />
            <path d="M15.75 7v10" />
        </Icon>
    );
}
/** Two ends that come together. */
export function IconJoin(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 12h7" />
            <path d="M7 8.5l3.5 3.5L7 15.5" />
            <path d="M21 12h-7" />
            <path d="M17 8.5L13.5 12l3.5 3.5" />
        </Icon>
    );
}
export function IconOnGrid(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 4v16" />
            <path d="M20 12H9" />
            <path d="M13 8l-4 4 4 4" />
        </Icon>
    );
}

/** Duplicate: a second one behind the first. */
export function IconDuplicate(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="8" y="8" width="13" height="12" rx="3" />
            <path d="M16 4H6a3 3 0 0 0-3 3v8" />
        </Icon>
    );
}

/** Remove: a bin. */
export function IconBin(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 7h16" />
            <path d="M9 7V4h6v3" />
            <path d="M6 7l1 13h10l1-13" />
        </Icon>
    );
}

/** Undo: an arrow that turns back. */
export function IconUndo(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
        </Icon>
    );
}

/** Unplug: a plug pulled out of its socket. */
export function IconUnplug(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M2 12h4" />
            <path d="M6 7.5v9h2.5a4.5 4.5 0 0 0 0-9Z" />
            <line x1="13" y1="9.8" x2="15.5" y2="9.8" />
            <line x1="13" y1="14.2" x2="15.5" y2="14.2" />
            <path d="M19.5 7.5v9" />
            <path d="M19.5 12H22" />
        </Icon>
    );
}

/** Group: two things held by one frame. */
export function IconGroup(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="3" y="3" width="18" height="18" rx="4" />
            <rect x="7" y="7.5" width="5" height="4" rx="1" />
            <rect x="12" y="13" width="5" height="4" rx="1" />
        </Icon>
    );
}

/** A folder. */
export function IconFolder(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 18V7a2 2 0 0 1 2-2h4.2a2 2 0 0 1 1.5.7L12 7.2h7a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        </Icon>
    );
}

/** A list of songs. */
export function IconList(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M4 6.5h16M4 12h10M4 17.5h7M18 11.5v7" />
            <circle cx="16" cy="18.5" r="2" />
        </Icon>
    );
}

/** Those one loves. */
export function IconHeart(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z" />
        </Icon>
    );
}

/** Keep: a mark in a book. */
export function IconKeep(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M6.5 4h11a1 1 0 0 1 1 1v15.5L12 16l-6.5 4.5V5a1 1 0 0 1 1-1z" />
        </Icon>
    );
}

/** Ungroup: two things, and the frame that held them gone. */
export function IconUngroup(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" />
            <rect x="7" y="7" width="5" height="4" rx="1" />
            <rect x="12" y="13.5" width="5" height="4" rx="1" />
        </Icon>
    );
}

/** Go inside: an arrow into a round window. */
export function IconInside(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M20.5 9A9 9 0 1 1 15 3.5" />
            <path d="M21 3l-8.5 8.5" />
            <path d="M12 7v5h5" />
        </Icon>
    );
}

/** A window of its own. */
export function IconWindow(props: IconProps) {
    return (
        <Icon {...props}>
            <rect x="3" y="4.5" width="18" height="15" rx="3" />
            <line x1="3" y1="9.5" x2="21" y2="9.5" />
        </Icon>
    );
}

/** A knob, turned. */
export function IconKnob(props: IconProps) {
    return (
        <Icon {...props}>
            <circle cx="12" cy="13" r="6" />
            <line x1="12" y1="13" x2="15" y2="9.8" />
            <path d="M4.2 17.5A9 9 0 1 1 19.8 17.5" />
        </Icon>
    );
}

/** Start again. */
export function IconRestart(props: IconProps) {
    return (
        <Icon {...props}>
            <path d="M20 12a8 8 0 1 1-2.6-5.9" />
            <polyline points="20.5 3 20.5 7.5 16 7.5" />
        </Icon>
    );
}

/** The Windows platform mark — four pane tiles. */
export function IconWindows(props: IconProps) {
    return (
        <Icon fill="currentColor" stroke="none" {...props}>
            <path d="M3 5.5 10.5 4.4V11.4H3V5.5Z" />
            <path d="M12 4.2 21 3V11.4H12V4.2Z" />
            <path d="M3 12.6H10.5V19.6L3 18.5V12.6Z" />
            <path d="M12 12.6H21V21L12 19.8V12.6Z" />
        </Icon>
    );
}

/** The Apple platform mark. */
export function IconApple(props: IconProps) {
    return (
        <Icon fill="currentColor" stroke="none" {...props}>
            <path d="M16.36 12.78c-.02-2.05 1.67-3.03 1.74-3.08-.95-1.39-2.43-1.58-2.96-1.6-1.26-.13-2.46.74-3.1.74-.64 0-1.62-.72-2.67-.7-1.37.02-2.64.8-3.35 2.03-1.43 2.48-.37 6.15 1.03 8.16.68.98 1.49 2.08 2.55 2.04 1.02-.04 1.41-.66 2.65-.66 1.23 0 1.58.66 2.66.64 1.1-.02 1.8-1 2.47-1.99.78-1.14 1.1-2.24 1.12-2.3-.02-.01-2.15-.83-2.18-3.26Z" />
            <path d="M14.4 6.42c.56-.68.94-1.62.84-2.56-.81.03-1.79.54-2.37 1.22-.52.6-.98 1.56-.86 2.48.9.07 1.83-.46 2.39-1.14Z" />
        </Icon>
    );
}

/** The Linux platform mark (a Tux-style penguin silhouette). */
export function IconLinux(props: IconProps) {
    return (
        <Icon fill="currentColor" stroke="none" {...props}>
            <path d="M12 2c-1.93 0-3 1.66-3 3.6 0 .9.1 1.7.32 2.4-.7.9-1.86 2.4-2.66 4-.7 1.4-1.16 2.7-1.45 3.7-.2.7-.3 1.3-.06 1.8.2.4.6.6 1 .6.2.4.5.8 1 1.05.7.36 1.66.55 2.8.55h.1c1.14 0 2.1-.19 2.8-.55.5-.25.8-.65 1-1.05.4 0 .8-.2 1-.6.24-.5.14-1.1-.06-1.8-.29-1-.75-2.3-1.45-3.7-.8-1.6-1.96-3.1-2.66-4 .22-.7.32-1.5.32-2.4C15 3.66 13.93 2 12 2Z" />
        </Icon>
    );
}
