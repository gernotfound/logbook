// Each scheduled invocation runs one existing bounded pipeline. In particular,
// a Kinde outage must not delay the independent health-erasure lane.
export const PRODUCTION_LIFECYCLE_SCHEDULES = Object.freeze({
  '*/2 * * * *': 'health',
  '1-59/2 * * * *': 'account-provider',
  '17 * * * *': 'inactivity-enqueue',
});

export function productionLifecycleMode(cron) {
  return typeof cron === 'string' && Object.hasOwn(PRODUCTION_LIFECYCLE_SCHEDULES, cron)
    ? PRODUCTION_LIFECYCLE_SCHEDULES[cron] : null;
}
