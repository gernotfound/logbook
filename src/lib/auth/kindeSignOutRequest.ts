import { readBrowserValueStrict } from '../sync/browserStorage';
import { KindeCandidateBoundaryError } from './kindeCandidateClient';

/** «Esci» removes the account copy from this device (PO 2026-12-28). A session
 * that merely expires, is replaced or cannot be verified removes nothing: only
 * the request left here by the person who pressed the button authorizes it.
 * The request survives a lost answer and a closed app until it is settled. */
export const KINDE_SIGN_OUT_REQUEST = 'logbook:kinde:sign-out-request:v1';
const REQUEST = /^(k_[A-Za-z0-9_-]{43}):[a-f0-9]{32}(?::([a-f0-9]{64})(?::(checked))?)?$/;

export type SignOutRequest = Readonly<{ uid: string; raw: string; copyProof?: string; checked?: true }>;

export function readKindeSignOutRequest(): SignOutRequest | null {
    const raw = readBrowserValueStrict(KINDE_SIGN_OUT_REQUEST);
    const parsed = raw === null ? null : REQUEST.exec(raw);
    if (raw === null || !parsed?.[1]) return null;
    const [, uid, copyProof, checked] = parsed;
    return { uid: uid!, raw, ...(copyProof && { copyProof }), ...(checked && { checked: true }) };
}

export function hasKindeSignOutRequest(): boolean {
    try { return readKindeSignOutRequest() !== null; } catch { return false; }
}

/** Held from the request to the end of its attempt, across tabs. */
export async function withKindeSignOutLock<T>(options: LockOptions, work: (held: boolean) => Promise<T>): Promise<T> {
    if (typeof navigator === 'undefined' || !navigator.locks?.request) throw new KindeCandidateBoundaryError();
    return navigator.locks.request(KINDE_SIGN_OUT_REQUEST, options, lock => work(lock !== null));
}

/** A request whose attempt is over. Take it before asking the server who is
 * signed in: an answer older than the attempt would prove nothing. */
export async function observeKindeSignOutRequest(): Promise<SignOutRequest | null> {
    if (!hasKindeSignOutRequest()) return null;
    return withKindeSignOutLock({ mode: 'exclusive', ifAvailable: true }, async held => held ? readKindeSignOutRequest() : null);
}
