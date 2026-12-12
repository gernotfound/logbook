// Operator readback only. These observations can identify disagreements,
// but two matching reads cannot attest history that both stores have lost.
const LIMIT = 64;
const ORDER = ' ORDER BY kind,uid,revision,epoch LIMIT ' + (LIMIT + 1);

export const APP_DECISIONS_SQL = `SELECT 'health' AS kind,uid,
  consent_revision AS revision,fence_epoch AS epoch,status AS stage
  FROM health_erasure_jobs
  UNION ALL
  SELECT 'health',s.uid,s.consent_revision,s.fence_epoch,'intent'
  FROM sync_subjects s
  WHERE s.status='withdrawn' AND s.consent_revision % 2=1
    AND s.erased_before_revision=s.consent_revision-1
    AND NOT EXISTS (SELECT 1 FROM health_erasure_jobs j
      WHERE j.uid=s.uid AND j.consent_revision=s.consent_revision AND j.fence_epoch=s.fence_epoch)
  UNION ALL
  SELECT 'account',i.uid,0,0,CASE WHEN r.uid IS NULL THEN 'intent' ELSE 'accepted' END
  FROM kinde_account_erasure_intents i
  LEFT JOIN kinde_account_erasure_requests r ON r.uid=i.uid` + ORDER;

// The current owner floor advances on re-consent. Finalized cutoffs survive
// that transition and must still pair with the application's retained jobs.
// Include an unmatched cutoff as uncertain, never as an active grant.
export const RECOVERY_DECISIONS_SQL = `WITH current_health AS (
  SELECT 'health' AS kind,f.uid,
    f.consent_revision - (f.erased_before_revision=f.consent_revision) AS revision,
    f.fence_epoch - (f.erased_before_revision=f.consent_revision) AS epoch,
    CASE WHEN f.erased_before_revision=f.consent_revision THEN
      CASE WHEN EXISTS (SELECT 1 FROM recovery_erasure_cutoffs c
        WHERE c.uid=f.uid AND c.consent_revision=f.consent_revision-1
          AND c.fence_epoch=f.fence_epoch-1 AND c.finalized=1)
      THEN 'complete' ELSE 'cutoff-unconfirmed' END
      ELSE f.status END AS stage
  FROM recovery_owner_fences f
  WHERE (f.status IN ('blocked','withdrawn')
    OR (f.status='deleted' AND f.erased_before_revision=f.consent_revision))
    AND f.consent_revision>0
)
SELECT kind,uid,revision,epoch,stage FROM current_health
UNION ALL
SELECT 'health',c.uid,c.consent_revision,c.fence_epoch,
  CASE WHEN c.finalized=1 THEN 'complete' ELSE 'cutoff-unconfirmed' END
FROM recovery_erasure_cutoffs c
WHERE NOT EXISTS (SELECT 1 FROM current_health f WHERE f.uid=c.uid
  AND f.revision=c.consent_revision AND f.epoch=c.fence_epoch)
UNION ALL
SELECT 'account',uid,0,0,'deny' FROM recovery_account_erasure_denials` + ORDER;

const APP_STAGES = { health: ['intent', 'pending', 'processing', 'complete', 'failed'], account: ['intent', 'accepted'] };
const RECOVERY_STAGES = { health: ['blocked', 'withdrawn', 'complete', 'cutoff-unconfirmed'], account: ['deny'] };

function indexDecisions(rows, stages) {
  const values = new Map();
  for (const { kind, uid, revision, epoch, stage } of rows) {
    if (!Object.hasOwn(stages, kind) || !stages[kind].includes(stage)
      || typeof uid !== 'string' || uid.length < 1 || uid.length > 128
      || !Number.isSafeInteger(revision) || !Number.isSafeInteger(epoch)
      || (kind === 'health' ? revision < 1 || epoch < 1 : revision !== 0 || epoch !== 0)) {
      throw new Error('erasure continuity readback has an invalid decision row');
    }
    const key = JSON.stringify([kind, uid, revision, epoch]);
    if (values.has(key)) throw new Error('erasure continuity readback has duplicate decision rows');
    values.set(key, { kind, stage });
  }
  return values;
}

/**
 * Read only the current evidence, bracket the application by Recovery, and
 * report counts without owner identifiers. Account pairing is by owner and
 * does not replace the runtime proof of the exact intent digest.
 */
export async function reviewErasureContinuity({ readApp, readRecovery }) {
  const recovery = await readRecovery(RECOVERY_DECISIONS_SQL);
  const app = await readApp(APP_DECISIONS_SQL);
  if (!Array.isArray(app) || !Array.isArray(recovery)) {
    throw new Error('erasure continuity readback has an invalid result');
  }
  const limits = { maxDecisionsPerDatabase: LIMIT, operationalReadiness: 'not-attested' };
  if (app.length > LIMIT || recovery.length > LIMIT) {
    return { ...limits, result: 'decision-review-limit-exceeded' };
  }
  if (JSON.stringify(app) !== JSON.stringify(await readApp(APP_DECISIONS_SQL))
    || JSON.stringify(recovery) !== JSON.stringify(await readRecovery(RECOVERY_DECISIONS_SQL))) {
    return { ...limits, result: 'decision-review-changed-during-readback' };
  }

  const appDecisions = indexDecisions(app, APP_STAGES);
  const recoveryDecisions = indexDecisions(recovery, RECOVERY_STAGES);
  const health = { agreement: 0, applicationOnly: 0, recoveryOnly: 0, stageDifference: 0 };
  const account = { acceptedWithDeny: 0, intentOnly: 0, intentWithDeny: 0, acceptedWithoutDeny: 0, recoveryOnly: 0 };

  for (const [key, { kind, stage }] of appDecisions) {
    const other = recoveryDecisions.get(key);
    if (kind === 'account') {
      if (stage === 'intent') account[other ? 'intentWithDeny' : 'intentOnly']++;
      else account[other ? 'acceptedWithDeny' : 'acceptedWithoutDeny']++;
    } else if (!other) {
      health.applicationOnly++;
    } else if ((stage === 'complete' && other.stage === 'complete')
      || (['pending', 'processing'].includes(stage) && ['blocked', 'withdrawn'].includes(other.stage))) {
      health.agreement++;
    } else {
      health.stageDifference++;
    }
  }
  for (const [key, { kind }] of recoveryDecisions) {
    if (!appDecisions.has(key)) (kind === 'health' ? health : account).recoveryOnly++;
  }
  return {
    ...limits, result: app.length || recovery.length ? 'current-decisions-compared' : 'no-current-decisions-to-pair',
    health, account,
  };
}
