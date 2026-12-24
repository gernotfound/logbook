// Keep Chromium unchanged. WebKit layout journeys are substantially longer,
// so a third process can run a further isolated browser context concurrently.
// This changes scheduling only, not shard assignment, retries or assertions.
export function withSafariCIWorkers(args, isCI) {
  const index = args.findIndex(arg => arg === '--project');
  const safari = args.includes('--project=mobile-safari') || (index !== -1 && args[index + 1] === 'mobile-safari');
  if (!isCI || !safari) return [...args];
  if (args.some(arg => arg === '--workers' || arg.startsWith('--workers='))) return [...args];
  return [...args, '--workers=3'];
}

/**
 * Playwright fullyParallel can move a PWA journey between shards as tests are
 * added. The runner passes the actual --list selection and only builds the
 * second bundle for a shard containing a real-SW journey.
 * Without parseable --list output the decision fails closed; old hard-coded
 * shard indices are not proof that the upgrade test was selected.
 */
export function needsAlternatePwaBuild(_args, listing) {
  if (typeof listing !== 'string' || !listing.trim()) {
    throw new Error('Playwright --list output required before deciding whether to build the alternate PWA bundle');
  }
  const discovered = listing.split(/\r?\n/).filter(line => /^\s*\[(?:chromium|mobile-safari)\]\s+›\s+/.test(line));
  if (!discovered.length) throw new Error('Playwright --list did not report any recognized test identities');
  return discovered.some(line =>
    /^\s*\[chromium\]\s+›\s+(?:e2e[\\/])?pwa[\\/]pwa-upgrade\.spec\.ts:\d+:\d+\s+›\s+/.test(line));
}

// Like the ordinary update journeys, select this by actual shard discovery.
export function needsOnlinePwaBuild(listing) {
  if (typeof listing !== 'string' || !listing.trim()) throw new Error('Playwright --list output required');
  const discovered = listing.split(/\r?\n/).filter(line => /^\s*\[(?:chromium|mobile-safari)\]\s+›\s+/.test(line));
  if (!discovered.length) throw new Error('Playwright --list did not report any recognized test identities');
  return discovered.some(line =>
    /^\s*\[(?:chromium|mobile-safari)\]\s+›\s+(?:e2e[\\/])?pwa[\\/](?:kinde-online-pwa-upgrade|kinde-workout-offline)\.spec\.ts:\d+:\d+\s+›\s+/.test(line));
}
