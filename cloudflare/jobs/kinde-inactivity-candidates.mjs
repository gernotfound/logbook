import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { earliestKindeInactivityErasureAt } from './kinde-inactivity-time.mjs';

const UID = /^k_[A-Za-z0-9_-]{43}$/;
const MAX_PAGE = 16;
const DAYS_365_MS = 365 * 24 * 60 * 60 * 1000;
const ELIGIBLE_SOURCE = `
  FROM auth_principals p LEFT JOIN kinde_account_activity a ON a.uid = p.uid
  CROSS JOIN kinde_inactivity_control control
  WHERE p.status = 'active' AND control.singleton = 1 AND control.mode = 'enabled'
`;

/**
 * Bounded dry-run candidates from the latest foreground marker, or the
 * verified application-account creation timestamp when no marker exists.
 * Both ordered index ranges have a raw page limit before the joins. The
 * persisted cursor/receipt field keeps its historical name but carries the
 * effective reference timestamp. UTC anniversaries can invert around leap day.
 * Reading this page never queues or disables an account.
 * @param {{withSession: (policy: 'first-primary') => any}} db
 * @param {{lastRecordedAtMs: number, uid: string} | null} [after]
 * @param {number | null} [expectedGeneration]
 */
export async function readKindeInactivityCandidates(db, after = null, expectedGeneration = null) {
  if (expectedGeneration !== null && (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1)) {
    throw new TypeError('invalid-kinde-inactivity-generation');
  }
  if (after !== null && (!Number.isSafeInteger(after.lastRecordedAtMs)
    || after.lastRecordedAtMs <= 0 || typeof after.uid !== 'string' || !UID.test(after.uid))) {
    throw new TypeError('invalid-kinde-inactivity-cursor');
  }
  const cursorPredicate = after === null ? '' : 'AND (a.last_recorded_at_ms, a.uid) > (?, ?)';
  const creationCursorPredicate = after === null ? '' : 'AND (p.verified_at_ms, p.uid) > (?, ?)';
  const cursorBindings = after === null ? [] : [after.lastRecordedAtMs, after.uid];
  const rangeBindings = [expectedGeneration, expectedGeneration, DAYS_365_MS, ...cursorBindings];
  // Bound both raw ranges before excluding owners that already have a marker.
  // Filtering such owners before LIMIT could scan an unbounded old population.
  // Merge the smallest keys and advance even through obsolete creation rows.
  const page = await db.withSession('first-primary').prepare(`
    WITH activity_page AS MATERIALIZED (
      SELECT a.uid, a.last_recorded_at_ms, control.generation, ${D1_NOW_MS} AS observed_at_ms
      FROM kinde_inactivity_control control
      CROSS JOIN kinde_account_activity a INDEXED BY kinde_account_activity_by_last_seen
      WHERE control.singleton = 1 AND control.mode = 'enabled'
        AND (? IS NULL OR control.generation = ?)
        AND a.last_recorded_at_ms <= ${D1_NOW_MS} - ?
      ${cursorPredicate}
      ORDER BY a.last_recorded_at_ms, a.uid LIMIT ${MAX_PAGE}
    ), creation_page AS MATERIALIZED (
      SELECT p.uid, p.verified_at_ms AS last_recorded_at_ms, control.generation, ${D1_NOW_MS} AS observed_at_ms
      FROM kinde_inactivity_control control
      CROSS JOIN auth_principals p INDEXED BY auth_principals_inactivity_by_verified
      WHERE control.singleton = 1 AND control.mode = 'enabled'
        AND (? IS NULL OR control.generation = ?)
        AND p.status = 'active' AND typeof(p.verified_at_ms) = 'integer' AND p.verified_at_ms > 0
        AND p.verified_at_ms <= ${D1_NOW_MS} - ?
      ${creationCursorPredicate}
      ORDER BY p.verified_at_ms, p.uid LIMIT ${MAX_PAGE}
    ), raw_page AS MATERIALIZED (
      SELECT * FROM activity_page UNION SELECT * FROM creation_page
      ORDER BY last_recorded_at_ms, uid LIMIT ${MAX_PAGE}
    )
    SELECT r.uid, p.auth_epoch, p.status AS principal_status, r.last_recorded_at_ms,
      r.generation, r.observed_at_ms,
      COALESCE(a.last_recorded_at_ms, p.verified_at_ms) AS current_reference_at_ms
    FROM raw_page r LEFT JOIN auth_principals p ON p.uid = r.uid
    LEFT JOIN kinde_account_activity a ON a.uid = r.uid
    ORDER BY r.last_recorded_at_ms, r.uid
  `).bind(...rangeBindings, ...rangeBindings).all();
  if (page?.success !== true || !Array.isArray(page.results) || page.results.length > MAX_PAGE) {
    throw new Error('kinde-inactivity-candidates-unavailable');
  }
  const candidates = [];
  for (const row of page.results) {
    const eligibleAtMs = earliestKindeInactivityErasureAt(row.last_recorded_at_ms);
    if (!Number.isSafeInteger(row.observed_at_ms) || row.observed_at_ms <= 0
      || !['active', 'disabled', 'deleted'].includes(row.principal_status)
      || !Number.isSafeInteger(row.auth_epoch) || row.auth_epoch < 1
      || !Number.isSafeInteger(row.generation) || row.generation < 1
      || !Number.isSafeInteger(row.last_recorded_at_ms) || row.last_recorded_at_ms <= 0
      || !Number.isSafeInteger(row.current_reference_at_ms) || row.current_reference_at_ms <= 0
      || typeof row.uid !== 'string' || !UID.test(row.uid)) {
      throw new Error('kinde-inactivity-candidates-unavailable');
    }
    if (row.principal_status === 'active' && row.last_recorded_at_ms === row.current_reference_at_ms
      && eligibleAtMs !== null && eligibleAtMs <= row.observed_at_ms) {
      candidates.push({ uid: row.uid, authEpoch: row.auth_epoch, generation: row.generation,
        lastRecordedAtMs: row.last_recorded_at_ms, eligibleAtMs });
    }
  }
  const last = page.results.at(-1);
  const nextCursor = page.results.length === MAX_PAGE
    ? { lastRecordedAtMs: last.last_recorded_at_ms, uid: last.uid }
    : null;
  return { candidates, nextCursor };
}

/**
 * A dry-run read to validate a selection. The future erasure write must
 * repeat these predicates in its own SQL statement before accepting intent.
 * @param {Parameters<typeof readKindeInactivityCandidates>[0]} db
 * @param {Awaited<ReturnType<typeof readKindeInactivityCandidates>>['candidates'][number]} candidate
 */
export async function isKindeInactivityCandidateCurrent(db, candidate) {
  const { uid, authEpoch, generation, lastRecordedAtMs, eligibleAtMs } = candidate;
  if (earliestKindeInactivityErasureAt(lastRecordedAtMs) !== eligibleAtMs || eligibleAtMs === null) return false;
  const row = await db.withSession('first-primary').prepare(`
    SELECT p.uid ${ELIGIBLE_SOURCE}
      AND p.uid = ? AND p.auth_epoch = ? AND control.generation = ?
      AND typeof(COALESCE(a.last_recorded_at_ms, p.verified_at_ms)) = 'integer'
      AND COALESCE(a.last_recorded_at_ms, p.verified_at_ms) = ? AND ? <= ${D1_NOW_MS}
  `).bind(uid, authEpoch, generation, lastRecordedAtMs, eligibleAtMs).first();
  return row?.uid === uid;
}
