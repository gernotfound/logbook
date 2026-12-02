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
 * second bundle for a shard containing one of the two real-SW journeys.
 */
export function needsAlternatePwaBuild(args, listing) {
  if (typeof listing === 'string') {
    return /(?:e2e\/)?pwa\/(?:kinde-)?pwa-upgrade\.spec\.ts:\d+:\d+/.test(listing);
  }
  const projects = [];
  const shards = [];
  let filteredOrUnknown = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--project' && index + 1 < args.length) projects.push(args[++index]);
    else if (arg.startsWith('--project=')) projects.push(arg.slice('--project='.length));
    else if (arg === '--shard' && index + 1 < args.length) shards.push(args[++index]);
    else if (arg.startsWith('--shard=')) shards.push(arg.slice('--shard='.length));
    else filteredOrUnknown = true;
  }
  if (projects.length === 1 && projects[0] === 'mobile-safari') return false;
  // --grep, filename filters or an unknown CLI option can change sharding.
  if (filteredOrUnknown || projects.length !== 1 || projects[0] !== 'chromium'
    || shards.length !== 1 || !/^[1-4]\/4$/.test(shards[0])) return true;
  return shards[0] === '2/4';
}
