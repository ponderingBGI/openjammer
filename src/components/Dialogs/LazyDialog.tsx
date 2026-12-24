/**
 * A dialog that loads when first needed (`React.lazy`), held so that a load
 * that fails stays inside the dialog.
 *
 * `Suspense` does not catch a rejected lazy load: the error would climb to the
 * root `AppErrorBoundary` and take the whole studio down for a dialog the
 * person may not even need. Here it stops at the dialog: a sheet with the
 * dialog's own title and Retry, closed like any other dialog. React keeps a
 * rejected lazy for good, so Retry (and the next open after a close) makes a
 * fresh one, which imports again (`retryableLazy`).
 */

import { Component, Suspense, useState, type ReactNode } from 'react';
import { Button, PanelHeader } from '@openjammer/oj-ui';
import { Beside } from '../Beside/Beside';
import { HINTS } from '../../hints';
import type { RetryableLazy } from './retryableLazy';
import './RelinkSamplesDialog.css';

interface HoldProps {
    title: string;
    onRetry: () => void;
    onClose: () => void;
    children: ReactNode;
}

class Hold extends Component<HoldProps, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }

    componentDidCatch(error: unknown): void {
        console.warn('[dialog] did not load', error);
    }

    render() {
        if (!this.state.failed) return this.props.children;
        const { title, onRetry, onClose } = this.props;
        return (
            <Beside label={title} onClose={onClose}>
                <PanelHeader title={title} onClose={onClose} />
                <footer className="relink-dialog-footer">
                    <Button variant="primary" hint={HINTS.dialogRetry} onClick={onRetry}>
                        Retry
                    </Button>
                </footer>
            </Beside>
        );
    }
}

/**
 * Renders `dialog` (made with `retryableLazy`) once loaded; if its load fails,
 * a sheet titled `title` offers Retry, and closing it calls `onClose` (the
 * dialog's own close, so the caller stops rendering it).
 */
export function LazyDialog({ dialog, title, onClose }: { dialog: RetryableLazy; title: string; onClose: () => void }) {
    // The lazy in use, kept in state so that Retry swaps in the fresh one (and remounts the hold).
    const [Dialog, setDialog] = useState(() => dialog.get());
    return (
        <Hold
            key={dialog.attempts()}
            title={title}
            onRetry={() => {
                dialog.renew();
                setDialog(() => dialog.get());
            }}
            onClose={() => {
                dialog.renew();
                onClose();
            }}
        >
            <Suspense fallback={null}>
                <Dialog />
            </Suspense>
        </Hold>
    );
}
