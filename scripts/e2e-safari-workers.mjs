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
 * The second Vite bundle is only needed by a selected real PWA upgrade journey.
 * A missing or unrecognizable Playwright listing must never silently omit it.
 */
export function needsAlternatePwaBuild(args, listing) {
  const projects = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--project' && index + 1 < args.length) projects.push(args[++index]);
    else if (arg.startsWith('--project=')) projects.push(arg.slice('--project='.length));
  }
  if (projects.length === 1 && projects[0] === 'mobile-safari') return false;
  if (typeof listing !== 'string') return true;

  const count = listing.match(/Total: (\d+) tests? in \d+ files?/);
  const selected = listing.split(/\r?\n/).filter(line =>
    /^\s*\[(?:chromium|mobile-safari)\]\s+›\s+(?:e2e\/)?[^\s:]+\.spec\.ts:\d+:\d+\s+›\s+/.test(line));
  // Shard discovery must be complete before optimizing away a production build.
  if (!count || Number(count[1]) === 0 || selected.length !== Number(count[1])) return true;
  return selected.some(line => /(?:^|\/)pwa-upgrade\.spec\.ts:\d+:\d+/.test(line));
}
