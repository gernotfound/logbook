import { DB } from '../../lib/db';

// The legacy Firebase facade stays behind AuthProvider. This function remains
// stable for provider/fixture leases while respecting spies and failure mocks.
export const legacyJournalWriter = (data: Record<string, unknown>, revision?: number) =>
    DB.saveUserData(data, revision);
