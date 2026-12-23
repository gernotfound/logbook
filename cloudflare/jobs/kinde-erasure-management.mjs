import { deriveKindeOwnerId, validKindeIssuer, validKindeSubject } from '../auth/kinde-owner-id.mjs';
import { boundedKindeManagementJson } from './kinde-management-json.mjs';

const MANAGEMENT_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.kinde\.com$/;
const MAX_ACK_BYTES = 2048;
const MAX_PROFILE_LOOKUP_BYTES = 16 * 1024;

/** @param {unknown} accessToken @returns {accessToken is string} */
function validAccessToken(accessToken) {
  return typeof accessToken === 'string' && accessToken.length <= 8192 && /^[A-Za-z0-9._~-]+$/.test(accessToken);
}

/** @param {URL} url @param {'DELETE' | 'GET'} method @param {string} accessToken */
function managementRequest(url, method, accessToken) {
  return new Request(url, {
    method,
    headers: { Authorization: 'Bearer ' + accessToken, Accept: 'application/json' },
    cache: 'no-store',
    // Workers supports manual redirects. Never forward authorization to
    // a redirect target, and treat the 3xx response as unconfirmed.
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
}

/** @param {string} issuer @param {string} subject */
function lookupUrl(issuer, subject) {
  const url = new URL('/api/v1/users', issuer);
  url.searchParams.set('user_id', subject);
  url.searchParams.set('page_size', '1');
  return url;
}

/**
 * Only an exhausted, exact-ID filtered result proves lookup absence.
 * @param {typeof fetch} fetchImpl @param {Request} request @param {string} subject
 * @returns {Promise<{presence: 'present' | 'absent' | 'unconfirmed', profile: any}>}
 */
async function readExactUser(fetchImpl, request, subject) {
  const unconfirmed = { presence: /** @type {const} */ ('unconfirmed'), profile: null };
  try {
    const body = await boundedKindeManagementJson(await fetchImpl(request), MAX_PROFILE_LOOKUP_BYTES, request.signal);
    // Kinde reports an empty result as an explicit null. A missing field stays unconfirmed.
    const users = body?.users === null ? [] : body?.users;
    if (body?.code !== 'OK' || typeof body.message !== 'string' || !Array.isArray(users)) return unconfirmed;
    if (users.length === 1 && users[0]?.id === subject) {
      return { presence: 'present', profile: users[0] };
    }
    return users.length === 0 && (body.next_token == null || body.next_token === '')
      ? { presence: 'absent', profile: null } : unconfirmed;
  } catch { return unconfirmed; }
}

/**
 * Read-only lookup for the operator Workflow. It cannot send a DELETE: that
 * request exists only behind the terminal fence of createKindeErasureManagement.
 * @param {{issuer: string, subject: string, accessToken: string, fetchImpl: typeof fetch}} input
 */
export async function lookupKindeUser({ issuer, subject, accessToken, fetchImpl }) {
  if (!validKindeIssuer(issuer) || !MANAGEMENT_HOST.test(new URL(issuer).hostname)
    || !validKindeSubject(subject) || !validAccessToken(accessToken)) {
    throw new Error('kinde-erasure-management-unavailable');
  }
  return readExactUser(fetchImpl, managementRequest(lookupUrl(issuer, subject), 'GET', accessToken), subject);
}

/**
 * Candidate Management API transport. An acknowledgement is evidence about
 * the provider request only. It is not a durable account erasure receipt.
 * The job must independently prove the application erasure and hold its
 * terminal fence immediately before the outbound request.
 *
 * @param {{
 *   issuer: string,
 *   fetchImpl: typeof fetch,
 *   proveTerminalFence: (uid: string) => Promise<boolean>,
 * }} configuration
 */
export function createKindeErasureManagement({ issuer, fetchImpl, proveTerminalFence }) {
  if (!validKindeIssuer(issuer) || !MANAGEMENT_HOST.test(new URL(issuer).hostname)
    || typeof fetchImpl !== 'function' || typeof proveTerminalFence !== 'function') {
    throw new Error('kinde-erasure-management-unavailable');
  }
  /**
   * @param {{uid: string, subject: string, accessToken: string}} target
   * @param {'DELETE' | 'GET'} method
   */
  async function authorizedRequest({ uid, subject, accessToken }, method) {
    try {
      if (await deriveKindeOwnerId(issuer, subject) !== uid
        || !validAccessToken(accessToken)) return null;
      const url = method === 'DELETE' ? new URL('/api/v1/user', issuer) : lookupUrl(issuer, subject);
      if (method === 'DELETE') {
        url.searchParams.set('id', subject);
        url.searchParams.set('is_delete_profile', 'true');
      }
      if (await proveTerminalFence(uid) !== true) return null;
      return managementRequest(url, method, accessToken);
    } catch { return null; }
  }

  return {
    /** @param {Parameters<typeof authorizedRequest>[0]} target */
    async requestErasure(target) {
      const request = await authorizedRequest(target, 'DELETE');
      if (!request) return 'withheld';
      try {
        const body = await boundedKindeManagementJson(await fetchImpl(request), MAX_ACK_BYTES, request.signal);
        return body?.code === 'OK' && typeof body.message === 'string'
          ? 'acknowledged' : 'unconfirmed';
      } catch { return 'unconfirmed'; }
    },
    /** @param {Parameters<typeof authorizedRequest>[0]} target */
    async readPresence(target) {
      const request = await authorizedRequest(target, 'GET');
      if (!request) return 'withheld';
      // Absence alone is not terminal: the job still needs app erasure and
      // either provider evidence of its DELETE or a confirmed operator order.
      return (await readExactUser(fetchImpl, request, target.subject)).presence;
    },
  };
}
