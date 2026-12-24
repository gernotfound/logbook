/** Esito di una bozza già inviata, letto dall'archivio account verificato. */
import { getArchiveRecord } from './secureArchiveRepository';
import type { UserData } from '../../types';
import { sanitizeDocumentValues } from '../utils/object';
import {
    classifyOnlineDraftAttempt, readOnlineDraftTarget, type OnlineDraftAttempt, type OnlineDraftOutcome,
} from './onlineDraftAttempt';
import { parseArchive, fail, digest, canonical, type Scope } from './onlineSessionLocal';

/** Called only under the current realm's temporary DEK grant, after readiness.
 * The editor holds its own device-record lock while reading this proof.
 * Readiness has already delivered or merged every interrupted save, so each
 * attempt has an outcome here and no editor stays locked. */
export async function inspectOnlineDraftAttempt(expected: Pick<Scope, 'owner' | 'sessionWitness' | 'consentRevision' | 'fenceEpoch' | 'recoveryGeneration'>,
    name: string, marker: OnlineDraftAttempt, observed: { revision: number; data: UserData }): Promise<OnlineDraftOutcome> {
    const archive = parseArchive(await getArchiveRecord<unknown>(expected.owner), expected.owner);
    if (archive.consentRevision !== expected.consentRevision || archive.fenceEpoch !== expected.fenceEpoch
        || archive.sessionWitness !== expected.sessionWitness || archive.recoveryGeneration !== expected.recoveryGeneration
        || archive.serverRevision !== observed.revision || archive.pending || archive.unsent) fail();
    const state = classifyOnlineDraftAttempt(archive.draftAttempts, name, marker);
    // Without a record of the attempt nothing proves that it was saved: the
    // input returns to the editor, which compares it with the online value.
    if (state === 'aborted' || state === 'unknown') return 'aborted';
    const effect = archive.draftAttempts?.entries[name]?.effect;
    return effect && await digest(canonical(sanitizeDocumentValues(readOnlineDraftTarget(observed.data, effect.target)))) === effect.digest
        ? 'equivalent' : 'superseded';
}
