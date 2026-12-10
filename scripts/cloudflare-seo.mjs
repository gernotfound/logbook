const RETIRED_ORIGIN = 'https://thelogbook.web.app';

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
  const match = html.match(/<link\s+rel="canonical"\s+href="([^"]+)"\s*\/?\s*>/i);
  if (!match || new URL(match[1]).href !== target + '/') {
    throw new Error('Cloudflare app shell canonical origin incorrect');
  }
  for (const attribute of html.matchAll(/\b(?:href|content)="(https?:\/\/[^"]+)"/g)) {
    if (new URL(attribute[1]).origin === RETIRED_ORIGIN) {
      throw new Error('Cloudflare app shell still references the retired frontend origin');
    }
  }
}
