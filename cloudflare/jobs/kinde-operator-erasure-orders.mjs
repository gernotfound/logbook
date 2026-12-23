import { D1_NOW_MS } from '../sql/d1-time.mjs';
import { requireIndependentAccountErasureDenial } from '../recovery/account-erasure-denials.mjs';
import { readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';
import { QUALIFIED_INTENT_COLUMNS, intentFromRow, operatorReceiptHash } from './kinde-erasure-intent.mjs';

const UID = /^k_[A-Za-z0-9_-]{43}$/;
const HASH = /^[a-f0-9]{64}$/;
export const ABSENCE_INTERVAL_MS = 3_600_000;
export const OPERATOR_REASONS = Object.freeze(['user-request', 'terms-violation', 'residual', 'other']);

const ORDER_COLUMNS = `o.order_hash, o.reason, o.ordered_at_ms, o.execute_after_ms, o.cancelled_at_ms,
  o.started_at_ms, o.absent_first_at_ms, o.absent_confirmed_at_ms, o.completed_at_ms AS order_completed_at_ms`;
// One primary snapshot per account. It never contains a session, a key or an
// email; the sealed provider reference is opened only by the calling Worker.
const ACCOUNT_COLUMNS = `p.uid, p.status, p.auth_epoch, ${D1_NOW_MS} AS now_ms,
  t.format_version AS target_version, t.key_id AS target_key_id, t.iv AS target_iv, t.ciphertext AS target_ciphertext,
  ${QUALIFIED_INTENT_COLUMNS.replace('i.uid', 'i.uid AS intent_uid').replace('i.auth_epoch', 'i.auth_epoch AS intent_epoch')},
  x.uid AS provider_uid, x.delete_started_at_ms, x.delete_acknowledged_at_ms, c.completed_at_ms,
  (SELECT COUNT(*) FROM sync_documents d WHERE d.uid = p.uid) AS documents`;
const ACCOUNT_JOINS = `
  LEFT JOIN kinde_erasure_targets t ON t.uid = p.uid
  LEFT JOIN kinde_account_erasure_intents i ON i.uid = p.uid
  LEFT JOIN kinde_account_erasure_provider_progress x ON x.uid = p.uid
  LEFT JOIN kinde_account_erasure_completions c ON c.uid = p.uid`;

/** @param {any} db */
function primary(db) { return db.withSession('first-primary'); }

/** The Workflow instance identifies the order: a retried or restarted
 * instance finds its own order, also when it was cancelled, and never
 * suspends the account twice.
 * @param {string} uid @param {string} instanceId */
export async function operatorOrderHash(uid, instanceId) {
  if (!UID.test(uid) || typeof instanceId !== 'string' || instanceId.length < 1 || instanceId.length > 256) {
    throw new TypeError('invalid-operator-order');
  }
  const bytes = new TextEncoder().encode(JSON.stringify(['thelogbook:operator-order:v1', uid, instanceId]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Account with its open (not cancelled) order, if any.
 * @param {any} db @param {string} uid */
export async function readOperatorAccount(db, uid) {
  if (!UID.test(uid)) throw new TypeError('invalid-operator-order');
  return primary(db).prepare(`
    SELECT ${ACCOUNT_COLUMNS}, ${ORDER_COLUMNS} FROM auth_principals p ${ACCOUNT_JOINS}
    LEFT JOIN kinde_operator_erasure_orders o ON o.uid = p.uid AND o.cancelled_at_ms IS NULL
    WHERE p.uid = ?
  `).bind(uid).first();
}

/** @param {any} db @param {string} orderHash */
export async function readOperatorOrder(db, orderHash) {
  if (!HASH.test(orderHash)) throw new TypeError('invalid-operator-order');
  return primary(db).prepare(`
    SELECT ${ACCOUNT_COLUMNS}, ${ORDER_COLUMNS} FROM kinde_operator_erasure_orders o
    JOIN auth_principals p ON p.uid = o.uid ${ACCOUNT_JOINS}
    WHERE o.order_hash = ?
  `).bind(orderHash).first();
}

/** Bounded keyset page of accounts that are not deleted.
 * @param {any} db @param {string | null} after @param {number} limit */
export async function listOperatorAccounts(db, after, limit) {
  if ((after !== null && !UID.test(after)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    throw new TypeError('invalid-operator-order');
  }
  const page = await primary(db).prepare(`
    SELECT ${ACCOUNT_COLUMNS}, ${ORDER_COLUMNS} FROM auth_principals p ${ACCOUNT_JOINS}
    LEFT JOIN kinde_operator_erasure_orders o ON o.uid = p.uid AND o.cancelled_at_ms IS NULL
    WHERE p.uid > ? AND p.status != 'deleted' ORDER BY p.uid LIMIT ?
  `).bind(after ?? '', limit).all();
  if (page?.success !== true || !Array.isArray(page.results)) throw new Error('operator-order-unavailable');
  return page.results;
}

/** Permanent register, newest first. @param {any} db @param {number} limit */
export async function listOperatorOrders(db, limit) {
  const page = await primary(db).prepare(`
    SELECT o.uid, ${ORDER_COLUMNS} FROM kinde_operator_erasure_orders o
    ORDER BY o.ordered_at_ms DESC, o.order_hash LIMIT ?
  `).bind(limit).all();
  if (page?.success !== true || !Array.isArray(page.results)) throw new Error('operator-order-unavailable');
  return page.results;
}

/**
 * Place an order for the exact account state that was confirmed. SQL suspends
 * access in the same write. Only the primary readback decides the outcome.
 * @param {any} db
 * @param {{uid: string, orderHash: string, reason: string, authEpoch: number, status: string}} order
 * @returns {Promise<any | null>} the order row, or null when it was refused
 */
export async function placeOperatorOrder(db, { uid, orderHash, reason, authEpoch, status }) {
  if (!UID.test(uid) || !HASH.test(orderHash) || !OPERATOR_REASONS.includes(reason)
    || !Number.isSafeInteger(authEpoch) || authEpoch < 1 || !['active', 'disabled'].includes(status)) {
    throw new TypeError('invalid-operator-order');
  }
  try {
    await primary(db).prepare(`
      INSERT INTO kinde_operator_erasure_orders (order_hash, uid, reason, ordered_at_ms, execute_after_ms)
      SELECT ?, p.uid, ?, ${D1_NOW_MS}, ${D1_NOW_MS} +
        CASE ? WHEN 'user-request' THEN 0 WHEN 'residual' THEN ${ABSENCE_INTERVAL_MS} ELSE 604800000 END
      FROM auth_principals p WHERE p.uid = ? AND p.auth_epoch = ? AND p.status = ?
        AND NOT EXISTS (SELECT 1 FROM kinde_operator_erasure_orders WHERE order_hash = ?)
    `).bind(orderHash, reason, reason, uid, authEpoch, status, orderHash).run();
  } catch { /* A fence refusal and a lost reply are told apart by the readback. */ }
  return readOperatorOrder(db, orderHash);
}

/** Cancel only while nothing irreversible has started.
 * @param {any} db @param {string} orderHash */
export async function cancelOperatorOrder(db, orderHash) {
  try {
    await primary(db).prepare(`
      UPDATE kinde_operator_erasure_orders SET cancelled_at_ms = ${D1_NOW_MS}
      WHERE order_hash = ? AND cancelled_at_ms IS NULL AND started_at_ms IS NULL AND completed_at_ms IS NULL
    `).bind(orderHash).run();
  } catch { /* The readback decides. */ }
  return readOperatorOrder(db, orderHash);
}

/** Start a due order unless another one is still executing.
 * @param {any} db @param {string} orderHash */
export async function startOperatorOrder(db, orderHash) {
  try {
    await primary(db).prepare(`
      UPDATE kinde_operator_erasure_orders SET started_at_ms = ${D1_NOW_MS}
      WHERE order_hash = ? AND started_at_ms IS NULL AND cancelled_at_ms IS NULL AND completed_at_ms IS NULL
        AND execute_after_ms <= ${D1_NOW_MS} AND (reason != 'residual' OR absent_confirmed_at_ms IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM kinde_operator_erasure_orders busy
          WHERE busy.started_at_ms IS NOT NULL AND busy.completed_at_ms IS NULL)
    `).bind(orderHash).run();
  } catch { /* The readback decides. */ }
  return readOperatorOrder(db, orderHash);
}

/**
 * Absences observed before a DELETE say nothing about its result, so an
 * attempted DELETE needs two new ones.
 * @param {any} order
 */
export function absenceIsCurrent(order) {
  return order.absent_first_at_ms !== null
    && (order.delete_started_at_ms === null || order.absent_first_at_ms >= order.delete_started_at_ms);
}

/** Record one conclusive lookup. A sighting clears earlier absences.
 * @param {any} db @param {any} order @param {'present' | 'absent'} presence */
export async function recordOperatorPresence(db, order, presence) {
  const session = primary(db);
  const open = 'order_hash = ? AND cancelled_at_ms IS NULL AND completed_at_ms IS NULL';
  try {
    if (presence === 'present') {
      await session.prepare(`UPDATE kinde_operator_erasure_orders
        SET absent_first_at_ms = NULL, absent_confirmed_at_ms = NULL WHERE ${open}`).bind(order.order_hash).run();
    } else if (!absenceIsCurrent(order)) {
      await session.prepare(`UPDATE kinde_operator_erasure_orders
        SET absent_first_at_ms = ${D1_NOW_MS}, absent_confirmed_at_ms = NULL WHERE ${open}
      `).bind(order.order_hash).run();
    } else if (order.absent_confirmed_at_ms === null) {
      await session.prepare(`UPDATE kinde_operator_erasure_orders SET absent_confirmed_at_ms = ${D1_NOW_MS}
        WHERE ${open} AND absent_first_at_ms = ? AND absent_first_at_ms + ${ABSENCE_INTERVAL_MS} <= ${D1_NOW_MS}
      `).bind(order.order_hash, order.absent_first_at_ms).run();
    }
  } catch { /* The readback decides. */ }
  return readOperatorOrder(db, order.order_hash);
}

/**
 * Hand a started order to the existing CF-06 engine. The scheduled Worker
 * alone arms the independent denial, erases data and contacts Kinde last.
 * An intent that already exists (owner request or inactivity) is kept.
 * @param {any} db @param {any} recoveryDb @param {any} order @param {number} generation
 */
export async function recordOperatorErasureIntent(db, recoveryDb, order, generation) {
  if (!db || !recoveryDb || db === recoveryDb) throw new Error('operator-order-unavailable');
  await readOpenRecoveryGeneration(recoveryDb, generation);
  const receipt = await operatorReceiptHash(order.uid, order.auth_epoch, order.order_hash, generation);
  try {
    await primary(db).prepare(`
      INSERT INTO kinde_account_erasure_intents (uid, auth_epoch, receipt_hash, confirmed_at_ms, operator_order_hash)
      SELECT p.uid, p.auth_epoch, ?, ${D1_NOW_MS}, o.order_hash
      FROM kinde_operator_erasure_orders o JOIN auth_principals p ON p.uid = o.uid
      WHERE o.order_hash = ? AND o.started_at_ms IS NOT NULL AND o.completed_at_ms IS NULL
        AND p.status = 'active' AND p.auth_epoch = ?
        AND NOT EXISTS (SELECT 1 FROM kinde_account_erasure_intents WHERE uid = p.uid)
    `).bind(receipt, order.order_hash, order.auth_epoch).run();
  } catch { /* The readback decides. */ }
  const current = await readOperatorOrder(db, order.order_hash);
  if (current?.intent_uid !== order.uid) throw new Error('operator-order-unavailable');
  return current;
}

/**
 * Terminal server proof, the same facts required by the scheduled engine:
 * completion, deleted principal, no provider reference and no ciphertext,
 * plus the independent denial that keeps the account closed after a restore.
 * @param {any} recoveryDb @param {any} order @param {number} generation
 */
export async function proveOperatorErasure(recoveryDb, order, generation) {
  const intent = intentFromRow({ ...order, uid: order.intent_uid, auth_epoch: order.intent_epoch });
  if (!intent || intent.uid !== order.uid || order.status !== 'deleted'
    || !Number.isSafeInteger(order.completed_at_ms) || order.completed_at_ms !== order.order_completed_at_ms
    || order.target_version !== null || order.documents !== 0) throw new Error('operator-order-unproven');
  await requireIndependentAccountErasureDenial(recoveryDb, intent, generation);
  return order.completed_at_ms;
}
