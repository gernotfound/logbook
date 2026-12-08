import { describe, expect, it, vi } from 'vitest';
import erasureWorker from '../../../cloudflare/jobs/health-erasure-worker.mjs';

describe('Cloudflare scheduled erasure stays paused until independently authorized', () => {
  const db = () => ({ withSession: vi.fn(), prepare: vi.fn() });

  it.each([
    ['no opt-in', {}],
    ['noncanonical opt-in', { CF06_ERASURE_RUN_ENABLED: 'true' }],
    ['provider lane without separate opt-in', {
      CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'account-provider',
    }],
    ['missing generation pin', {
      CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'health',
    }],
    ['malformed generation pin', {
      CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'health',
      CF06_RECOVERY_GENERATION: '01',
    }],
    ['unsupported lane', {
      CF06_ERASURE_RUN_ENABLED: 'enabled', CF06_ERASURE_RUN_MODE: 'unknown',
      CF06_RECOVERY_GENERATION: '1',
    }],
  ])('%s never reads or mutates either D1', async (_title, vars) => {
    const app = db();
    const recovery = db();
    expect(await erasureWorker.scheduled(null, { ...vars, DB: app, RECOVERY_DB: recovery }))
      .toEqual({ outcome: 'paused' });
    expect(app.withSession).not.toHaveBeenCalled();
    expect(app.prepare).not.toHaveBeenCalled();
    expect(recovery.withSession).not.toHaveBeenCalled();
    expect(recovery.prepare).not.toHaveBeenCalled();
  });
});
