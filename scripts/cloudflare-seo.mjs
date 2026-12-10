function exactTargetOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value || url.pathname !== '/' ||
      url.search || url.hash || url.username || url.password) {
    throw new Error('Cloudflare SEO target must be an exact HTTPS origin');
  }
  return value;
}

// Validate the canonical source bytes; a production build must never repair a
// stale or unexpected domain by rewriting it after compilation.
export function assertCloudflareSeo(file, content, targetOrigin) {
  const target = exactTargetOrigin(targetOrigin);
  let matches;
  let expected;
  if (file === 'robots.txt') {
    matches = [...content.matchAll(/^[ \t]*Sitemap[ \t]*:[ \t]*(.*)$/gmi)];
    expected = target + '/sitemap.xml';
  } else if (file === 'sitemap.xml') {
    matches = [...content.matchAll(/<loc>([^<]*)<\/loc>/g)];
    expected = target + '/';
    if ((content.match(/<loc\b/gi) ?? []).length !== matches.length) {
      throw new Error('Malformed sitemap location');
    }
  } else {
    throw new Error('Unexpected SEO build artifact');
  }
  if (matches.length !== 1 || matches[0][1].trim() !== expected) {
    throw new Error('Expected exactly one canonical SEO URL in ' + file);
  }
}

export function assertCloudflareHtmlOrigin(html, targetOrigin) {
  const target = exactTargetOrigin(targetOrigin);
  const canonical = [...html.matchAll(/<link\s+rel="canonical"\s+href="([^"]+)"\s*\/?>/gi)];
  if (canonical.length !== 1 || canonical[0][1] !== target + '/') {
    throw new Error('Cloudflare app shell canonical origin incorrect');
  }
  for (const [kind, name, path] of [
    ['property', 'og:url', '/'],
    ['property', 'og:image', '/social-share.png'],
    ['property', 'og:image:secure_url', '/social-share.png'],
    ['name', 'twitter:image', '/social-share.png'],
  ]) {
    const pattern = new RegExp('<meta\\s+' + kind + '="' + name + '"\\s+content="([^"]+)"\\s*\\/?>', 'gi');
    const matches = [...html.matchAll(pattern)];
    if (matches.length !== 1) throw new Error('Missing or duplicated app shell metadata: ' + name);
    const url = new URL(matches[0][1]);
    if (url.origin !== target || url.username || url.password || url.pathname !== path ||
        url.hash || (path === '/' && url.href !== target + '/')) {
      throw new Error('Cloudflare app shell metadata URL incorrect: ' + name);
    }
  }

  // This app shell deliberately has no external absolute resource/metadata
  // URLs. Check the approved origin, not a list of previously used hosts.
  for (const attribute of html.matchAll(/\s(?:href|src|content)\s*=\s*(["'])(.*?)\1/gi)) {
    const value = attribute[2].trim();
    if (!/^(?:https?:|\/\/|\\\\)/i.test(value)) continue;
    const url = new URL(value, target);
    if (!/^https:\/\//i.test(value) || url.origin !== target || url.username || url.password) {
      throw new Error('Cloudflare app shell contains an unapproved absolute URL');
    }
  }
}
