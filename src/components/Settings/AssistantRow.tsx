/** Settings, the assistant: who it is, and right under it, once it is pressed, what it runs on and how far it may reach. */

import { useEffect, useId, useState } from 'react';
import { Button, IconChevronDown } from '@openjammer/oj-ui';
import { SERVICE_NAMES, useAccount } from '../../ai/ask/account';
import { HINTS } from '../../hints';
import { Who } from '../Ask/Who';
import { RowLabel } from './RowLabel';
import { useSettingsPanel } from './settingsOpen';

export function AssistantRow() {
    const account = useAccount((state) => state.account);
    const [open, setOpen] = useState(false);
    const body = useId();
    // Asked for by name, it is open already.
    const asked = useSettingsPanel((state) => state.asked);
    useEffect(() => { if (asked?.part === 'assistant') setOpen(true); }, [asked]);
    return (
        <div className="oj-set">
            <div className="oj-set-row">
                <div className="oj-set-row__text">
                    <RowLabel words={HINTS.setAssistant}>Assistant</RowLabel>
                </div>
                <div className="oj-set-row__control">
                    <Button aria-expanded={open} aria-controls={body} className={`oj-set-opens${open ? ' is-open' : ''}`} onClick={() => setOpen(!open)}>
                        {account ? SERVICE_NAMES[account.service] : 'Choose'}
                        <IconChevronDown size={13} aria-hidden="true" />
                    </Button>
                </div>
            </div>
            {open && <div id={body}><Who inside onDone={() => {}} /></div>}
        </div>
    );
}
