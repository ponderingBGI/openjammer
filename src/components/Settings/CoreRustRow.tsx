/**
 * Settings → About → Engine, in the desktop app: the Rust compiler for nodes
 * the assistant writes in Rust. One row, one state pill, one action:
 *
 * - absent or failed: Install (the person's own install, `installRustFromSettings`:
 *   the app's dialog shows even after an earlier no);
 * - installing: the pill fills as it goes, and Cancel;
 * - installed: its size and Remove (the app asks first).
 *
 * Where the compiler is not fenced in (`confined` false), one more warn pill
 * says so, its words in its hint. Show, don't tell: no sentence on the row.
 */

import { useState, type CSSProperties } from 'react';
import { Button, StatusPill } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { RowLabel } from './RowLabel';
import type { DesktopBridge } from '../../core/desktopBridge';
import { cancelRustInstall, installRustFromSettings, removeRustFromApp, type RustState } from '../../core/desktopEngine';
import { megabytes, useRustState } from '../../core/coreRust';

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Pill({ state }: { state: RustState }) {
    switch (state.state) {
        case 'installed':
            return <StatusPill status="ok" data-rust-state="installed" hint={{ hint: `Rust ${state.version}` }}>Installed</StatusPill>;
        case 'installing': {
            const percent = Math.max(0, Math.min(100, Math.floor(state.fraction * 100)));
            return (
                <StatusPill
                    status="info"
                    className="oj-set-rust__progress"
                    data-rust-state="installing"
                    role="progressbar"
                    aria-label="Installing Rust"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    style={{ '--rust-done': `${percent}%` } as CSSProperties}
                >
                    {percent}%
                </StatusPill>
            );
        }
        case 'failed':
            return <StatusPill status="bad" data-rust-state="failed" hint={{ hint: 'Not installed', explain: state.sentence }}>Failed</StatusPill>;
        default:
            return <StatusPill status="idle" data-rust-state="absent">None</StatusPill>;
    }
}

export function CoreRustRow({ bridge }: { bridge: DesktopBridge }) {
    const state = useRustState(bridge);
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);
    if (!state) return null;

    const act = (run: () => Promise<unknown>) => {
        if (busy) return;
        setBusy(true);
        setRefused(null);
        run().catch((error: unknown) => setRefused(said(error))).finally(() => setBusy(false));
    };
    // A refusal (another copy of the app installs, the dialog is open) is the failed pill until the next try.
    const shown: RustState = refused ? { state: 'failed', sentence: refused, confined: state.confined } : state;

    return (
        <div className="oj-set-row" data-rust-row={shown.state}>
            <div className="oj-set-row__text oj-set-rust__text">
                <RowLabel words={HINTS.setRust}>Rust</RowLabel>
                {!state.confined && <StatusPill status="warn" className="oj-set-rust__unfenced" hint={HINTS.setRustUnfenced} data-rust-unfenced="">Unfenced</StatusPill>}
            </div>
            <div className="oj-set-row__control">
                <Pill state={shown} />
                {state.state === 'installing' ? (
                    <Button hint={HINTS.setRustCancel} disabled={busy} onClick={() => act(() => cancelRustInstall(bridge))}>Cancel</Button>
                ) : state.state === 'installed' ? (
                    <>
                        <span className="oj-set-value" data-rust-size="">{megabytes(state.bytes)}</span>
                        <Button hint={HINTS.setRustRemove} disabled={busy} onClick={() => act(() => removeRustFromApp(bridge))}>Remove</Button>
                    </>
                ) : (
                    <Button hint={HINTS.setRustInstall} disabled={busy} onClick={() => act(() => installRustFromSettings(bridge))}>Install</Button>
                )}
            </div>
        </div>
    );
}
