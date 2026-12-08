import { getDb } from '../../../../src/lib/firebase';
import { doc, getDocFromServer } from 'firebase/firestore';
import { readAccountCloudDocument } from '../../../../src/lib/sync/cloudDocumentRead';
import { withTimeout } from '../../../../src/lib/db/db_core';
import { requireCompleteHistoryMonthDocument } from '../../../../src/lib/sync/monthlyIntegrity';
import { assertCloudBusinessPreserved } from '../../../../src/lib/sync/cloudBusinessIntegrity';

// Monthly snapshots are untrusted until the final DomainParsers gateway runs.
export async function loadHistoryMonths(
    user: { readonly uid: string },
    targetMonths: readonly string[],
    state: { history: unknown[] },
    cloudDocuments?: Map<string, Record<string, unknown>>,
    cloudKey?: Uint8Array,
): Promise<void> {
    const historyDocs = await withTimeout(
        Promise.all(targetMonths.map(m => getDocFromServer(doc(getDb(), "users", user.uid, "history_months", m)))),
        6000,
        "Timeout recupero storico"
    );
    // Stage every month before publication: a later corrupt shard must not
    // leave an earlier month partially installed in the hydration state.
    const staged = historyDocs.flatMap((d, index) => {
        const month = targetMonths[index];
        if (!d || typeof d.exists !== 'function' || !d.exists()) return [];
        const normalized = readAccountCloudDocument(d.data(), `History ${month} data schema`, user.uid, `history_months/${month}`, cloudKey);
        const business = requireCompleteHistoryMonthDocument(month, normalized.business);
        assertCloudBusinessPreserved(`history_months/${month}`, normalized.business, business);
        return [{ month, business, sync: normalized.sync }];
    });
    for (const { month, business, sync } of staged) {
        if (cloudDocuments) cloudDocuments.set('history_months/' + month, { ...business, _sync: sync });
        state.history.push(...Object.values(business));
    }
}
