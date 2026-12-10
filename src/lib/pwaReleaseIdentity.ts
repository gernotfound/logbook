export type PWARelease = Readonly<{ version: string; sha: string }>;

export function parsePWARelease(value: unknown): PWARelease | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { version, sha } = value as Record<string, unknown>;
  if (Object.keys(value).length !== 2 ||
      typeof version !== 'string' || version.length > 100 ||
      !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version) ||
      typeof sha !== 'string' || !/^(?:[a-f0-9]{40}|dev)$/.test(sha)) return null;
  return { version, sha };
}

export function samePWARelease(a: PWARelease, b: PWARelease): boolean {
  return a.version === b.version && a.sha === b.sha;
}

/** Marker written by the public build, inside the actual navigation shell. */
export function releaseShellMarker(release: PWARelease): string {
  return '<meta name="logbook-release" content="' + release.version + ' ' + release.sha + '">';
}

export function readReleaseFromShell(html: string): PWARelease | null {
  const markers = [...html.matchAll(/<meta name="logbook-release" content="([^"]*)"\s*\/?>/g)];
  if (markers.length !== 1) return null;
  const [version, sha, ...extra] = markers[0][1].split(' ');
  return extra.length ? null : parsePWARelease({ version, sha });
}
