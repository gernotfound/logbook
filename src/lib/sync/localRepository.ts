export { StaleLocalRevisionError } from './localRevisionError';
export { readLocal, initializeLocal } from './localArchiveBootstrap';
export { commitLocal } from './localSnapshotCommit';
export { commitDomainOperations, WorkoutIntentConflictError } from './localDomainCommit';
export type { DomainCommitResult } from './localDomainCommit';
export {
    advanceLocalConsentRevisionIfClean,
    revertRejectedConsent,
} from './localConsentReconciliation';
export type { LocalEnvelope } from './localEnvelopeValidation';
export type LocalWriteGuard = () => boolean;

export { clearNutritionConflict } from './localNutritionConflict';
