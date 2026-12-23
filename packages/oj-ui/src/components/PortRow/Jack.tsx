import { Port, type PortProps } from '../Port/Port';
import { useNodeRest } from '../NodeShell/nodeRest';
import './Jack.css';

/**
 * The socket of a control, right where the control is: under a dial, or before
 * the name of a row. So a card says each of its inputs once. On a resting card
 * it waits, unless a cable of its own goes to it.
 */
export function Jack({ className, ...port }: Omit<PortProps, 'direction'>) {
    const id = (port as { 'data-port-id'?: string })['data-port-id'] ?? '';
    const { tucked, goesIn, aimed } = useNodeRest();
    const waits = tucked?.(id) ?? false;
    return (
        <span className={['oj-jack', waits && 'is-tucked', className].filter(Boolean).join(' ')}>
            <Port direction="input" data-goes-in={goesIn?.(id)} data-port-aimed={aimed?.(id) || undefined} {...port} />
        </span>
    );
}
