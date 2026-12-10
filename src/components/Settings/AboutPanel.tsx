import { useEffect, useState } from 'react';
import { Button, Chip } from '@openjammer/oj-ui';
import { isCoreMode } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { coreAboutLines, countKinds } from '../../core/coreHealth';
import './SettingsPanel.css';

/** On the core: which engine plays, and the kinds it offers (G5). */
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
                    <span className="oj-set-row__label">Kinds</span>
                    <span className="oj-set-row__desc" title="The building blocks you can add to the canvas.">
                        {lines.kinds ?? '—'}
                    </span>
                </div>
            </div>
        </section>
    );
}

/**
 * Settings -> About. Version, what this thing is, the local-only diagnostics
 * path, and the source. Built from the shared `.oj-set-*` row vocabulary.
 */
export function AboutPanel() {
    const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev';

    // Opens the IssueReporter, which assembles a LOCAL diagnostic bundle (the
    // DevLog tail + "copy diagnostics" + "reveal log file"). Nothing is uploaded.
    const reportProblem = () => window.dispatchEvent(new CustomEvent('openjammer:report-issue'));

    return (
        <div className="oj-set">
            <section className="oj-set-section">
                <h3 className="oj-set-section__title">OpenJammer</h3>
                <p className="oj-about__lede">
                    A node-driven instrument for live performance — you patch it while it is
                    sounding, and it never stops to think.
                </p>
                <div className="oj-set-actions">
                    <Chip title="Application version">v{version}</Chip>
                    <Chip title="Software licence">AGPL-3.0</Chip>
                </div>
            </section>

            {isCoreMode() && <CoreEngineSection />}

            <section className="oj-set-section">
                <h3 className="oj-set-section__title">Diagnostics</h3>
                <div className="oj-set-row">
                    <div className="oj-set-row__text">
                        <span className="oj-set-row__label">Report a problem</span>
                        <span className="oj-set-row__desc">
                            Opens a local diagnostics bundle you can copy to the clipboard, or
                            reveal as an on-device log file. Nothing is ever uploaded.
                        </span>
                    </div>
                    <div className="oj-set-row__control">
                        <Button onClick={reportProblem}>Report a problem…</Button>
                    </div>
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
