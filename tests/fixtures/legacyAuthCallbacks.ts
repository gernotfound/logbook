import { auth } from './firebaseReplica/firebase';
import { DB } from './firebaseReplica/db';
import type { UserData } from '../../src/types';

// Only the unmounted Firebase fixture and its tests may install these
// identities/writers. Production guest and Kinde shells never import them.
export const readLegacyAuthenticatedIdentity = () => auth.currentUser;
export const legacyJournalWriter = (data: UserData, revision?: number) =>
    DB.saveUserData(data as unknown as Record<string, unknown>, revision);
