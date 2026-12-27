import { currentEnvelopeVersions, newLocalEnvelope, updateLocal } from './localArchiveBootstrap';
import { StaleLocalRevisionError } from './localRevisionError';
import { UserDataSchema } from '../schema';
import type { UserData } from '../../types';
import equal from 'fast-deep-equal';
import { mergeLastWrites } from './lastWriteMerge';
import { projectDocuments, applyRemoteDocuments, type DocumentData } from './documentProjection';
import { getCachedCatalog } from '../catalog/catalogService';
import { normalizeStorageOwner } from './owner';
import type { LocalEnvelope } from './localEnvelopeValidation';

const parse = (value: unknown) => UserDataSchema.parse(value) as unknown as UserData;

export function assertWorkoutNotClosed(id: string, envelope: LocalEnvelope | undefined): void {
    if (envelope && (envelope.lastClosedWorkoutId === id || envelope.closedWorkoutIds?.includes(id))) {
        throw new Error('Allenamento già terminato o eliminato: ricarica la sessione aggiornata.');
    }
}

export async function commitLocal(owner: string, data: UserData, initialBase: UserData, guard?: () => boolean, expectedRevision?: number): Promise<void> {
    owner = normalizeStorageOwner(owner);
    const desired = structuredClone(parse(data));
    const callerBase = structuredClone(parse(initialBase));
    const catalog = await getCachedCatalog();
    await updateLocal(owner, current => {
        if (guard && !guard()) throw new Error('Commit locale invalidato dal cambio sessione');
        if (expectedRevision !== undefined && (
            current?.revision !== expectedRevision
            || !current
            || !equal(parse(current.data), callerBase)
        )) {
            throw new StaleLocalRevisionError(expectedRevision, current?.revision ?? null);
        }
        if (!current) {
            const created = newLocalEnvelope(owner, callerBase);
            return equal(desired, callerBase) ? created : { ...created, data: desired, revision: 1 };
        }
        // An edit or a clear belongs to the session it started from: it never
        // reaches another session opened, or the one closed, in the meantime.
        const openSession = callerBase.activeWorkout?.id;
        if (openSession && current.data.activeWorkout?.id !== openSession
            && (desired.activeWorkout?.id ?? openSession) === openSession) desired.activeWorkout = callerBase.activeWorkout;
        // Snapshot boundaries express intent relative to the caller's observed base.
        // Only what this tab changed is written over the latest durable data, so
        // changes of another tab, unknown here, never become deletions.
        const timed = (documents: Map<string, DocumentData>) => new Map([...documents]
            .map(([path, business]) => [path, { business }]));
        const currentDocuments = projectDocuments(current.data, catalog);
        const changed = new Map([...mergeLastWrites({
            original: timed(projectDocuments(callerBase, catalog)), proposed: projectDocuments(desired, catalog),
            current: timed(currentDocuments), writtenAt: Date.now(),
        })].filter(([path, business]) => !equal(business, currentDocuments.get(path))));
        // The shared merge leaves consent to its owner: here it is this device.
        const consentChanged = !equal(desired.legalConsent, callerBase.legalConsent);
        // A no-op must not reseal or rewrite a validated durable archive.
        if (!changed.size && !consentChanged) return current;
        const savedData = parse({ ...applyRemoteDocuments(current.data, changed, catalog),
            ...(consentChanged ? { legalConsent: desired.legalConsent } : {}) });
        if (savedData.activeWorkout?.id) assertWorkoutNotClosed(String(savedData.activeWorkout.id), current);
        return { ...current, ...currentEnvelopeVersions(), data: savedData, pending: [], revision: current.revision + 1 };
    });
}

