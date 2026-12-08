import { fetchHealthDataErasureReceipt } from './healthDataErasureTransport';
import type { User } from 'firebase/auth';
import { auth, ensureAppCheck } from './firebase';
import { getLimitedUseAppCheckToken } from './appCheck';
import { captureSession, isCurrentSession } from './sync/session';

// Acquiring fresh credentials is separate from the owner/session guard:
// callers must revalidate the captured session before dispatching HTTP.
async function erasureRequestHeaders(user: User): Promise<{ authorization: string; 'x-firebase-appcheck': string }> {
  await ensureAppCheck();
  const token = await getLimitedUseAppCheckToken();
  if (!token) throw new Error('Verifica App Check non disponibile.');
  const idToken = await user.getIdToken(true);
  return { authorization: 'Bearer ' + idToken, 'x-firebase-appcheck': token };
}

/**
 * Second, non-destructive trusted read required at the local purge boundary.
 * Old receipts are valid for status history, NOT for deleting a newer archive.
 */
export async function assertCurrentHealthDataErasureCompleted(uid: string): Promise<void> {
  const session = captureSession();
  const user = auth.currentUser;
  if (!user || user.uid !== uid || session.owner !== 'user:' + uid || !isCurrentSession(session)) {
    throw new Error('Proprietario della cancellazione dati non verificabile.');
  }
  const headers = await erasureRequestHeaders(user);
  if (!isCurrentSession(session) || auth.currentUser?.uid !== uid) {
    throw new Error('Sessione cambiata prima della pulizia locale.');
  }
  const value = await fetchHealthDataErasureReceipt(headers);
  if (!value || typeof value !== 'object'
    || (value as { status?: unknown }).status !== 'complete'
    || (value as { complete?: unknown }).complete !== true
    || (value as { localPurgeAuthorized?: unknown }).localPurgeAuthorized !== true) {
    throw new Error('La cancellazione cloud non è verificata per l’attuale consenso. I dati locali restano conservati.');
  }
  if (!isCurrentSession(session) || auth.currentUser?.uid !== uid) {
    throw new Error('Sessione cambiata prima della pulizia locale.');
  }
}
