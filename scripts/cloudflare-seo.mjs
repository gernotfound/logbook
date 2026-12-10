import { JSDOM } from 'jsdom';

function exactTargetOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value || url.pathname !== '/' ||
      url.search || url.hash || url.username || url.password) {
    throw new Error('Cloudflare SEO target must be an exact HTTPS origin');
  }
  return value;
}

const SITEMAP_NAMESPACE = 'http://www.sitemaps.org/schemas/sitemap/0.9';

// Validate XML nodes, not text resembling a location in a comment or a
// different namespace. The published sitemap contains one canonical page.
function assertCanonicalSitemap(content, target) {
  const dom = new JSDOM(content, { contentType: 'application/xml' });
  try {
    const { document } = dom.window;
    const root = document.documentElement;
    const [page] = root.children;
    const locations = [...document.getElementsByTagNameNS('*', 'loc')];
    const location = locations[0];
    if (document.doctype || root.localName !== 'urlset' || root.namespaceURI !== SITEMAP_NAMESPACE ||
        root.children.length !== 1 || page.localName !== 'url' || page.namespaceURI !== SITEMAP_NAMESPACE ||
        locations.length !== 1 || location.parentElement !== page ||
        location.namespaceURI !== SITEMAP_NAMESPACE || location.children.length ||
        location.textContent.trim() !== target + '/') {
      throw new Error('Expected exactly one canonical SEO URL in sitemap.xml');
    }
  } finally {
    dom.window.close();
  }
}

// Validate the canonical source bytes; a production build must never repair a
// stale or unexpected domain by rewriting it after compilation.
export function assertCloudflareSeo(file, content, targetOrigin) {
  const target = exactTargetOrigin(targetOrigin);
  if (file === 'sitemap.xml') {
    assertCanonicalSitemap(content, target);
    return;
  }
  if (file !== 'robots.txt') throw new Error('Unexpected SEO build artifact');
  const matches = [...content.matchAll(/^[ \t]*Sitemap[ \t]*:[ \t]*(.*)$/gmi)];
  if (matches.length !== 1 || matches[0][1].trim() !== target + '/sitemap.xml') {
    throw new Error('Expected exactly one canonical SEO URL in robots.txt');
  }
}

function assertCanonicalLink(document, expected) {
  const links = [...document.querySelectorAll('link[rel]')].filter(link =>
    link.getAttribute('rel').toLowerCase().split(/\s+/).includes('canonical'));
  if (links.length !== 1 || !document.head.contains(links[0]) ||
      links[0].getAttribute('href') !== expected) {
    throw new Error('Cloudflare page canonical URL incorrect');
  }
}

// Legal pages intentionally link to external authorities and privacy email;
// their canonical URL must still be their own first-party route.
export function assertCloudflareLegalPageCanonical(file, html, targetOrigin) {
  const target = exactTargetOrigin(targetOrigin);
  if (!['about.html', 'privacy.html', 'terms.html'].includes(file)) {
    throw new Error('Unexpected public legal page');
  }
  const dom = new JSDOM(html);
  try {
    assertCanonicalLink(dom.window.document, target + '/' + file.slice(0, -5));
  } finally {
    dom.window.close();
  }
}

export function assertCloudflareHtmlOrigin(html, targetOrigin) {
  const target = exactTargetOrigin(targetOrigin);
  // Parse the actual HTML attributes (including unquoted/encoded values and
  // duplicate tags); default JSDOM parsing executes no scripts or resources.
  const dom = new JSDOM(html);
  try {
    const { document } = dom.window;
    assertCanonicalLink(document, target + '/');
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
