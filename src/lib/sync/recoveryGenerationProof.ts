/** Comparison metadata from a successful guarded first-party read.
 * Absence cannot attest continuity; malformed metadata is not absence.
 * It carries no authorization and must never be accepted from request input.
 */
export function readRecoveryGenerationProof(headers: Headers): number | undefined {
    const raw = headers.get('X-Logbook-Recovery-Generation');
    if (raw === null) return undefined;
    if (!/^[1-9]\d{0,15}$/.test(raw) || !Number.isSafeInteger(Number(raw))
        || !/^application\/json(?:\s*;|$)/i.test(headers.get('content-type') ?? '')
        || !headers.get('cache-control')?.toLowerCase().split(',').some(value => value.trim() === 'no-store')) {
        throw new Error('Invalid Recovery generation proof');
    }
    return Number(raw);
}
