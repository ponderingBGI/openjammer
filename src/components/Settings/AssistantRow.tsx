/** Settings, the assistant: who it is, and the way to choose another or how far it may reach. */

import { Button } from '@openjammer/oj-ui';
import { SERVICE_NAMES, useAccount } from '../../ai/ask/account';
import { HINTS } from '../../hints';
import { openAsk } from '../Ask/openAsk';
import { RowLabel } from './RowLabel';

export function AssistantRow() {
    const account = useAccount((state) => state.account);
    return (
        <div className="oj-set">
            <div className="oj-set-row">
                <div className="oj-set-row__text">
                    <RowLabel words={HINTS.setAssistant}>Assistant</RowLabel>
                </div>
                <div className="oj-set-row__control">
                    <Button onClick={() => openAsk({ who: true })}>{account ? SERVICE_NAMES[account.service] : 'Choose'}</Button>
                </div>
            </div>
        </div>
    );
}
