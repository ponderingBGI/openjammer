/**
 * Copy a text, and confirm it in place: the button itself turns to a check and
 * "Copied" for a moment. No toast, no sentence: the control is the answer.
 */

import { useEffect, useRef, useState } from 'react';
import { Button, IconCheck, type ButtonVariant } from '@openjammer/oj-ui';

const CopyGlyph = () => (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <rect x="5.2" y="5.2" width="8.6" height="8.6" rx="1.6" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M10.8 3.2V2.8A1.6 1.6 0 0 0 9.2 1.2H3.2a1.6 1.6 0 0 0-1.6 1.6v6a1.6 1.6 0 0 0 1.6 1.6h.4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
);

/** How long "Copied" stays. */
const CONFIRM_MS = 1500;

export function CopyButton({ text, variant = 'secondary', label = 'Copy' }: { text: string; variant?: ButtonVariant; label?: string }) {
    const [copied, setCopied] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => {
        if (timer.current) clearTimeout(timer.current);
    }, []);

    return (
        <Button
            variant={variant}
            className={`collab-copy${copied ? ' is-copied' : ''}`}
            onClick={async () => {
                try {
                    await navigator.clipboard.writeText(text);
                    setCopied(true);
                    if (timer.current) clearTimeout(timer.current);
                    timer.current = setTimeout(() => setCopied(false), CONFIRM_MS);
                } catch {
                    /* the clipboard may be closed to this page: the text can still be selected */
                }
            }}
        >
            {copied ? <IconCheck size={14} /> : <CopyGlyph />}
            <span>{copied ? 'Copied' : label}</span>
        </Button>
    );
}
