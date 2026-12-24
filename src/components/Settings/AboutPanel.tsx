/**
 * Settings, the last lines: the app's Rust in the desktop app, a problem
 * report that stays on this computer, the source and its licence.
 */

import { useState } from 'react';
import { Button } from '@openjammer/oj-ui';
import { tauriBridge } from '../../core/desktopBridge';
import { HINTS } from '../../hints';
import { CoreRustRow } from './CoreRustRow';

const SOURCE = 'https://github.com/ponderingBGI/openjammer';

export function AboutPanel() {
    // Rust for the assistant's Rust nodes: the desktop app only.
    const [bridge] = useState(() => tauriBridge());
    // The reporter puts a bundle together on this computer. Nothing is uploaded.
    const reportProblem = () => window.dispatchEvent(new CustomEvent('openjammer:report-issue'));

    return (
        <div className="oj-set">
            {bridge && <CoreRustRow bridge={bridge} />}
            <div className="oj-about">
                <Button variant="link" hint={HINTS.setReport} onClick={reportProblem}>Report a problem</Button>
                <a href={SOURCE} target="_blank" rel="noopener noreferrer">Source</a>
                <a href={`${SOURCE}/releases`} target="_blank" rel="noopener noreferrer">Releases</a>
                <a href={`${SOURCE}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer">AGPL-3.0</a>
            </div>
        </div>
    );
}
