import { activateGuestSession, GUEST_SESSION_KEY } from '../../src/lib/sync/session';

/** Opens a guest generation, the only owner of the shared store and editors. */
export function startGuestSession(generation = 'isolated-guest-session'): void {
    localStorage.setItem('logbook_is_guest', 'true');
    localStorage.setItem(GUEST_SESSION_KEY, generation);
    activateGuestSession(generation);
}
