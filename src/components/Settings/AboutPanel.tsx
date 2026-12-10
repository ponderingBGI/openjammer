import { Button, Chip } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import './SettingsPanel.css';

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
