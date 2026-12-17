import { useEffect, useState } from 'react';
import { Button, Chip } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { RowLabel } from './RowLabel';
import { isCoreMode } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { coreAboutLines, countKinds } from '../../core/coreHealth';
import { tauriBridge } from '../../core/desktopBridge';
import { CoreRustRow } from './CoreRustRow';
import './SettingsPanel.css';

/** On the core: which engine plays, the kinds it offers (G5), and in the desktop app its Rust. */
function CoreEngineSection() {
    const status = useCoreRuntime((s) => s.status);
    const engine = useCoreRuntime((s) => s.engine);
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    // The session replaces its kinds when they are read again: count anew then.
    const [, setRead] = useState(0);
    useEffect(() => {
        if (!session) return undefined;
        const again = () => setRead((n) => n + 1);
        const offKinds = session.on('kinds', again);
        const offLoaded = session.on('loaded', again);
        return () => {
            offKinds();
            offLoaded();
        };
    }, [session]);
    const kinds = session?.kinds ?? null;
    // Rust for the assistant's Rust nodes: the desktop app only.
    const [bridge] = useState(() => tauriBridge());
    const lines = coreAboutLines({ status, engine, kinds: kinds && kinds.size ? countKinds(kinds) : null });
    return (
        <section className="oj-set-section">
            <h3 className="oj-set-section__title">Engine</h3>
            <div className="oj-set-row">
                <div className="oj-set-row__text">
                    <span className="oj-set-row__label">Sound engine</span>
                    <span className="oj-set-row__desc">{lines.engine}.</span>
                </div>
            </div>
            <div className="oj-set-row">
                <div className="oj-set-row__text">
                    <RowLabel words={HINTS.aboutKinds}>Kinds</RowLabel>
                    <span className="oj-set-row__desc">
                        {lines.kinds ?? '—'}
                    </span>
                </div>
            </div>
            {bridge && <CoreRustRow bridge={bridge} />}
        </section>
    );
}

/**
 * Settings -> About. What this thing is, the local-only diagnostics path and
 * the source, from the shared `.oj-set-*` vocabulary. The version sits once,
 * in the dialog header.
 */
export function AboutPanel() {
    // Opens the IssueReporter, which assembles a LOCAL diagnostic bundle (the
    // DevLog tail + "copy diagnostics" + "reveal log file"). Nothing is uploaded.
    const reportProblem = () => window.dispatchEvent(new CustomEvent('openjammer:report-issue'));

    return (
        <div className="oj-set">
            <section className="oj-set-section">
                <h3 className="oj-set-section__title">OpenJammer</h3>
                <p className="oj-about__lede">
                    A node instrument you patch while it plays.
                </p>
                <div className="oj-set-actions">
                    <Chip title="Software licence">AGPL-3.0</Chip>
                </div>
            </section>

            {isCoreMode() && <CoreEngineSection />}

            <section className="oj-set-section">
                <h3 className="oj-set-section__title">Diagnostics</h3>
                <div className="oj-set-actions">
                    <Button hint={HINTS.setReport} onClick={reportProblem}>Report a problem…</Button>
                </div>
            </section>

            <section className="oj-set-section">
                <h3 className="oj-set-section__title">Source</h3>
                <div className="oj-about__links">
                    <a
                        href="https://github.com/ponderingBGI/openjammer"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="oj-about__link"
                    >
                        View on GitHub
                    </a>
                    <a
                        href="https://github.com/ponderingBGI/openjammer/releases"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="oj-about__link"
                    >
                        Releases
                    </a>
                </div>
            </section>
        </div>
    );
}
