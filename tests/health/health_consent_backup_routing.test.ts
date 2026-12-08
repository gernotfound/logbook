import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  localStatus: 'reaccepting' as string,
  consentRevision: 1,
  onlineVerified: true,
  cloudKey: vi.fn(async () => new Uint8Array(32).fill(17)),
  // Replica-control reads bracket every direct full-cloud backup scan.
  controlRead: vi.fn(async () => ({
    exists: () => true,
    data: () => ({ protocolVersion: 3, replicas: { s00: { lastSeq: 1 } } }),
  })),
  directRootRead: vi.fn(async (): Promise<{ exists: () => boolean; data: () => unknown }> => ({
    exists: () => true,
    data: () => ({
    _schemaVersion: 1,
    _sync: {
      protocolVersion: 3, clock: {}, fields: {},
      writer: { slot: 's00', replicaId: 'consent-backup-device', generation: 1, seq: 0, consentRevision: 2 },
    },
    profile: { height: '178' },
  }),
  })),
}));

vi.mock('../../src/lib/healthConsent', () => ({
  currentHealthConsentStatus: () => boundary.localStatus,
  getVerifiedHealthConsentRevision: () => {
    if (boundary.localStatus !== 'active' || !boundary.onlineVerified) {
      throw new Error('Consenso non verificato per questa sessione.');
    }
    return boundary.consentRevision;
  },
}));
vi.mock('../../src/lib/firebase', () => ({
  auth: { currentUser: { uid: 'consent-export-user' } },
  getDb: () => ({}),
  ensureAppCheck: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/sync/session', () => ({
  captureSession: () => ({ owner: 'user:consent-export-user', epoch: 1 }),
  isCurrentSession: () => true,
}));
vi.mock('../../src/lib/sync/localRepository', () => ({
  readLocal: vi.fn(async () => undefined),
}));
vi.mock('../../src/lib/catalog/catalogService', () => ({
  getCachedCatalog: vi.fn(async () => ({ exercises: [], foods: [] })),
}));
vi.mock('../../src/lib/sync/cloudAccountKeyAccess', () => ({
  requireCloudAccountDataKey: boundary.cloudKey,
}));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }),
  collection: (_db: unknown, ...parts: string[]) => ({ path: parts.join('/') }),
  getDocFromServer: (ref: { path: string }) => ref.path.endsWith('/sync_control/state')
    ? boundary.controlRead() : boundary.directRootRead(),
  getDocsFromServer: vi.fn(async () => ({ docs: [], size: 0 })),
  documentId: () => '__name__',
  orderBy: () => ({}),
  limit: () => ({}),
  query: (ref: unknown) => ref,
  startAfter: () => ({}),
}));

import { collectBackupSnapshot } from '../../src/lib/db/backupSnapshot';
import { ensureAppCheck } from '../../src/lib/firebase';
import { UserDataSchema } from '../../src/lib/schema';
import { sealCloudDocument } from '../../src/lib/sync/cloudDocumentCipher';

beforeEach(() => {
  vi.clearAllMocks();
  boundary.localStatus = 'reaccepting';
  boundary.consentRevision = 1;
  boundary.onlineVerified = true;
  boundary.cloudKey.mockImplementation(async () => {
    if (boundary.localStatus !== 'active') throw new Error('Consenso locale non verificato per il cloud.');
    return new Uint8Array(32).fill(17);
  });
  boundary.directRootRead.mockImplementation(async () => ({
    exists: () => true,
    data: () => sealCloudDocument(new Uint8Array(32).fill(17), 'consent-export-user', '',
      { profile: { height: '178' } }, {
        protocolVersion: 3, clock: {}, fields: {},
        writer: { slot: 's00', replicaId: 'consent-backup-device', generation: 1, seq: 0, consentRevision: 2 },
      }),
  }));

});

const exportSnapshot = () => collectBackupSnapshot(UserDataSchema.parse({}), true);

describe('retired Firebase withdrawn export fails closed; active reader remains fenced', () => {
  it.each(['withdrawn', 'unregistered', 'pending', 'reaccepting', 'stale-request', 'recovery-required', 'erasure-required'] as const)(
    'refuses a suspended local %s generation before App Check, keys or Firestore reads',
    async status => {
      boundary.localStatus = status;
      await expect(exportSnapshot()).rejects.toThrow('Esportazione Firebase dopo revoca non disponibile');
      expect(ensureAppCheck).not.toHaveBeenCalled();
      expect(boundary.cloudKey).not.toHaveBeenCalled();
      expect(boundary.directRootRead).not.toHaveBeenCalled();
      expect(boundary.controlRead).not.toHaveBeenCalled();
    },
  );

  it('rejects a withdrawal raced against cloud-key acquisition before any Firestore scan', async () => {
    boundary.localStatus = 'active';
    boundary.cloudKey.mockImplementationOnce(async () => {
      boundary.localStatus = 'withdrawn';
      throw new Error('Consenso locale non verificato per il cloud.');
    });
    await expect(exportSnapshot()).rejects.toThrow('Consenso locale non verificato per il cloud.');
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.controlRead).not.toHaveBeenCalled();
    expect(boundary.directRootRead).not.toHaveBeenCalled();
  });

  it('refuses a revocation after ADK acquisition and the initial control read, before root fetch', async () => {
    boundary.localStatus = 'active';
    boundary.controlRead.mockImplementationOnce(async () => {
      boundary.localStatus = 'withdrawn';
      return { exists: () => true, data: () => ({ protocolVersion: 3, replicas: { s00: { lastSeq: 1 } } }) };
    });
    await expect(exportSnapshot()).rejects.toThrow('Consenso cambiato durante il backup');
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.controlRead).toHaveBeenCalledTimes(1);
    expect(boundary.directRootRead).not.toHaveBeenCalled();
  });

  it('refuses a revocation after the root fetch, before cloud pagination or export', async () => {
    boundary.localStatus = 'active';
    boundary.directRootRead.mockImplementationOnce(async () => {
      boundary.localStatus = 'withdrawn';
      return { exists: () => true, data: () => ({}) };
    });
    await expect(exportSnapshot()).rejects.toThrow('Consenso cambiato durante il backup');
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.controlRead).toHaveBeenCalledTimes(1);
    expect(boundary.directRootRead).toHaveBeenCalledTimes(1);
  });

  it('refuses a withdrawn-and-reaccepted generation change even if the status returns to active', async () => {
    boundary.localStatus = 'active';
    boundary.controlRead.mockImplementationOnce(async () => {
      // The same owner and Auth epoch now have an active but different
      // server-confirmed consent generation: an old ADK cannot authorize it.
      boundary.consentRevision = 2;
      return { exists: () => true, data: () => ({ protocolVersion: 3, replicas: { s00: { lastSeq: 1 } } }) };
    });
    await expect(exportSnapshot()).rejects.toThrow('Consenso cambiato durante il backup');
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.controlRead).toHaveBeenCalledTimes(1);
    expect(boundary.directRootRead).not.toHaveBeenCalled();
  });

  it('refuses a missing online consent proof before acquiring any cloud key', async () => {
    boundary.localStatus = 'active';
    boundary.onlineVerified = false;
    await expect(exportSnapshot()).rejects.toThrow('Consenso non verificato per questa sessione.');
    expect(boundary.cloudKey).not.toHaveBeenCalled();
    expect(boundary.controlRead).not.toHaveBeenCalled();
    expect(boundary.directRootRead).not.toHaveBeenCalled();
  });

  it('refuses a lost online consent proof during a cloud read before decoding the root', async () => {
    boundary.localStatus = 'active';
    boundary.controlRead.mockImplementationOnce(async () => {
      boundary.onlineVerified = false;
      return { exists: () => true, data: () => ({ protocolVersion: 3, replicas: { s00: { lastSeq: 1 } } }) };
    });
    await expect(exportSnapshot()).rejects.toThrow('Consenso non verificato per questa sessione.');
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.directRootRead).not.toHaveBeenCalled();
  });

  it('never sends a cloud request when a local consent marker is corrupt', async () => {
    boundary.localStatus = 'error';
    await expect(exportSnapshot()).rejects.toThrow('Stato del consenso non verificabile');
    expect(boundary.cloudKey).not.toHaveBeenCalled();
    expect(boundary.directRootRead).not.toHaveBeenCalled();
  });

  it('keeps AEAD validation for the isolated active Firebase cloud reader', async () => {
    boundary.localStatus = 'active';
    const key = new Uint8Array(32).fill(17);
    const root = sealCloudDocument(key, 'consent-export-user', '', { profile: { height: '178' } }, {
      protocolVersion: 3, clock: {}, fields: {},
      writer: { slot: 's00', replicaId: 'consent-backup-device', generation: 1, seq: 0, consentRevision: 2 },
    });
    boundary.directRootRead.mockResolvedValue({
      exists: () => true,
      data: () => ({ ...root, _sealed: { ...root._sealed, ciphertext: 'CORRUPTED' } }),
    });
    await expect(exportSnapshot()).rejects.toThrow('Documento cloud cifrato non valido');
    expect(boundary.controlRead).toHaveBeenCalledTimes(1);
  });

  it('allows the isolated active reader only with local consent and its key guard, without an Admin-export fallback', async () => {
    boundary.localStatus = 'active';
    const snapshot = await exportSnapshot();
    expect(snapshot.coverage.scope).toBe('cloud-and-device');
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.directRootRead).toHaveBeenCalledTimes(1);
    expect(boundary.controlRead).toHaveBeenCalledTimes(2);
  });
});
