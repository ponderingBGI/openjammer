import type { Story } from '@ladle/react';
import { useEffect } from 'react';
import { Hint } from './Hint';
import { HintLayer } from './HintLayer';
import { setExplainMode } from './hintStore';
import { Button } from '../Button/Button';
import { IconButton } from '../IconButton/IconButton';

export default { title: 'Primitives/Hint' };

/** Rest the pointer, or Tab to a control: the short hint and its keys. */
export const States: Story = () => {
    useEffect(() => setExplainMode(false), []);
    return (
        <div style={{ display: 'flex', gap: 'var(--space-sm)', padding: 'var(--space-xl)' }}>
            <IconButton label="Undo" keys="Ctrl+Z" icon="↶" />
            <Button hint={{ hint: 'Share', explain: 'Who is on this patch, and the links that bring someone else in.' }}>Share</Button>
            <Hint hint="Tempo" keys="T">
                <button type="button">120</button>
            </Hint>
            <HintLayer />
        </div>
    );
};
