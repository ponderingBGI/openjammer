/**
 * What a card is called, changed where it stands: a double click on it, or a
 * key for the card that is chosen. With no name left it is called what it is
 * by itself again.
 */

import { useState } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { renameCard } from '../../core/names';
import { HINTS } from '../../hints';
import { keysOf } from '../../store/keybindingsStore';
import { NameField } from './NameField';
import { nameCard, useNaming } from './naming';

export function CardTitle({ nodeId, name }: { nodeId: string; name: string }) {
    const naming = useNaming((state) => state.nodeId === nodeId);
    /** The name it was just given, until the engine has it. */
    const [given, setGiven] = useState('');
    const give = (next: string) => {
        nameCard(null);
        setGiven(next);
        void renameCard(nodeId, next).finally(() => setGiven(''));
    };
    if (naming) return <NameField name={name} onName={give} onLeave={() => nameCard(null)} />;
    return (
        <Hint {...HINTS.cardName} keys={keysOf('canvas.renameNode')} describe={false}>
            <span className="name-field" onDoubleClick={(event) => { event.stopPropagation(); nameCard(nodeId); }}>{given || name}</span>
        </Hint>
    );
}
