import { expect, it } from 'vitest';
import type { CronRecoveryTestContext } from './m7_account_deletion_cron.test';

export function registerCronAccessCases({
  GET, request, store, runner, retention, healthErasure,
}: CronRecoveryTestContext): void {
  it('cannot schedule legacy Firebase inactivity deletion even if retired switches are set', async () => {
    process.env.CRON_SECRET = 'expected-secret';
    process.env.ACCOUNT_INACTIVITY_TRACKING_ENABLED = 'true';
    process.env.ACCOUNT_INACTIVITY_DELETION_ENABLED = 'true';

    const response = await GET(request('expected-secret'));
    expect(response.status).toBe(200);
    const summary = await response.json();
    expect(summary).toMatchObject({
      scanned: 2, processed: 2, accountCompleted: 2,
      recoveryErrors: 0, erasureErrors: 0, retentionErrors: 0,
    });
    expect(summary).not.toHaveProperty('inactiveScanned');
    expect(summary).not.toHaveProperty('inactiveQueued');
    expect(summary).not.toHaveProperty('inactivityErrors');
    expect(store.listRecoverableDeletionJobs).toHaveBeenCalledOnce();
    expect(runner.processAccountDeletion).toHaveBeenCalledTimes(2);
    expect(retention.purgeExpiredCompletedDeletionJobs).toHaveBeenCalledOnce();
    expect(healthErasure.purgeExpiredCompletedHealthErasures).toHaveBeenCalledOnce();
  });

  it('fails closed when CRON_SECRET is not configured', async () => {
    process.env.ACCOUNT_INACTIVITY_TRACKING_ENABLED = 'true';
    process.env.ACCOUNT_INACTIVITY_DELETION_ENABLED = 'true';
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(store.listRecoverableDeletionJobs).not.toHaveBeenCalled();
    expect(retention.purgeExpiredCompletedDeletionJobs).not.toHaveBeenCalled();
    expect(healthErasure.listRecoverableHealthErasures).not.toHaveBeenCalled();
    expect(healthErasure.purgeExpiredCompletedHealthErasures).not.toHaveBeenCalled();
    expect(healthErasure.processHealthDataErasure).not.toHaveBeenCalled();
    expect(runner.processAccountDeletion).not.toHaveBeenCalled();
  });

  it('rejects callers that do not present the configured bearer secret', async () => {
    process.env.ACCOUNT_INACTIVITY_TRACKING_ENABLED = 'true';
    process.env.ACCOUNT_INACTIVITY_DELETION_ENABLED = 'true';
    process.env.CRON_SECRET = 'expected-secret';
    const response = await GET(request('wrong-secret'));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Non autorizzato.' });
    expect(store.listRecoverableDeletionJobs).not.toHaveBeenCalled();
    expect(retention.purgeExpiredCompletedDeletionJobs).not.toHaveBeenCalled();
    expect(healthErasure.listRecoverableHealthErasures).not.toHaveBeenCalled();
    expect(healthErasure.purgeExpiredCompletedHealthErasures).not.toHaveBeenCalled();
    expect(healthErasure.processHealthDataErasure).not.toHaveBeenCalled();
    expect(runner.processAccountDeletion).not.toHaveBeenCalled();
  });
}
