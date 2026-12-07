import { DeletionDeadlineExceededError } from './deletionDeadline';

export type RecoveryOperation = 'pending-deletion' | 'local-finalization';
export type RecoveryPhase = 'storage' | 'local-finalization' | 'unknown';
export type RecoveryKind = 'timeout' | 'integrity' | 'unknown';

export type RecoveryFailure = {
    operation: RecoveryOperation;
    phase: RecoveryPhase;
    kind: RecoveryKind;
    transient: boolean;
};

export function classifyRecoveryFailure(operation: RecoveryOperation, error: unknown): RecoveryFailure {
    const code = error && typeof error === 'object' && 'code' in error
        ? (error as { code?: unknown }).code : undefined;
    if (operation === 'local-finalization' || code === 'account-deletion-local-finalization-failed') {
        return { operation: 'local-finalization', phase: 'local-finalization', kind: 'integrity', transient: false };
    }
    if (code === 'account-deletion-marker-corrupt' || code === 'browser-storage-error'
        || error instanceof Error && error.name === 'BrowserStorageError') {
        return { operation, phase: 'storage', kind: 'integrity', transient: false };
    }
    if (error instanceof DeletionDeadlineExceededError || error instanceof Error && /TimeoutError$/.test(error.name)) {
        return { operation, phase: 'unknown', kind: 'timeout', transient: true };
    }
    return { operation, phase: 'unknown', kind: 'unknown', transient: false };
}

/** Emits bounded, owner-free diagnostics for durable receipt reconciliation.
 * No external error transport is registered; failures cannot authorize local purge.
 */
export class RecoveryDiagnosticTracker {
    private readonly streaks = new Map<RecoveryOperation, { key: string; count: number }>();

    recordFailure(
        operation: RecoveryOperation,
        error: unknown,
        report: (summary: string) => void,
    ): RecoveryFailure {
        const failure = classifyRecoveryFailure(operation, error);
        const key = [failure.phase, failure.kind].join(':');
        const previous = this.streaks.get(failure.operation);
        const count = previous?.key === key ? previous.count + 1 : 1;
        this.streaks.set(failure.operation, { key, count });
        if ((!failure.transient && count === 1) || (failure.transient && count === 3) || count % 10 === 0) {
            report(
                `operation=${failure.operation}; phase=${failure.phase}; kind=${failure.kind}; consecutive=${count}`,
            );
        }
        return failure;
    }

    recordSuccess(operation: RecoveryOperation): void {
        this.streaks.delete(operation);
    }
}
