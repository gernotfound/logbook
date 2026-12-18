import { describe, expect, it, vi } from 'vitest';
import type { User } from '../../fixtures/localAccountSession';

const transport = vi.hoisted(() => ({
  entered: null as null | (() => void),
  wait: null as null | Promise<void>,
  calls: 0,
}));
vi.mock('../../fixtures/accountReplica/healthConsentTransport', async () => {
  transport.entered?.();
  if (transport.wait) await transport.wait;
  return {
    requestAccountHealthConsent: async () => {
      transport.calls += 1;
      return { status: 'withdrawn', revision: 2 };
    },
  };
});

import { readActiveHealthConsentRevision } from '../../../src/lib/healthConsent';
import { installLegacyHealthConsentIdentity } from '../../../src/lib/healthConsentLegacyIdentity';
import { invalidateSession } from '../../../src/lib/sync/session';

describe('Legacy transport lazy-load session fence', () => {
  it('rejects a stale transport capability after provider unmount and remount', async () => {
    const { loadLegacyHealthConsentTransport } = await import('../../../src/lib/healthConsentLegacyIdentity');
    const user = { uid: 'legacy-account' } as User;
    const reader = () => user;
    let finish!: (request: () => Promise<{ status: 'withdrawn'; revision: 2 }>) => void;
    const load = () => new Promise<() => Promise<{ status: 'withdrawn'; revision: 2 }>>(resolve => { finish = resolve; });
    const first = installLegacyHealthConsentIdentity(reader, load);
    const pending = loadLegacyHealthConsentTransport();
    first();
    const second = installLegacyHealthConsentIdentity(reader, load);
    try {
      finish(async () => ({ status: 'withdrawn', revision: 2 }));
      await expect(pending).rejects.toThrow('Sessione consenso legacy cambiata');
    } finally { first(); second(); }
  });


  it('does not send a stale request after account A→B→A during module loading', async () => {
    const actor = { uid: 'legacy-account' } as User;
    const other = { uid: 'another-account' } as User;
    let current: User | null = actor;
    const dispose = installLegacyHealthConsentIdentity(() => current, async () =>
      (await import('../../fixtures/accountReplica/healthConsentTransport')).requestAccountHealthConsent);
    let entered!: () => void;
    let release!: () => void;
    const loading = new Promise<void>(resolve => { entered = resolve; });
    transport.entered = entered;
    transport.wait = new Promise<void>(resolve => { release = resolve; });
    try {
      const pending = readActiveHealthConsentRevision(actor);
      await loading;
      current = other;
      invalidateSession();
      current = actor;
      invalidateSession();
      release();
      await expect(pending).rejects.toThrow('Sessione cambiata');
      expect(transport.calls).toBe(0);
    } finally {
      release();
      dispose();
    }
  });
});
