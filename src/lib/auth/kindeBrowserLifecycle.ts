/** Appearance is device presentation only: no owner, consent, vault, replica
 * or journal authority reads this key. Unknown changes (including clear())
 * remain invalidations rather than being silently classified as harmless.
 */
export function requiresKindeStorageRecheck(event: StorageEvent): boolean {
    return event.key !== 'logbook:appearance:v1';
}
