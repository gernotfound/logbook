import { describe, expect, it, vi } from 'vitest';
import { classifyRecoveryFailure, RecoveryDiagnosticTracker } from '../../../src/lib/deletionRecoveryDiagnostics';

const timedOut = () => Object.assign(new Error('request timeout'), { name: 'TimeoutError' });

describe('durable deletion receipt diagnostics without retired device registrations', () => {
    it('classifies a failed local finalization before any generic transport error', () => {
        const failed = Object.assign(new Error('local cleanup denied'), {
            code: 'account-deletion-local-finalization-failed',
        });
        expect(classifyRecoveryFailure('pending-deletion', failed)).toEqual({
            operation: 'local-finalization', phase: 'local-finalization', kind: 'integrity', transient: false,
        });
    });

    it('never classifies an unreadable or corrupt marker as no pending job', () => {
        const failed = Object.assign(new Error('sensitive raw data'), {
            code: 'account-deletion-marker-corrupt',
        });
        expect(classifyRecoveryFailure('pending-deletion', failed)).toMatchObject({
            operation: 'pending-deletion', phase: 'storage', kind: 'integrity', transient: false,
        });
        expect(classifyRecoveryFailure('pending-deletion', new Error('storage blocked', {
            cause: failed,
        }))).toMatchObject({ kind: 'unknown', transient: false });
    });

    it('aggregates timeouts by phase, emits on the third and tenth, and resets on success', () => {
        const tracker = new RecoveryDiagnosticTracker();
        const report = vi.fn();
        tracker.recordFailure('pending-deletion', timedOut(), report);
        tracker.recordFailure('pending-deletion', timedOut(), report);
        expect(report).not.toHaveBeenCalled();
        tracker.recordFailure('pending-deletion', timedOut(), report);
        expect(report).toHaveBeenCalledExactlyOnceWith(
            'operation=pending-deletion; phase=unknown; kind=timeout; consecutive=3',
        );
        for (let occurrence = 4; occurrence <= 10; occurrence++) {
            tracker.recordFailure('pending-deletion', timedOut(), report);
        }
        expect(report).toHaveBeenCalledTimes(2);
        expect(report).toHaveBeenLastCalledWith(
            'operation=pending-deletion; phase=unknown; kind=timeout; consecutive=10',
        );
        tracker.recordSuccess('pending-deletion');
        tracker.recordFailure('pending-deletion', timedOut(), report);
        expect(report).toHaveBeenCalledTimes(2);
    });

    it('keeps finalization and server-receipt diagnostics independent', () => {
        const tracker = new RecoveryDiagnosticTracker();
        const report = vi.fn();
        tracker.recordFailure('pending-deletion', timedOut(), report);
        tracker.recordFailure('local-finalization', new Error('failed local purge'), report);
        expect(report).toHaveBeenCalledWith(
            'operation=local-finalization; phase=local-finalization; kind=integrity; consecutive=1',
        );
        expect(report).toHaveBeenCalledTimes(1);
    });

    it('never emits the underlying error text, account identifier or credential', () => {
        const tracker = new RecoveryDiagnosticTracker();
        const report = vi.fn();
        const error = Object.assign(new Error('Bearer private-secret user uid-abc'), {
            code: 'account-deletion-marker-corrupt',
        });
        tracker.recordFailure('pending-deletion', error, report);
        expect(report).toHaveBeenCalledExactlyOnceWith(
            'operation=pending-deletion; phase=storage; kind=integrity; consecutive=1',
        );
    });
});
