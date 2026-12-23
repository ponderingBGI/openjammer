/**
 * The one pill on the assistant's message while its `write_node` waits for
 * the app's Rust install: "Rust" and how far, the tint filling as it goes.
 * No dots, no sentence; the hint says what it is.
 */

import type { CSSProperties } from 'react';
import { StatusPill } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useRustWait } from '../../core/rustWait';

export function RustInstallPill() {
    const fraction = useRustWait((state) => state.fraction);
    if (fraction === null) return null;
    const percent = Math.max(0, Math.min(100, Math.floor(fraction * 100)));
    return (
        <StatusPill
            status="info"
            className="command-bar-rust"
            hint={HINTS.rustInstalling}
            role="progressbar"
            aria-label="Installing Rust"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            data-rust-install=""
            style={{ '--rust-done': `${percent}%` } as CSSProperties}
        >
            Rust <span className="command-bar-rust__percent">{percent}%</span>
        </StatusPill>
    );
}
