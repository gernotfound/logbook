/** Ricostruzione dei dati business dai documenti dell'archivio account. */
import equal from 'fast-deep-equal';
import { applyRemoteDocuments, projectDocuments, type DocumentData } from './documentProjection';
import { UserDataSchema } from '../schema';
import type { LegalConsent, CachedGlobalCatalog, UserData } from '../../types';
import { findLossyNormalization } from './businessNormalizationIntegrity';
import { sanitizeDocumentValues } from '../utils/object';
import { fail, type Archive } from './onlineSessionLocal';

/** Last complete reconstruction, by root document. It stands only for the same
 * document objects, consent and catalog; the result is read-only for callers. */
const rebuilt = new WeakMap<DocumentData, {
    documents: ReadonlyMap<string, DocumentData>; legalConsent: LegalConsent; catalog: CachedGlobalCatalog; data: UserData;
}>();

/** Reconstruct only from a complete, current archive; neither the recovery
 * copies nor the unconfirmed save can become a new session's editable base. */
export function onlineBusiness(archive: Pick<Archive, 'documents'>, legalConsent: LegalConsent, catalog: CachedGlobalCatalog): UserData {
    const documents = new Map(archive.documents.map(doc => [doc.path, doc.business]));
    const root = documents.get('');
    if (root && !equal(root.legalConsent, legalConsent)) fail();
    const known = root && rebuilt.get(root);
    if (known && known.catalog === catalog && equal(known.legalConsent, legalConsent)
        && known.documents.size === documents.size
        && [...documents].every(([path, doc]) => known.documents.get(path) === doc)) return known.data;
    // Reject duplicate workout IDs across distinct month shards before Zod
    // can silently keep only the first entry.
    const historyIds = new Set<string>();
    for (const [path, doc] of documents) {
        if (!path.startsWith('history_months/')) continue;
        for (const id of Object.keys(doc)) {
            if (historyIds.has(id)) fail();
            historyIds.add(id);
        }
    }
    const empty = UserDataSchema.parse({ legalConsent }) as unknown as UserData;
    const data = applyRemoteDocuments(empty, documents, catalog);
    if (!equal(data.legalConsent, legalConsent)) fail();
    const projected = projectDocuments(data, catalog);
    for (const [path, doc] of documents) {
        // Catalog projection is allowed to recompute its effective view, but
        // persisted personal data must not disappear during reconstruction.
        if (findLossyNormalization(doc, projected.get(path) ?? {})) fail();
    }
    if (root) rebuilt.set(root, { documents, legalConsent, catalog, data });
    return data;
}

/** Explicit bulk replacement (share import, selective recovery), not an ordinary domain operation.
 * Prove the complete business projection before creating any new intent.
 * History is keyed by ID in monthly shards; physical traversal order is not
 * a business field. All other arrays retain their order. */
export function comparablePortableBusiness(data: UserData) {
    const normalized = sanitizeDocumentValues(UserDataSchema.parse(data) as unknown as UserData);
    return { ...normalized, history: [...(normalized.history ?? [])].sort((a, b) =>
        String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0) };
}
