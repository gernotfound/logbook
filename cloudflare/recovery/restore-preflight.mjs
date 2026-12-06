// CF-08 operator-only preflight primitive. Caller must obtain the authoritative
// floor from an independently retained, authenticated resource outside the
// database being restored. A copy from that same D1 is not independent proof.
const RESTORED_STATUSES = new Set(['active', 'withdrawn', 'deleting', 'deleted']);
const INDEPENDENT_STATUSES = new Set(['pending', 'active', 'blocked', 'withdrawn', 'deleted']);

function valid(row, statuses) {
  return row && typeof row === 'object' && !Array.isArray(row)
    && typeof row.uid === 'string' && row.uid.length > 0
    && row.uid.length <= 128 && row.uid.trim() === row.uid && !row.uid.includes('/')
    && Number.isSafeInteger(row.consentRevision)
    && row.consentRevision >= (statuses === RESTORED_STATUSES ? 1 : 0)
    && (row.status !== 'pending' || (row.consentRevision === 0 && row.erasedBeforeRevision === 0))
    && (statuses === RESTORED_STATUSES || row.status === 'pending'
      || row.status === 'deleted' || row.consentRevision >= 1)
    && Number.isSafeInteger(row.fenceEpoch) && row.fenceEpoch >= 1
    && Number.isSafeInteger(row.erasedBeforeRevision)
    && row.erasedBeforeRevision >= 0
    && row.erasedBeforeRevision <= row.consentRevision
    && statuses.has(row.status);
}

/**
 * Compare one restored D1 subject with an independently attested monotone
 * floor. This is a diagnostic, NOT a runtime authorization or permission to
 * restore. Missing external coverage fails closed. A consistent result cannot
 * establish that every owner was scanned or that the evidence is authentic.
 */
export function inspectRestoredOwnerFence(restored, independentFloor) {
  const blocked = reason => ({ outcome: 'blocked', reason });
  if (!valid(independentFloor, INDEPENDENT_STATUSES)) return blocked('independent-proof-missing-or-invalid');
  if (!valid(restored, RESTORED_STATUSES)) return blocked('restored-owner-missing-or-invalid');
  if (restored.uid !== independentFloor.uid) return blocked('owner-mismatch');
  if (restored.consentRevision < independentFloor.consentRevision
    || restored.fenceEpoch < independentFloor.fenceEpoch
    || restored.erasedBeforeRevision < independentFloor.erasedBeforeRevision) {
    return blocked('restored-generation-older-than-independent-floor');
  }
  if (independentFloor.status === 'deleted' && restored.status !== 'deleted') {
    return blocked('deleted-owner-resurrected');
  }
  if (['withdrawn', 'blocked'].includes(independentFloor.status)
    && restored.status === 'active') {
    return blocked('withdrawn-owner-resurrected');
  }
  // An application row ahead of the independent registry is not evidence
  // of an independently recorded consent, deletion, or ACK. Compare exact
  // states for diagnostics; a floor is not a history of forward transitions.
  if (restored.status !== independentFloor.status) return blocked('owner-status-mismatch');
  if (restored.consentRevision !== independentFloor.consentRevision
    || restored.fenceEpoch !== independentFloor.fenceEpoch
    || restored.erasedBeforeRevision !== independentFloor.erasedBeforeRevision) {
    return blocked('restored-state-unattested-by-independent-floor');
  }
  return { outcome: 'consistent-for-diagnostics-only' };
}

/**
 * Check whether a supplied multi-owner diagnostic scan matches an independently
 * supplied list of floors, with no owner silently omitted, repeated or added.
 * The caller MUST separately authenticate the source and establish that its
 * owner list is complete; matching two incomplete lists proves nothing.
 * This is never an authorization to restore or reopen access.
 */
export function inspectRestoredOwnerCoverage(restoredOwners, independentFloors) {
  const blocked = reason => ({ outcome: 'blocked', reason });
  if (!Array.isArray(independentFloors) || independentFloors.length === 0
    || independentFloors.some(row => !valid(row, INDEPENDENT_STATUSES))) {
    return blocked('independent-coverage-missing-or-invalid');
  }
  if (!Array.isArray(restoredOwners) || restoredOwners.some(row => !valid(row, RESTORED_STATUSES))) {
    return blocked('restored-coverage-missing-or-invalid');
  }
  const floors = new Map();
  for (const row of independentFloors) {
    if (floors.has(row.uid)) return blocked('independent-owner-duplicate');
    floors.set(row.uid, row);
  }
  const subjects = new Map();
  for (const row of restoredOwners) {
    if (subjects.has(row.uid)) return blocked('restored-owner-duplicate');
    subjects.set(row.uid, row);
  }
  if (subjects.size !== floors.size || [...floors.keys()].some(uid => !subjects.has(uid))) {
    return blocked('owner-coverage-mismatch');
  }
  for (const [uid, floor] of floors) {
    const result = inspectRestoredOwnerFence(subjects.get(uid), floor);
    if (result.outcome === 'blocked') return result;
  }
  return { outcome: 'consistent-for-diagnostics-only' };
}
