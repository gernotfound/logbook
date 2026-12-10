import { JSDOM } from 'jsdom';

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
  // Parse the actual HTML attributes (including unquoted/encoded values and
  // duplicate tags); default JSDOM parsing executes no scripts or resources.
  const dom = new JSDOM(html);
  try {
    const { document } = dom.window;
    const canonical = [...document.querySelectorAll('link[rel]')].filter(link =>
      link.getAttribute('rel').toLowerCase().split(/\s+/).includes('canonical'));
    if (canonical.length !== 1 || canonical[0].getAttribute('href') !== target + '/') {
      throw new Error('Cloudflare app shell canonical origin incorrect');
    }
    for (const [kind, name, path] of [
      ['property', 'og:url', '/'],
      ['property', 'og:image', '/social-share.png'],
      ['property', 'og:image:secure_url', '/social-share.png'],
      ['name', 'twitter:image', '/social-share.png'],
    ]) {
      const matches = [...document.querySelectorAll('meta[' + kind + ']')].filter(meta =>
        meta.getAttribute(kind).toLowerCase() === name);
      if (matches.length !== 1) throw new Error('Missing or duplicated app shell metadata: ' + name);
      const raw = matches[0].getAttribute('content');
      if (!raw || !/^https:\/\//i.test(raw)) throw new Error('App shell metadata URL must be absolute: ' + name);
      const url = new URL(raw);
      if (url.origin !== target || url.username || url.password || url.pathname !== path ||
          url.hash || (path === '/' && url.href !== target + '/')) {
        throw new Error('Cloudflare app shell metadata URL incorrect: ' + name);
      }
    }

    // The app shell has no external absolute HTTP(S) resource/metadata URLs.
    // Validate the approved origin, not a list of previously used hosts.
    for (const element of document.querySelectorAll('[href], [src], [content]')) {
      for (const name of ['href', 'src', 'content']) {
        const value = element.getAttribute(name)?.trim().replace(/[\t\r\n]/g, '');
        if (!value || !/^(?:https?:|[\\/]{2})/i.test(value)) continue;
        const url = new URL(value, target);
        if (!/^https:\/\//i.test(value) || url.origin !== target || url.username || url.password) {
          throw new Error('Cloudflare app shell contains an unapproved absolute URL');
        }
      }
    }
  } finally {
    dom.window.close();
  }
}
