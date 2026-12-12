import type { Story } from '@ladle/react';
import { StatusPill } from './StatusPill';

export default { title: 'Primitives/StatusPill' };

const columnStyle = {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 'var(--space-sm)',
    fontFamily: 'var(--font-sans)',
    fontSize: 'var(--text-sm)',
    color: 'var(--text-primary)',
} as const;

export const Statuses: Story = () => (
    <div style={columnStyle}>
        {/* The label is the signal; the tint only says how to read it. */}
        <StatusPill status="ok">Engine running</StatusPill>
        <StatusPill status="warn">Buffer underrun risk</StatusPill>
        <StatusPill status="bad">Device disconnected</StatusPill>
        <StatusPill status="idle">Standby</StatusPill>
        <StatusPill status="info">Stream connected</StatusPill>
    </div>
);
