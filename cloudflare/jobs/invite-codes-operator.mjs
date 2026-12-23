import { INVITE_ALPHABET, inviteCodeHash } from '../auth/invite-codes.mjs';
import { D1_NOW_MS } from '../sql/d1-time.mjs';

// Operator-facing vocabulary is Italian: it is typed and read in the
// Cloudflare dashboard, the only place where codes can be managed.
const ACTIONS = Object.freeze({ crea: ['quanti'], elenco: [], revoca: ['numero'] });
const MAX_NEW = 20;
const LIST_LIMIT = 200;
const STEP = Object.freeze({
  retries: { limit: 4, delay: '10 seconds', backoff: /** @type {const} */ ('exponential') }, timeout: '1 minute',
});

function randomCode() {
  // 32 symbols divide a byte evenly: no modulo bias, 60 random bits.
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => INVITE_ALPHABET[byte % 32]).join('');
}

/** @param {number | null} ms */
function when(ms) {
  return ms === null ? null : new Intl.DateTimeFormat('it-IT', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome',
  }).format(new Date(ms)) + ' (ora di Roma)';
}

/** @param {any} row */
function state(row) {
  if (row.revoked_at_ms !== null) return 'revocato';
  if (row.uid !== null) return 'usato: collegato a un account';
  return row.first_entered_at_ms !== null ? 'inserito, nessun account creato' : 'mai usato';
}

/** @param {unknown} payload */
function parseRequest(payload) {
  const invalid = errore => ({ errore });
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return invalid('Scrivi una richiesta JSON, per esempio {"azione":"crea"}.');
  }
  const request = /** @type {Record<string, unknown>} */ (payload);
  const { azione } = request;
  if (typeof azione !== 'string' || !Object.hasOwn(ACTIONS, azione)) {
    return invalid('Azione non riconosciuta. Azioni disponibili: ' + Object.keys(ACTIONS).join(', ') + '.');
  }
  if (Object.keys(request).some(key => key !== 'azione' && !ACTIONS[azione].includes(key))) {
    return invalid('La richiesta contiene campi non previsti per questa azione.');
  }
  const quanti = request.quanti ?? 1;
  if (azione === 'crea' && (!Number.isInteger(quanti) || Number(quanti) < 1 || Number(quanti) > MAX_NEW)) {
    return invalid('Campo "quanti" non valido: scrivi un numero da 1 a ' + MAX_NEW + '.');
  }
  if (azione === 'revoca' && (!Number.isSafeInteger(request.numero) || Number(request.numero) < 1)) {
    return invalid('Campo "numero" mancante o non valido: lo trovi con {"azione":"elenco"}.');
  }
  return { azione, quanti: Number(quanti), numero: Number(request.numero) };
}

/**
 * @param {{payload: unknown}} event
 * @param {{do: (name: string, config: typeof STEP, callback: () => Promise<any>) => Promise<any>}} step
 * @param {any} env
 */
export async function runInviteCodes(event, step, env) {
  const request = parseRequest(event.payload);
  if ('errore' in request) return { esito: 'richiesta-non-valida', spiegazione: request.errore };
  // Database errors never reach the dashboard with their text.
  const safely = (name, work) => step.do(name, STEP, async () => {
    try { return await work(env.DB.withSession('first-primary')); }
    catch { throw new Error('Operazione non riuscita: ' + name); }
  });

  if (request.azione === 'crea') {
    // The codes are durable before the write, so a retry cannot leave valid
    // codes that were never shown.
    const codes = await safely('genera i codici', async () => Array.from({ length: request.quanti }, randomCode));
    return safely('salva i codici', async db => {
      const codici = [];
      for (const code of codes) {
        const hash = await inviteCodeHash(code);
        await db.prepare(`INSERT INTO invite_codes (code_hash, code_suffix, created_at_ms)
          VALUES (?, ?, ${D1_NOW_MS}) ON CONFLICT(code_hash) DO NOTHING`).bind(hash, code.slice(8)).run();
        const row = await db.prepare('SELECT invite_id FROM invite_codes WHERE code_hash = ?').bind(hash).first();
        codici.push({ numero: row.invite_id, codice: code.match(/.{4}/g).join('-') });
      }
      return { esito: 'creati', codici,
        spiegazione: 'Copia adesso i codici: nell’elenco vedrai solo il numero e gli ultimi 4 caratteri. Un codice per persona.' };
    });
  }

  if (request.azione === 'elenco') {
    return safely('leggi i codici', async db => {
      const { results } = await db.prepare(`SELECT invite_id, code_suffix, created_at_ms, first_entered_at_ms,
        revoked_at_ms, uid, linked_at_ms FROM invite_codes ORDER BY invite_id DESC LIMIT ${LIST_LIMIT}`).all();
      return { esito: 'elenco', codici: results.map(row => ({
        numero: row.invite_id, finisceCon: row.code_suffix, stato: state(row), creatoIl: when(row.created_at_ms),
        ...(row.uid === null ? {} : { account: row.uid, collegatoIl: when(row.linked_at_ms) }),
      })) };
    });
  }

  return safely('revoca il codice', async db => {
    await db.prepare(`UPDATE invite_codes SET revoked_at_ms = ${D1_NOW_MS}
      WHERE invite_id = ? AND uid IS NULL AND revoked_at_ms IS NULL`).bind(request.numero).run();
    const row = await db.prepare(`SELECT code_suffix, first_entered_at_ms, revoked_at_ms, uid
      FROM invite_codes WHERE invite_id = ?`).bind(request.numero).first();
    if (!row) return { esito: 'non-trovato', spiegazione: 'Nessun codice con questo numero.' };
    if (row.revoked_at_ms === null) {
      return { esito: 'non-revocabile', spiegazione: 'Il codice è già collegato a un account. '
        + 'Per togliere l’accesso va eliminato l’account con thelogbook-elimina-account.' };
    }
    return { esito: 'revocato', numero: request.numero, finisceCon: row.code_suffix,
      spiegazione: row.first_entered_at_ms === null ? 'Il codice non funziona più.'
        : 'Il codice non permette più di entrare da altri dispositivi né di creare un account. '
          + 'Chi lo aveva già inserito può ancora usare l’app come ospite sul proprio dispositivo.' };
  });
}
