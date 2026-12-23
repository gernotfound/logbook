import { createKindeLoginProofVerifier, KindeLoginProofError } from './kinde-login-proof.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { deriveKindeOwnerId } from './kinde-owner-id.mjs';
import { accountAcceptsInvite, linkInviteStatement } from './invite-codes.mjs';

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
 * The original guest registration admits a new principal and its immutable
 * intent digest in one D1 batch. Only a fresh, verified Kinde callback with
 * that SAME server-stored digest may resume an interrupted admission. This
 * cannot adopt an unrelated or previously existing LogBook account.
 *
 * A principal is created only in the transaction that links it to a personal
 * invite code (inviteHash). Without one the login is refused with the phase
 * 'invite' and leaves no principal, even if Kinde accepted the registration.
 * An existing account is refused in the same way when the code shown is
 * missing, revoked or linked to another account.
 */
export function createKindePrincipalProvisioner(
  configuration, keySet, ensureErasureTarget = null, requireAccountAccess = null,
) {
  if (requireAccountAccess !== null && typeof requireAccountAccess !== 'function') {
    throw new TypeError('invalid-kinde-principal-dependencies');
  }
  const verifyLoginProof = createKindeLoginProofVerifier(configuration, keySet);
  return async function provisionVerifiedPrincipal(db, oauthTokens, trustedNonce, guestRegistrationHash = null, inviteHash = null) {
    if (guestRegistrationHash !== null && (typeof guestRegistrationHash !== 'string'
      || !/^[a-f0-9]{64}$/.test(guestRegistrationHash))) throw new KindePrincipalProvisionError();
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
      if (typeof session.batch !== 'function') throw new Error('missing-atomic-batch');
      const invited = 'EXISTS (SELECT 1 FROM invite_codes WHERE uid = ?)';
      if (guestRegistrationHash === null) {
        const outcomes = await session.batch([
          linkInviteStatement(session, uid, inviteHash),
          session.prepare(`
            INSERT INTO auth_principals(uid, status, verified_at_ms, auth_epoch)
            SELECT ?, 'active', ${D1_NOW_MS}, 1 WHERE ${invited}
            ON CONFLICT(uid) DO NOTHING
          `).bind(uid, uid),
        ]);
        if (!Array.isArray(outcomes) || outcomes.length !== 2
          || outcomes.some(result => result?.success !== true
            || ![0, 1].includes(result.meta?.changes))) {
          throw new Error('unproven-insert');
        }
      } else {
        // D1 executes batch statements as ONE SQLite transaction. The
        // deferred FK permits the immutable witness to be inserted BEFORE
        // its principal, but only when no principal already exists. The
        // conditional principal INSERT then requires that exact witness.
        // This is independent of changes() or any client-claimed status.
        const outcomes = await session.batch([
          linkInviteStatement(session, uid, inviteHash),
          session.prepare(`
            INSERT INTO kinde_guest_registration_bindings(uid, guest_transfer_hash)
            SELECT ?, ? WHERE NOT EXISTS (
              SELECT 1 FROM auth_principals WHERE uid = ?
            ) AND ${invited} ON CONFLICT(uid) DO NOTHING
          `).bind(uid, guestRegistrationHash, uid, uid),
          session.prepare(`
            INSERT INTO auth_principals(uid, status, verified_at_ms, auth_epoch)
            SELECT ?, 'active', ${D1_NOW_MS}, 1
            WHERE EXISTS (
              SELECT 1 FROM kinde_guest_registration_bindings
              WHERE uid = ? AND guest_transfer_hash = ?
            ) ON CONFLICT(uid) DO NOTHING
          `).bind(uid, uid, guestRegistrationHash),
        ]);
        if (!Array.isArray(outcomes) || outcomes.length !== 3
          || outcomes.some(result => result?.success !== true
            || ![0, 1].includes(result.meta?.changes))
          || outcomes[1].meta.changes !== outcomes[2].meta.changes) {
          throw new Error('unproven-guest-admission');
        }
      }
      const principal = await session.prepare(`
        SELECT uid, status, verified_at_ms, auth_epoch, ${D1_NOW_MS} AS observed_at_ms
        FROM auth_principals WHERE uid = ?
      `).bind(uid).first();
      if ((!principal || principal.status === 'active') && !await accountAcceptsInvite(session, uid, inviteHash)) {
        throw new KindePrincipalProvisionError('invite');
      }
      if (principal?.uid !== uid || principal.status !== 'active'
        || !Number.isSafeInteger(principal.verified_at_ms)
        || !Number.isSafeInteger(principal.observed_at_ms)
        || principal.verified_at_ms <= 0 || principal.verified_at_ms > principal.observed_at_ms
        || !Number.isSafeInteger(principal.auth_epoch)
        || principal.auth_epoch < 1) {
        throw new Error('principal-not-active');
      }
      if (guestRegistrationHash !== null) {
        // An ambiguous previous callback may have inserted the principal,
        // but only the original server-bound intent can recover the admission.
        const binding = await session.prepare(`
          SELECT guest_transfer_hash FROM kinde_guest_registration_bindings
          WHERE uid = ?
        `).bind(uid).first();
        if (principal.auth_epoch !== 1
          || binding?.guest_transfer_hash !== guestRegistrationHash) {
          throw new Error('guest-registration-not-bound-to-new-principal');
        }
      }
      // The provider identity is recoverable for account deletion only after
      // a verified OIDC callback. A required enrollment failure must prevent
      // session issuance; never leave an authenticated owner undeletable.
      if (ensureErasureTarget !== null) {
        if (typeof ensureErasureTarget !== 'function') throw new Error('invalid-erasure-writer');
        await ensureErasureTarget(db, { uid, subject: identity.subject, authEpoch: principal.auth_epoch });
      }
      return Object.freeze({ uid });
    } catch (error) {
      if (error instanceof KindePrincipalProvisionError) throw error;
      throw new KindePrincipalProvisionError();
    }
  };
}
