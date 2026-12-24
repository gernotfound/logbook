import { deriveKindeOwnerId, validKindeSubject } from '../auth/kinde-owner-id.mjs';
import { readOpenRecoveryGeneration } from '../recovery/independent-owner-fence.mjs';
import { pinnedRecoveryGeneration } from './erasure-recovery-pin.mjs';
import { lookupKindeUser } from './kinde-erasure-management.mjs';
import { createKindeErasureProviderRuntime } from './kinde-erasure-provider-runtime.mjs';
import { KINDE_ERASURE_TARGET_FORMAT } from './kinde-erasure-target.mjs';
import {
  ABSENCE_INTERVAL_MS, absenceIsCurrent, cancelOperatorOrder, listOperatorAccounts, listOperatorOrders,
  operatorOrderHash, placeOperatorOrder, proveOperatorErasure, readOperatorAccount, readOperatorOrder,
  recordOperatorErasureIntent, recordOperatorPresence, startOperatorOrder,
} from './kinde-operator-erasure-orders.mjs';

// Operator-facing vocabulary is Italian: these values are typed and read in
// the Cloudflare dashboard. Everything persisted uses the SQL vocabulary.
const REASONS = Object.freeze({ 'richiesta-utente': 'user-request', violazione: 'terms-violation', altro: 'other' });
const REASON_LABELS = Object.freeze({ ...Object.fromEntries(Object.entries(REASONS).map(([k, v]) => [v, k])),
  residual: 'residuo' });
const ACTIONS = Object.freeze({
  controlla: ['utente'], elimina: ['utente', 'codice', 'motivo'], annulla: ['utente'], riprendi: ['utente'],
  residui: ['dopo'], registro: [],
});
const UID = /^k_[A-Za-z0-9_-]{43}$/;
const CODE = /^([0-9a-z]{8,10})-([0-9a-f]{16})$/;
const CODE_TTL_MS = 30 * 60_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const RESIDUE_PAGE = 8;
const RESIDUE_PAGES = 2;
const REGISTER_LIMIT = 100;
// Two entries per round (work and sleep) stay far below the 1,024 steps of
// the Free plan even if sleeps were counted.
const MAX_ROUNDS = 400;
const MAX_CONSECUTIVE_FAILURES = 24;
const STEP = Object.freeze({
  retries: { limit: 4, delay: '20 seconds', backoff: /** @type {const} */ ('exponential') }, timeout: '2 minutes',
});

/**
 * @typedef {{
 *   do: (name: string, config: typeof STEP, callback: () => Promise<any>) => Promise<any>,
 *   sleep: (name: string, durationMs: number) => Promise<void>,
 * }} WorkflowStep
 */

/** @param {number | null} ms */
function when(ms) {
  return ms === null ? null : new Intl.DateTimeFormat('it-IT', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome',
  }).format(new Date(ms)) + ' (ora di Roma)';
}

/** Enough to recognize an account, never the full address.
 * @param {unknown} email */
export function maskEmail(email) {
  const match = typeof email === 'string' && email.length <= 320
    ? /^([^@\s])[^@\s]*@([^@\s.])[^@\s]*\.([A-Za-z]{2,24})$/.exec(email) : null;
  return match ? `${match[1]}***@${match[2]}***.${match[3]}` : null;
}

/** @param {unknown} payload */
export function parseOperatorRequest(payload) {
  const invalid = motivo => ({ errore: motivo });
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return invalid('Scrivi una richiesta JSON, per esempio {"azione":"residui"}.');
  }
  const request = /** @type {Record<string, unknown>} */ (payload);
  const { azione } = request;
  if (typeof azione !== 'string' || !Object.hasOwn(ACTIONS, azione)) {
    return invalid('Azione non riconosciuta. Azioni disponibili: ' + Object.keys(ACTIONS).join(', ') + '.');
  }
  // A misspelled field must not be ignored: it could be the reason or code.
  const extra = Object.keys(request).filter(key => key !== 'azione' && !ACTIONS[azione].includes(key));
  if (extra.length) return invalid('La richiesta contiene campi non previsti per questa azione.');
  if (ACTIONS[azione].includes('utente')
    && (typeof request.utente !== 'string' || (!UID.test(request.utente) && !validKindeSubject(request.utente)))) {
    return invalid('Campo "utente" mancante o non valido: usa l’ID Kinde (kp_…) o l’ID interno (k_…).');
  }
  if (azione === 'elimina') {
    if (typeof request.codice !== 'string' || !CODE.test(request.codice)) {
      return invalid('Campo "codice" mancante o non valido: ottienilo prima con l’azione "controlla".');
    }
    if (request.motivo !== undefined && (typeof request.motivo !== 'string'
      || (!Object.hasOwn(REASONS, request.motivo) && request.motivo !== REASON_LABELS.residual))) {
      return invalid('Motivo non valido. Motivi disponibili: ' + Object.keys(REASONS).join(', ') + '.');
    }
  }
  if (request.dopo !== undefined && (typeof request.dopo !== 'string' || !UID.test(request.dopo))) {
    return invalid('Campo "dopo" non valido: usa il valore "successivo" della pagina precedente.');
  }
  return { azione, utente: request.utente, codice: request.codice, motivo: request.motivo, dopo: request.dopo ?? null };
}

/**
 * Binds the order to the state just shown to the operator. It prevents
 * mistakes and stale confirmations; access control belongs to Cloudflare.
 * @param {any} view @param {number} generation @param {number} issuedAtMs
 */
async function confirmationCode(view, generation, issuedAtMs) {
  const bytes = new TextEncoder().encode(JSON.stringify(['thelogbook:operator-confirmation:v1', view.uid,
    view.epoch, view.status, view.hasIntent, view.presence, generation, issuedAtMs]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return issuedAtMs.toString(36) + '-'
    + Array.from(digest.subarray(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** @param {any} env @param {typeof createKindeErasureProviderRuntime} createProvider */
async function openContext(env, createProvider) {
  const generation = pinnedRecoveryGeneration(env);
  if (generation === null || !env.DB || !env.RECOVERY_DB || env.DB === env.RECOVERY_DB) {
    throw new Error('operator-erasure-not-configured');
  }
  await readOpenRecoveryGeneration(env.RECOVERY_DB, generation);
  return { db: env.DB, recoveryDb: env.RECOVERY_DB, generation, provider: await createProvider(env) };
}

/** @param {any} provider @param {string} user */
async function ownerId(provider, user) {
  return UID.test(user) ? user : deriveKindeOwnerId(provider.issuer, user);
}

/** @param {any} provider @param {any} row @param {string} [accessToken] */
async function lookup(provider, row, accessToken) {
  const subject = await provider.codec.open(row.uid, {
    format: KINDE_ERASURE_TARGET_FORMAT, version: row.target_version, keyId: row.target_key_id,
    uid: row.uid, iv: row.target_iv, ciphertext: row.target_ciphertext,
  });
  return lookupKindeUser({ issuer: provider.issuer, fetchImpl: provider.fetchImpl, subject,
    accessToken: accessToken ?? await provider.accessToken() });
}

/** @param {any} provider @param {any} row @param {string} [accessToken] */
async function inspect(provider, row, accessToken) {
  const found = row.target_version === null
    ? { presence: 'unconfirmed', profile: null } : await lookup(provider, row, accessToken);
  return { uid: row.uid, epoch: row.auth_epoch, status: row.status, hasIntent: row.intent_uid !== null,
    presence: found.presence, email: maskEmail(found.profile?.email),
    createdAtMs: Number.isFinite(Date.parse(found.profile?.created_on)) ? Date.parse(found.profile.created_on) : null };
}

/** @param {any} view @param {any} row */
function orderable(view, row) {
  if (row.order_hash !== null || row.target_version === null) return false;
  return view.presence === 'absent'
    ? (view.status === 'active' && !view.hasIntent) || (view.status === 'disabled' && view.hasIntent)
    : view.presence === 'present' && view.status === 'active' && !view.hasIntent;
}

/** @param {any} row */
function describeState(row) {
  if (row.status === 'deleted') return 'eliminato';
  if (row.order_hash !== null) {
    return row.started_at_ms === null ? 'sospeso, eliminazione programmata' : 'eliminazione in corso';
  }
  if (row.intent_uid !== null) return 'eliminazione già avviata';
  return row.status === 'active' ? 'attivo' : 'disabilitato';
}

/** @param {any} view @param {any} row @param {number} generation @param {number} nowMs */
async function report(view, row, generation, nowMs) {
  const canOrder = orderable(view, row);
  return {
    utente: view.uid, stato: describeState(row),
    kinde: { present: 'presente', absent: 'assente', unconfirmed: 'non verificabile adesso' }[view.presence],
    email: view.email, creatoIl: when(view.createdAtMs), documentiCifrati: row.documents,
    ...(row.order_hash === null ? {} : { eliminazioneDal: when(row.execute_after_ms) }),
    ...(canOrder ? { perEliminare: { azione: 'elimina', utente: view.uid,
      codice: await confirmationCode(view, generation, nowMs),
      motivo: view.presence === 'absent' ? REASON_LABELS.residual : 'SCRIVI: ' + Object.keys(REASONS).join(' | ') },
    codiceValidoFinoAlle: when(nowMs + CODE_TTL_MS) } : {}),
  };
}

/** Cancelling a residual order never revokes an erasure decided before it.
 * @param {string} status @param {string} open */
function cancellationNote(status, open) {
  return status === 'active' ? open
    : 'Annullato solo questo ordine: l’eliminazione decisa in precedenza resta valida e l’account resta bloccato.';
}

/** @param {any} env */
function pipelineEnabled(env) {
  return env.CF06_ERASURE_RUN_ENABLED === 'enabled' && env.CF06_PROVIDER_ERASURE_ENABLED === 'enabled';
}

/**
 * One bounded, repeatable unit of an order. It reads the durable state again
 * every time, so a crash, a restart and a second instance are equivalent.
 * @param {any} env @param {string} orderHash
 * @param {typeof createKindeErasureProviderRuntime} createProvider
 * @returns {Promise<{fase: string, stato?: string, attesaMs?: number | null, eliminatoMs?: number}>}
 */
async function advanceOperatorOrder(env, orderHash, createProvider = createKindeErasureProviderRuntime) {
  const { db, recoveryDb, generation, provider } = await openContext(env, createProvider);
  let order = await readOperatorOrder(db, orderHash);
  if (!order) throw new Error('operator-order-unavailable');
  if (order.cancelled_at_ms !== null) return { fase: 'annullato', stato: order.status };
  if (order.order_completed_at_ms !== null) {
    return { fase: 'eliminato', eliminatoMs: await proveOperatorErasure(recoveryDb, order, generation) };
  }

  const absenceConfirmed = absenceIsCurrent(order) && order.absent_confirmed_at_ms !== null;
  // Before the start only a residual order needs the witness. Afterwards it is
  // useful once the engine reached Kinde and has no acknowledgement yet.
  const needsWitness = !absenceConfirmed && (order.started_at_ms === null
    ? order.reason === 'residual' : order.provider_uid !== null && order.delete_acknowledged_at_ms === null);
  if (needsWitness && (!absenceIsCurrent(order)
    || order.now_ms >= order.absent_first_at_ms + ABSENCE_INTERVAL_MS)) {
    const { presence } = await lookup(provider, order);
    if (presence === 'unconfirmed') return { fase: 'attesa', attesaMs: 10 * MINUTE };
    order = await recordOperatorPresence(db, order, /** @type {'present' | 'absent'} */ (presence));
    if (presence === 'present' && order.started_at_ms === null) {
      // The shortened wait was granted only because Kinde had no such user.
      const cancelled = await cancelOperatorOrder(db, orderHash);
      if (cancelled.cancelled_at_ms === null) throw new Error('operator-order-unavailable');
      return { fase: 'ricomparso', stato: cancelled.status };
    }
  }

  if (order.started_at_ms === null) {
    if (order.reason === 'residual' && order.absent_confirmed_at_ms === null) {
      return { fase: 'attesa', attesaMs: Math.max(MINUTE,
        (order.absent_first_at_ms ?? order.now_ms) + ABSENCE_INTERVAL_MS - order.now_ms + 5000) };
    }
    if (order.now_ms < order.execute_after_ms) {
      return { fase: 'attesa', attesaMs: order.execute_after_ms - order.now_ms + 1000 };
    }
    // Never start what the scheduled engine is currently not allowed to finish.
    if (!pipelineEnabled(env)) return { fase: 'sospeso', attesaMs: HOUR };
    order = await startOperatorOrder(db, orderHash);
    if (order.cancelled_at_ms !== null) return { fase: 'annullato', stato: order.status };
    if (order.started_at_ms === null) return { fase: 'in-coda', attesaMs: 30 * MINUTE };
  }
  if (order.intent_uid === null) await recordOperatorErasureIntent(db, recoveryDb, order, generation);
  return { fase: 'in-corso', attesaMs: null };
}

/**
 * @param {{payload: unknown, instanceId: string}} event
 * @param {WorkflowStep} step
 * @param {any} env
 * @param {typeof createKindeErasureProviderRuntime} [createProvider]
 */
export async function runOperatorErasure(event, step, env, createProvider = createKindeErasureProviderRuntime) {
  const request = parseOperatorRequest(event.payload);
  if ('errore' in request) return { esito: 'richiesta-non-valida', spiegazione: request.errore };
  if (pinnedRecoveryGeneration(env) === null) {
    return { esito: 'non-configurato', spiegazione: 'Configurazione di sicurezza mancante. Nessuna modifica eseguita.' };
  }
  // Provider and database errors never reach the dashboard with their text.
  const safely = (name, work) => step.do(name, STEP, async () => {
    try { return await work(); } catch { throw new Error('Operazione non riuscita: ' + name); }
  });

  if (request.azione === 'registro') {
    return safely('leggi il registro', async () => {
      const { db } = await openContext(env, createProvider);
      const rows = await listOperatorOrders(db, REGISTER_LIMIT);
      return { esito: 'registro', ordini: rows.map(row => ({
        utente: row.uid, motivo: REASON_LABELS[row.reason], ordinatoIl: when(row.ordered_at_ms),
        risultato: row.order_completed_at_ms !== null ? 'eliminato' : row.cancelled_at_ms !== null ? 'annullato'
          : row.started_at_ms !== null ? 'in corso' : 'programmato',
        data: when(row.order_completed_at_ms ?? row.cancelled_at_ms ?? row.started_at_ms ?? row.execute_after_ms),
      })) };
    });
  }

  if (request.azione === 'residui') {
    const residui = [];
    let cursor = /** @type {string | null} */ (request.dopo);
    let controllati = 0;
    let nonVerificabili = 0;
    for (let page = 1; page <= RESIDUE_PAGES; page += 1) {
      const from = cursor;
      const result = await safely('cerca residui, pagina ' + page, async () => {
        const { db, generation, provider } = await openContext(env, createProvider);
        const rows = await listOperatorAccounts(db, from, RESIDUE_PAGE);
        const accessToken = rows.length ? await provider.accessToken() : '';
        const found = [];
        let unverified = 0;
        for (const row of rows) {
          const view = await inspect(provider, row, accessToken);
          if (view.presence === 'unconfirmed') unverified += 1;
          if (view.presence === 'absent') found.push(await report(view, row, generation, Date.now()));
        }
        return { found, unverified, count: rows.length, last: rows.at(-1)?.uid ?? null };
      });
      residui.push(...result.found);
      controllati += result.count;
      nonVerificabili += result.unverified;
      cursor = result.count === RESIDUE_PAGE ? result.last : null;
      if (cursor === null) break;
    }
    return { esito: 'residui', controllati, nonVerificabili, residui, successivo: cursor,
      spiegazione: cursor === null ? 'Controllo completato.'
        : 'Ci sono altri account: ripeti con {"azione":"residui","dopo":"' + cursor + '"}.' };
  }

  if (request.azione === 'controlla') {
    return safely('controlla account', async () => {
      const { db, generation, provider } = await openContext(env, createProvider);
      const row = await readOperatorAccount(db, await ownerId(provider, /** @type {string} */ (request.utente)));
      if (!row) return { esito: 'non-trovato', spiegazione: 'Nessun account TheLogBook con questo ID.' };
      return { esito: 'trovato', ...await report(await inspect(provider, row), row, generation, Date.now()) };
    });
  }

  if (request.azione === 'annulla') {
    return safely('annulla eliminazione', async () => {
      const { db, provider } = await openContext(env, createProvider);
      const row = await readOperatorAccount(db, await ownerId(provider, /** @type {string} */ (request.utente)));
      if (!row || row.order_hash === null) {
        return { esito: 'niente-da-annullare', spiegazione: 'Nessuna eliminazione programmata per questo account.' };
      }
      const order = await cancelOperatorOrder(db, row.order_hash);
      if (order?.cancelled_at_ms === null && order.started_at_ms === null && order.order_completed_at_ms === null) {
        throw new Error('operator-order-unavailable');
      }
      return order.cancelled_at_ms === null
        ? { esito: 'non-annullabile', spiegazione: 'L’eliminazione è già iniziata e non può più essere annullata.' }
        : { esito: 'annullato', utente: row.uid,
          spiegazione: cancellationNote(row.status, 'Nessun dato cancellato. L’utente può accedere di nuovo.') };
    });
  }

  const ordered = request.azione === 'elimina'
    ? await safely('verifica e sospendi account', async () => {
      const refused = (esito, spiegazione) => ({ rifiuto: { esito, spiegazione } });
      const { db, generation, provider } = await openContext(env, createProvider);
      const uid = await ownerId(provider, /** @type {string} */ (request.utente));
      const orderHash = await operatorOrderHash(uid, event.instanceId);
      // A retry after a lost reply, or a restarted instance, keeps its order.
      if (await readOperatorOrder(db, orderHash)) return { uid, orderHash };
      if (env.CF06_OPERATOR_ERASURE_ENABLED !== 'enabled') {
        return refused('interruttore-spento', 'Le nuove eliminazioni sono disattivate. Nessuna modifica eseguita.');
      }
      const row = await readOperatorAccount(db, uid);
      if (!row) return refused('non-trovato', 'Nessun account TheLogBook con questo ID.');
      if (row.order_hash !== null) {
        return refused('gia-programmata', 'Esiste già un’eliminazione per questo account. Usa "riprendi" o "annulla".');
      }
      const view = await inspect(provider, row);
      const [, issued] = /** @type {RegExpExecArray} */ (CODE.exec(/** @type {string} */ (request.codice)));
      const issuedAtMs = Number.parseInt(issued, 36);
      const age = Date.now() - issuedAtMs;
      if (!orderable(view, row) || age < -MINUTE || age > CODE_TTL_MS
        || await confirmationCode(view, generation, issuedAtMs) !== request.codice) {
        return refused('codice-non-valido',
          'Codice scaduto oppure account cambiato. Ripeti "controlla" e usa il nuovo codice. Nessuna modifica eseguita.');
      }
      const reason = view.presence === 'absent' ? 'residual' : REASONS[/** @type {string} */ (request.motivo)];
      if (!reason) return refused('motivo-mancante', 'Indica un motivo: ' + Object.keys(REASONS).join(', ') + '.');
      const order = await placeOperatorOrder(db, { uid, orderHash, reason, authEpoch: view.epoch, status: view.status });
      if (!order) throw new Error('operator-order-unavailable');
      return { uid, orderHash };
    })
    : await safely('riprendi eliminazione', async () => {
      const { db, provider } = await openContext(env, createProvider);
      const row = await readOperatorAccount(db, await ownerId(provider, /** @type {string} */ (request.utente)));
      return row && row.order_hash !== null ? { uid: row.uid, orderHash: row.order_hash }
        : { rifiuto: { esito: 'niente-da-riprendere', spiegazione: 'Nessuna eliminazione aperta per questo account.' } };
    });
  if ('rifiuto' in ordered) return ordered.rifiuto;

  const utente = ordered.uid;
  let failures = 0;
  let working = 0;
  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    let state;
    try {
      state = await safely('avanzamento ' + round, () => advanceOperatorOrder(env, ordered.orderHash, createProvider));
      failures = 0;
    } catch (error) {
      // An outage must not lose the follow-up; the order itself is durable.
      failures += 1;
      if (failures >= MAX_CONSECUTIVE_FAILURES) throw error;
      state = { fase: 'errore-temporaneo', attesaMs: HOUR };
    }
    if (state.fase === 'annullato') {
      return { esito: 'annullato', utente,
        spiegazione: cancellationNote(state.stato, 'Eliminazione annullata. Nessun dato cancellato.') };
    }
    if (state.fase === 'ricomparso') {
      return { esito: 'annullato', utente,
        spiegazione: cancellationNote(state.stato,
          'L’account risulta di nuovo presente su Kinde: eliminazione annullata per sicurezza.') };
    }
    if (state.fase === 'eliminato') {
      return { esito: 'eliminato', utente, completatoIl: when(state.eliminatoMs),
        spiegazione: 'Account Kinde, dati e chiavi eliminati, con prova del server.' };
    }
    if (state.fase === 'in-corso') working += 1;
    await step.sleep('attesa ' + round, state.attesaMs ?? (working <= 18 ? 10 * MINUTE : HOUR));
  }
  return { esito: 'serve-verifica', utente,
    spiegazione: 'Eliminazione non ancora conclusa. L’account resta bloccato: usa "riprendi" o chiedi una verifica.' };
}
