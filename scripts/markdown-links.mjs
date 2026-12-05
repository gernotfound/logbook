import { posix } from 'node:path';

// Check only destinations within this Git repository; external URLs require separate, live checks.
export function markdownTargets(markdown) {
  const targets = [];
  let fence = null;
  const lines = markdown.split(/\r?\n/);
  for (const [index, original] of lines.entries()) {
    const marker = original.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      const symbol = marker[1][0];
      if (!fence) fence = { symbol, size: marker[1].length };
      else if (fence.symbol === symbol && marker[1].length >= fence.size) fence = null;
      continue;
    }
    if (fence) continue;
    // Inline code spans are documentation, not navigable links.
    const line = original.replace(/(`+)[^`]*?\1/g, '');
    const add = target => targets.push({ target, line: index + 1 });
    const inline = /!?\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^\s)\n]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)]*\)))?\s*\)/g;
    for (const match of line.matchAll(inline)) add(match[1]);
    const reference = line.match(/^ {0,3}\[[^\]\n]+\]:\s*(<[^>\n]+>|\S+)/);
    if (reference) add(reference[1]);
    for (const match of line.matchAll(/\b(?:href|src)\s*=\s*(["'])([^"'\n]+)\1/g)) add(match[2]);
  }
  return targets;
}

function headingVisibleText(markdown) {
  let visible = '';
  for (let i = 0; i < markdown.length;) {
    if (markdown[i] === '<') {
      const end = markdown.indexOf('>', i + 1);
      if (end !== -1) { i = end + 1; continue; }
    }
    const labelOpen = markdown[i] === '!' ? i + 1 : i;
    if (markdown[labelOpen] === '[') {
      const labelClose = markdown.indexOf(']', labelOpen + 1);
      const uriClose = labelClose !== -1 && markdown[labelClose + 1] === '('
        ? markdown.indexOf(')', labelClose + 2)
        : -1;
      if (uriClose !== -1) {
        visible += markdown.slice(labelOpen + 1, labelClose);
        i = uriClose + 1;
        continue;
      }
    }
    visible += markdown[i];
    i += 1;
  }
  return visible;
}

// Match GitHub's heading fragments, including doubled hyphens and repeated titles.
function markdownAnchors(markdown) {
  const anchors = new Set();
  const duplicates = new Map();
  let fence = null;
  for (const original of markdown.split(/\r?\n/)) {
    const marker = original.match(/^ {0,3}(\x60{3,}|~{3,})/);
    if (marker) {
      const symbol = marker[1][0];
      if (!fence) fence = { symbol, size: marker[1].length };
      else if (fence.symbol === symbol && marker[1].length >= fence.size) fence = null;
      continue;
    }
    if (fence) continue;
    for (const match of original.matchAll(/<a\s+[^>]*\b(?:id|name)=["']([^"']+)["']/g)) anchors.add(match[1]);
    const heading = original.match(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/);
    if (!heading) continue;
    const name = headingVisibleText(heading[1])
      .replace(/[\x60*~]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\- ]/gu, '')
      .trim()
      .replace(/ /g, '-');
    if (!name) continue;
    const duplicate = duplicates.get(name) ?? 0;
    anchors.add(duplicate ? name + '-' + duplicate : name);
    duplicates.set(name, duplicate + 1);
  }
  return anchors;
}

export function checkMarkdownLinks(sources, { read, exists }) {
  const failures = [];
  // Resolve anchors only from the trusted tracked Markdown inventory; never read
  // a path supplied by a link in a document (including potential symlinks).
  const documents = new Map(sources.map(source => [source, read(source)]));
  const anchorCache = new Map([...documents].map(([source, markdown]) => [source, markdownAnchors(markdown)]));
  for (const source of sources) {
    for (const { target, line } of markdownTargets(documents.get(source))) {
      const unwrapped = target.startsWith('<') && target.endsWith('>')
        ? target.slice(1, -1)
        : target;
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(unwrapped)) continue;
      const [pathWithQuery, rawAnchor] = unwrapped.split('#', 2);
      const pathOnly = pathWithQuery.split('?', 1)[0];
      if (!pathOnly && !rawAnchor) continue;
      let decoded;
      try { decoded = decodeURIComponent(pathOnly); }
      catch { failures.push(source + ':' + line + ': malformed URL encoding: ' + target); continue; }
      if (decoded.startsWith('/') || decoded.includes('\\')) {
        failures.push(source + ':' + line + ': invalid repository-relative link: ' + target);
        continue;
      }
      const destination = pathOnly ? posix.normalize(posix.join(posix.dirname(source), decoded)) : source;
      if (destination === '..' || destination.startsWith('../') || !exists(destination)) {
        failures.push(source + ':' + line + ': missing or out-of-repository target ' + target + ' -> ' + destination);
        continue;
      }
      if (rawAnchor && destination.endsWith('.md')) {
        let anchor;
        try { anchor = decodeURIComponent(rawAnchor); }
        catch { failures.push(source + ':' + line + ': malformed anchor encoding: ' + target); continue; }
        if (!anchorCache.get(destination)?.has(anchor)) {
          failures.push(source + ':' + line + ': missing Markdown anchor: ' + target + ' -> ' + destination + '#' + anchor);
        }
      }
    }
  }
  return failures;
}
