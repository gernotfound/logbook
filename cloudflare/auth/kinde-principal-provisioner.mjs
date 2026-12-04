import { createKindeLoginProofVerifier, KindeLoginProofError } from './kinde-login-proof.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { deriveKindeOwnerId } from './kinde-owner-id.mjs';

export class KindePrincipalProvisionError extends Error {
  constructor(phase = 'principal-storage') {
    super('kinde-principal-unavailable');
    this.name = 'KindePrincipalProvisionError';
    this.phase = phase;
  }
}

/**
 * Internal callback-only boundary. The caller MUST consume its server-owned
 * OAuth state exactly once and supply the saved nonce after a successful
 * authorization-code/PKCE exchange. Never expose this to a request with a
 * client-chosen nonce or use it as a standalone login endpoint. Pass the saved
 * nonce separately from the tokens returned by the browser.
 *
 * A domain-separated digest of (issuer, subject) is the stable new-baseline
 * owner ID. It contains neither email nor health data and avoids an
 * unverified, client-provided UID or a race between separate identity tables.
 * Deleted/disabled principals are not recreated or reactivated on sign-in.
 * A guest-transfer registration MUST insert a previously absent LogBook
 * principal. The primary D1 INSERT result is the admission authority, not
 * the hosted Kinde prompt, email address, or browser-provided intent mode.
 */
export function createKindePrincipalProvisioner(
  configuration, keySet, ensureErasureTarget = null, requireAccountAccess = null,
) {
  if (requireAccountAccess !== null && typeof requireAccountAccess !== 'function') {
    throw new TypeError('invalid-kinde-principal-dependencies');
  }
  const verifyLoginProof = createKindeLoginProofVerifier(configuration, keySet);
  return async function provisionVerifiedPrincipal(db, oauthTokens, trustedNonce, requireNewLogBookAccount = false) {
    if (typeof requireNewLogBookAccount !== 'boolean') throw new KindePrincipalProvisionError();
    if (!db || typeof db.withSession !== 'function') {
      throw new KindePrincipalProvisionError();
    }
    let identity;
    try {
      identity = await verifyLoginProof({
        accessToken: oauthTokens?.accessToken,
        idToken: oauthTokens?.idToken,
        expectedNonce: trustedNonce,
      });
      if (identity.emailVerified !== true) {
        throw new KindeLoginProofError('id-claims');
      }
    } catch (error) {
      throw new KindePrincipalProvisionError(
        error instanceof KindeLoginProofError ? error.phase : 'identity-input',
      );
    }
    try {
      const uid = await deriveKindeOwnerId(identity.issuer, identity.subject);
      // Recovery must be checked before even provisioning the principal:
      // a sealed registry must not leave a newly-created identity in D1.
      if (requireAccountAccess !== null) await requireAccountAccess(uid);
      // The read follows the insert on one primary-started D1 session.
      // An ambiguous/failed write never returns a UID or an auth success.
      const session = db.withSession('first-primary');
      const inserted = await session.prepare(`
        INSERT INTO auth_principals(uid, status, verified_at_ms, auth_epoch)
        VALUES (?, 'active', ${D1_NOW_MS}, 1)
        ON CONFLICT(uid) DO NOTHING
      `).bind(uid).run();
      if (inserted?.success !== true
        || ![0, 1].includes(inserted.meta?.changes)
        || (requireNewLogBookAccount && inserted.meta.changes !== 1)) {
        throw new Error('unproven-insert');
      }
      const principal = await session.prepare(`
        SELECT uid, status, verified_at_ms, auth_epoch, ${D1_NOW_MS} AS observed_at_ms
        FROM auth_principals WHERE uid = ?
      `).bind(uid).first();
      if (principal?.uid !== uid || principal.status !== 'active'
        || !Number.isSafeInteger(principal.verified_at_ms)
        || !Number.isSafeInteger(principal.observed_at_ms)
        || principal.verified_at_ms <= 0 || principal.verified_at_ms > principal.observed_at_ms
        || !Number.isSafeInteger(principal.auth_epoch)
        || principal.auth_epoch < 1) {
        throw new Error('principal-not-active');
      }
      // The provider identity is recoverable for account deletion only after
      // a verified OIDC callback. A required enrollment failure must prevent
      // session issuance; never leave an authenticated owner undeletable.
      if (ensureErasureTarget !== null) {
        if (typeof ensureErasureTarget !== 'function') throw new Error('invalid-erasure-writer');
        await ensureErasureTarget(db, { uid, subject: identity.subject, authEpoch: principal.auth_epoch });
      }
      return Object.freeze({ uid });
    } catch {
      throw new KindePrincipalProvisionError();
    }
  };
}
