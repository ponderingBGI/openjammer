/**
 * Diagnostic snapshot + GitHub issue-report builder for the one-click reporter (L5).
 *
 * Two halves:
 *   • {@link gatherDiagnostics} captures a fail-CLOSED ALLOWLIST of known-safe
 *     environment facts — version, channel, executor, isolation, platform, UA —
 *     for Audio health and the AI agent.
 *   • {@link buildIssueReport} (PURE) puts the title, the person's words and
 *     the parts they kept (`reportParts.ts`) into one markdown body and a
 *     pre-filled `issues/new` URL. Every line is cleaned
 *     ({@link cleanReportText}).
 *
 * The caller (the IssueReporter modal) shows the user the exact body before
 * anything is sent — nothing is transmitted automatically.
 */

import { cleanReportText, type KnownPrivate, type ReportPart } from './reportParts';

/** The canonical issues repo (mirrors package.json `repository`). */
const ISSUES_REPO = 'PonderingBGI/openjammer';

/**
 * The longest `issues/new` link sent. GitHub refuses links much longer than
 * 8 KB; a longer report goes by the clipboard instead.
 */
export const MAX_ISSUE_URL = 8000;

/** The body of the issue opened when the report is too long for its link. */
export const PASTE_BODY = '_Paste the report here._';

/** The fail-closed allowlist of environment facts attached to a report. */
export interface DiagnosticSnapshot {
    /** App version (release SSOT, inlined as `__APP_VERSION__`). */
    version: string;
    /** Release channel derived from the build flags. */
    channel: 'dev' | 'canary' | 'stable';
    /** What `VITE_OJ_EXECUTOR` says, or `(auto)`. It chooses nothing. */
    executor: string;
    /** Whether the page is cross-origin isolated (SharedArrayBuffer fast path). */
    crossOriginIsolated: boolean;
    /** `navigator.platform` (coarse OS family, e.g. `Win32`, `MacIntel`). */
    platform: string;
    /** `navigator.userAgent` (browser/version — no app secrets). */
    userAgent: string;
}

/** Capture the allowlisted environment snapshot (safe to attach to a report). */
export function gatherDiagnostics(): DiagnosticSnapshot {
    const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev';
    const canary =
        import.meta.env.VITE_OJ_CANARY === 'true' || import.meta.env.VITE_OJ_CANARY === '1';
    const channel: DiagnosticSnapshot['channel'] = import.meta.env.DEV
        ? 'dev'
        : canary
          ? 'canary'
          : 'stable';
    const coi = typeof globalThis.crossOriginIsolated === 'boolean' ? globalThis.crossOriginIsolated : false;
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    return {
        version,
        channel,
        executor: import.meta.env.VITE_OJ_EXECUTOR ?? '(auto)',
        crossOriginIsolated: coi,
        platform: nav?.platform ?? 'unknown',
        userAgent: nav?.userAgent ?? 'unknown',
    };
}

export interface IssueReportInput {
    /** Issue title (cleaned too). */
    title: string;
    /** The person's own words (cleaned too). */
    whatHappened: string;
    /** The parts the person kept, in order. */
    parts: readonly ReportPart[];
    /** What must not reach the report (the patch's path and name). */
    known?: KnownPrivate;
}

/** The longest title sent; GitHub keeps 256 characters of a title. */
export const MAX_TITLE = 256;

export interface IssueReport {
    /** Cleaned title. */
    title: string;
    /** The whole body: what the preview shows, Copy copies and Send sends. */
    body: string;
    /**
     * The `issues/new` link Send opens: with the whole body, or, when that is
     * longer than {@link MAX_ISSUE_URL}, with {@link PASTE_BODY} for the body
     * Send puts on the clipboard.
     */
    url: string;
    /** True when the body is too long for the link and goes by the clipboard. */
    long: boolean;
}

/** The first `units` UTF-16 units of `text`, never ending inside a character (an emoji's surrogate pair). */
function cutWhole(text: string, units: number): string {
    const cut = text.slice(0, units);
    return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * Build the issue body and its `issues/new` link. PURE: all inputs are passed
 * in (no globals), so it is fully unit-testable.
 */
export function buildIssueReport(input: IssueReportInput): IssueReport {
    const cleanTitle = cleanReportText(input.title.trim() || 'OpenJammer issue report', input.known);
    const title = cleanTitle.length > MAX_TITLE ? `${cutWhole(cleanTitle, MAX_TITLE - 1)}…` : cleanTitle;
    const what = cleanReportText(input.whatHappened.trim() || '_(describe what happened and the steps to reproduce)_', input.known);
    const body = [
        '## What happened',
        what,
        '',
        ...input.parts.flatMap((part) => [`## ${part.name}`, ...part.lines, '']),
        '<sub>From OpenJammer’s reporter. Home paths start at ~; keys, tokens and LAN addresses are left out.</sub>',
    ].join('\n');
    const full = githubIssueUrl(title, body);
    const long = full.length > MAX_ISSUE_URL;
    return { title, body, url: long ? githubIssueUrl(title, PASTE_BODY) : full, long };
}

/** Build a pre-filled GitHub `issues/new` URL with the given title + body. */
export function githubIssueUrl(title: string, body: string): string {
    const params = new URLSearchParams({ title, body });
    return `https://github.com/${ISSUES_REPO}/issues/new?${params.toString()}`;
}
