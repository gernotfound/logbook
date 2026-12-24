import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { PUBLIC_D1_ROUTES, RETIRED_ACCOUNT_SYNC_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';

const about = readFileSync('public/about.html', 'utf8');
const privacy = readFileSync('public/privacy.html', 'utf8');
const terms = readFileSync('public/terms.html', 'utf8');
const appPrivacy = readFileSync('src/pages/PrivacyPolicy.tsx', 'utf8');
const appTerms = readFileSync('src/pages/TermsAndConditions.tsx', 'utf8');
const legalVersions = readFileSync('src/lib/legalVersions.ts', 'utf8');
const css = readFileSync('public/legal-pages.css', 'utf8');
const sw = readFileSync('src/sw.ts', 'utf8');
const config = JSON.parse(readFileSync('cloudflare/wrangler.jsonc', 'utf8'));

void test('public documents are static, correctly labeled and linked for Google OAuth', () => {
  for (const [route, html] of [['about', about], ['privacy', privacy], ['terms', terms]]) {
    assert.match(html, /<!doctype html>/i, route);
    assert.match(html, /<html lang="it">/, route);
    assert.ok(html.includes('rel="canonical" href="https://thelogbook.me/' + route + '"'), route);
    assert.match(html, /<main id="contenuto">/, route);
    assert.match(html, /href="\/legal-pages.css"/, route);
    assert.doesNotMatch(html, /<script\b|<form\b|https?:\/\/[^" ]+\.js/i, route);
  }
  assert.match(about, /href="\/privacy">Informativa sulla privacy/);
  assert.match(about, /href="\/terms">Termini/);
  assert.match(privacy, /href="\/terms">Termini/);
  assert.match(terms, /href="\/privacy">Privacy/);
  assert.match(about, /Allenamenti, alimentazione e progressi/);
  assert.match(about, /modalità ospite senza registrarti/);
  assert.match(about, /funzionalità fitness con account richiedono una connessione a Internet/);
  assert.doesNotMatch(about, /in sviluppo|in corso di migrazione|in preparazione|componenti precedenti/i);
  assert.match(privacy, /identificatore univoco/);
  assert.match(privacy, /Google Sign-In/);
  assert.match(privacy, /Kinde/);
  for (const document of [privacy, appPrivacy]) {
    assert.match(document, /Cloudflare/);
    assert.match(document, /Kinde/);
    assert.match(document, /Google/);
    assert.match(document, /Amazon Web Services/);
    assert.match(document, /12 mesi/);
    assert.doesNotMatch(document, /in sviluppo|lavori in corso|in preparazione|\[VERIFY/i);
  }
  assert.match(privacy, /non vengono venduti/);
  for (const document of [privacy, appPrivacy]) {
    assert.match(document, /statistiche aggregate di base/);
    assert.match(document, /Non aggiungiamo strumenti di tracciamento delle visite/);
    assert.doesNotMatch(document, /Cloudflare Web Analytics|Google Analytics 4/);
    assert.match(document, /una sola sessione applicativa per account/);
    assert.match(document, /creazione verificata dell'account/);
    assert.match(document, /Diritto di opposizione/);
  }
  assert.match(privacy, /thelogbook\.privacy@gmail\.com/);
  const publicSections = [...terms.matchAll(/<h2 id="[^"]+">([^<]+)<\/h2>/g)].map(match => match[1]);
  const inAppSections = [...appTerms.matchAll(/<Section title="([^"]+)"/g)].map(match => match[1]);
  assert.equal(publicSections.length, 11);
  assert.deepEqual(publicSections, inAppSections);
  const normalizedPublic = terms.replace(/\s+/g, ' ');
  const normalizedInApp = appTerms.replace(/\s+/g, ' ');
  for (const phrase of ['Gerardo Califano', 'La semplice visita delle pagine pubbliche non costituisce accettazione',
    '12 mesi senza attività', 'senza email preventiva', 'cifratura end-to-end',
    'l\'esportazione prima della revoca è facoltativa', 'legge italiana']) {
    assert.ok(normalizedPublic.toLowerCase().includes(phrase.toLowerCase()), 'public terms: ' + phrase);
    assert.ok(normalizedInApp.toLowerCase().includes(phrase.toLowerCase()), 'in-app terms: ' + phrase);
  }
  // Definitive notices: no draft marker, and both renderings carry the same dated version.
  const privacyVersion = legalVersions.match(/privacy:\s*"([^"]+)"/)?.[1];
  const termsVersion = legalVersions.match(/terms:\s*"([^"]+)"/)?.[1];
  assert.ok(privacyVersion && termsVersion);
  for (const [html, app, version] of [[privacy, appPrivacy, privacyVersion], [terms, appTerms, termsVersion]]) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    const heading = document => document.match(/Versione (\S+) · In vigore dal \d{1,2} [a-z]+ \d{4} · Revisione [1-9]\d* del \d{1,2} [a-z]+ \d{4}/);
    assert.equal(heading(html)?.[1], version);
    assert.equal(heading(html)?.[0], heading(app)?.[0]);
    const body = document => [...document.matchAll(/<(p|li)(?: class="lead")?>(.*?)<\/\1>/g)]
      .map(match => JSDOM.fragment(match[2]).textContent.trim());
    assert.ok(body(html).length > 20);
    assert.deepEqual(body(html), body(app));
    for (const document of [html, app]) {
      // PO 23/12/2026: personal project and possible data loss, without waiving legal duties.
      assert.match(document, /progetto personale e amatoriale[\s\S]*?perdita di dati[\s\S]*?non riduce i tuoi diritti né gli obblighi del (?:gestore|titolare)/);
      assert.doesNotMatch(document, /BOZZA|DA COMPLETARE|DA VALIDARE|Versione di prova|draft|\{LEGAL_VERSIONS\./);
    }
  }
  for (const document of [terms, appTerms]) {
    assert.doesNotMatch(document, /in sviluppo|lavori in corso|in preparazione|\[VERIFY|7 bis/i);
  }
  assert.doesNotMatch(css, /@import|url\(https?:|javascript:/i);
});

void test('public pages bypass Workers API and unknown paths remain 404', () => {
  assert.equal(config.assets.not_found_handling, '404-page');
  assert.equal(config.assets.html_handling ?? 'auto-trailing-slash', 'auto-trailing-slash');
  assert.deepEqual(config.assets.run_worker_first, ['/api/auth/invite', '/api/auth/kinde/start', '/api/auth/kinde/register', '/api/auth/kinde/callback',
    '/api/auth/kinde/transfer/status',
    '/api/auth/kinde/deletion/start', '/api/auth/kinde/deletion/callback', '/api/auth/kinde/deletion/status',
    '/api/auth/kinde/deletion/event',
    '/api/auth/session', '/api/auth/logout', ...PUBLIC_D1_ROUTES, ...RETIRED_ACCOUNT_SYNC_ROUTES]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
});

void test('PWA navigation fallback excludes public documents and retired diagnostic URLs', () => {
  const denylist = sw.match(/denylist:\s*\[([^\]]*)\]/)?.[1] ?? '';
  assert.ok(denylist.includes("/^\\/__\\//"), 'Account Auth helper exclusion must remain');
  assert.ok(denylist.includes("/^\\/(?:about|privacy|terms)(?:\\/|\\.html|\\?|$)/"), 'public legal page exclusion must remain');
  assert.ok(denylist.includes('RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST'), 'retired diagnostic must not fall through to the app shell');
  assert.ok(denylist.includes('WELL_KNOWN_NAVIGATION_DENYLIST'), 'security.txt must not fall through to the app shell');
  assert.match(sw, /createHandlerBoundToURL\('\/index\.html'\)/);
});
