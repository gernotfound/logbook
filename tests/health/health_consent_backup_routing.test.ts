import { beforeEach, describe, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  localStatus: 'reaccepting' as string,
  serverStatus: 'withdrawn' as string,
  serverRead: vi.fn(async () => 'withdrawn' as string),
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
  readHealthConsentServerStatus: boundary.serverRead,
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
import { UserDataSchema } from '../../src/lib/schema';
import { sealCloudDocument } from '../../src/lib/sync/cloudDocumentCipher';

beforeEach(() => {
  vi.clearAllMocks();
  boundary.localStatus = 'reaccepting';
  boundary.serverStatus = 'withdrawn';
  boundary.serverRead.mockImplementation(async () => boundary.serverStatus);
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
  it.each(['withdrawn', 'unregistered', 'pending'] as const)(
    'refuses a legacy rights backup at server status %s without Firestore reads or key issuance',
    async status => {
      boundary.serverStatus = status;
      await expect(exportSnapshot()).rejects.toThrow('Esportazione Firebase dopo revoca non disponibile');
      expect(boundary.serverRead).toHaveBeenCalledTimes(1);
      expect(boundary.cloudKey).not.toHaveBeenCalled();
      expect(boundary.directRootRead).not.toHaveBeenCalled();
      expect(boundary.controlRead).not.toHaveBeenCalled();
    },
  );

  it('refuses a stale-request when the server has withdrawn even if the local state was previously active', async () => {
    boundary.localStatus = 'stale-request';
    boundary.serverStatus = 'withdrawn';
    await expect(exportSnapshot()).rejects.toThrow('Esportazione Firebase dopo revoca non disponibile');
    expect(boundary.cloudKey).not.toHaveBeenCalled();
    expect(boundary.directRootRead).not.toHaveBeenCalled();
  });

  it('uses the ordinary Firestore reader only after a new active server-consent proof', async () => {
    boundary.serverStatus = 'active';
    const snapshot = await exportSnapshot();
    expect(snapshot.coverage.scope).toBe('cloud-and-device');
    expect(boundary.serverRead).toHaveBeenCalledTimes(1);
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.directRootRead).toHaveBeenCalledTimes(1);
    expect(boundary.controlRead).toHaveBeenCalledTimes(2);
  });

  it('never sends a cloud request when a local consent marker is corrupt', async () => {
    boundary.localStatus = 'error';
    await expect(exportSnapshot()).rejects.toThrow('Stato del consenso non verificabile');
    expect(boundary.serverRead).not.toHaveBeenCalled();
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

  it('allows the legacy active path only under its existing Firestore Rules, without an Admin-export fallback', async () => {
    boundary.localStatus = 'active';
    const snapshot = await exportSnapshot();
    expect(snapshot.coverage.scope).toBe('cloud-and-device');
    expect(boundary.serverRead).not.toHaveBeenCalled();
    expect(boundary.cloudKey).toHaveBeenCalledTimes(1);
    expect(boundary.directRootRead).toHaveBeenCalledTimes(1);
    expect(boundary.controlRead).toHaveBeenCalledTimes(2);
  });
});
