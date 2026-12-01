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

/** A second bundle is required only when the selected Playwright project can run the real upgrade journey. */
export function needsAlternatePwaBuild(args) {
  const projects = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--project' && index + 1 < args.length) projects.push(args[++index]);
    else if (arg.startsWith('--project=')) projects.push(arg.slice('--project='.length));
  }
  // An unspecified or unknown project must not silently lose upgrade coverage.
  return projects.length === 0 || projects.some(project => project !== 'mobile-safari');
}
