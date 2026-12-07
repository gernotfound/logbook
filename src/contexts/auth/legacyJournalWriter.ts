import { DB } from '../../lib/db';
import type { UserData } from '../../types';

// The legacy Firebase facade stays behind AuthProvider. This function remains
// stable for provider/fixture leases while respecting spies and failure mocks.
export const legacyJournalWriter = (data: UserData, revision?: number) =>
    // The old DB facade accepts a dictionary but reads the actual state from
    // the durable owner-scoped journal, never from this caller snapshot.
    DB.saveUserData(data as unknown as Record<string, unknown>, revision);
