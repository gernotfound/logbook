import { readBrowserValueStrict, removeBrowserValue, writeBrowserValue } from './browserStorage';
import { normalizeStorageOwner } from './owner';

// Kept outside the owner-scoped cleanup prefix. "deleting" may require a
// retry; "retired" is fully cleaned and must NEVER trigger a second purge.
const DELETING = 'purge-in-progress:v1';
const RETIRED = 'purge-complete:v1';
const HEALTH_DELETING = 'health-purge-in-progress:v1';
const HEALTH_COMPLETE = 'health-purge-complete:v1';
export type LocalPurgeScope = 'owner' | 'health';
const keyFor = (owner: string) => 'logbook:local-purge-fence:v1:' + normalizeStorageOwner(owner);

export class LocalPurgePendingError extends Error {
    readonly code = 'local-purge-pending';
    constructor() {
        super('Pulizia archivio locale non conclusa. Nessun dato viene riscritto durante il recupero.');
        this.name = 'LocalPurgePendingError';
    }
}

function readPhase(owner: string): string | null {
    const value = readBrowserValueStrict(keyFor(owner));
    if (value !== null && value !== DELETING && value !== RETIRED
        && value !== HEALTH_DELETING && value !== HEALTH_COMPLETE) throw new LocalPurgePendingError();
    return value;
}

export function isLocalPurgePending(owner: string): boolean {
    return readPhase(owner) !== null;
}

export function isLocalPurgeIncomplete(owner: string): boolean {
    const phase = readPhase(owner);
    return phase === DELETING || phase === HEALTH_DELETING;
}

export function readLocalPurgeScope(owner: string): LocalPurgeScope | null {
    const phase = readPhase(owner);
    if (phase === null) return null;
    return phase === HEALTH_DELETING || phase === HEALTH_COMPLETE ? 'health' : 'owner';
}

export function assertNoLocalPurge(owner: string): void {
    if (isLocalPurgePending(owner)) throw new LocalPurgePendingError();
}

/** Persist the cross-tab write fence BEFORE deleting data or keys. */
export function beginLocalPurge(owner: string, scope: LocalPurgeScope = 'owner'): void {
    const phase = readPhase(owner);
    const pending = scope === 'health' ? HEALTH_DELETING : DELETING;
    if (phase === null) writeBrowserValue(keyFor(owner), pending);
    if (readLocalPurgeScope(owner) !== scope) throw new LocalPurgePendingError();
}

/** An independently authorized full account purge supersedes a health-only purge. */
export function promoteHealthLocalPurgeToAccount(owner: string): void {
    if (readLocalPurgeScope(owner) !== 'health') throw new LocalPurgePendingError();
    writeBrowserValue(keyFor(owner), DELETING);
    if (readPhase(owner) !== DELETING) throw new LocalPurgePendingError();
}

/** Never replay a successful purge over a later guest generation. */
export function markLocalPurgeComplete(owner: string): void {
    const phase = readPhase(owner);
    if (phase !== DELETING && phase !== HEALTH_DELETING) throw new LocalPurgePendingError();
    const completed = phase === HEALTH_DELETING ? HEALTH_COMPLETE : RETIRED;
    writeBrowserValue(keyFor(owner), completed);
    if (readPhase(owner) !== completed) throw new LocalPurgePendingError();
}

/** The sign-out callback failed before any storage deletion began. */
export function cancelUnstartedLocalPurge(owner: string): void {
    if (!isLocalPurgeIncomplete(owner)) throw new LocalPurgePendingError();
    removeBrowserValue(keyFor(owner));
    assertNoLocalPurge(owner);
}

/** Only after a replacement migrating vault control is durable. */
export function releaseLocalPurgeFence(owner: string): void {
    const phase = readPhase(owner);
    if (phase !== RETIRED && phase !== HEALTH_COMPLETE) throw new LocalPurgePendingError();
    removeBrowserValue(keyFor(owner));
    assertNoLocalPurge(owner);
}
