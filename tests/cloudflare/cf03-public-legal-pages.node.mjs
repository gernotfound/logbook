import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
    assert.match(document, /BOZZA NON APPROVATA/);
    assert.match(document, /\[DA COMPLETARE — V-01:/);
    assert.doesNotMatch(document, /Firebase|Vercel|in sviluppo|lavori in corso|in preparazione|\[VERIFY/i);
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
  // A draft has its own test-only identifier and is not a definitive notice.
  const privacyVersion = legalVersions.match(/privacy:\s*"([^"]+)"/)?.[1];
  const termsVersion = legalVersions.match(/terms:\s*"([^"]+)"/)?.[1];
  assert.ok(privacyVersion && termsVersion);
  for (const [html, app, version, prefix, expected] of [
    [privacy, appPrivacy, privacyVersion, 'V-01', 11],
    [terms, appTerms, termsVersion, 'V-02', 2],
  ]) {
    const placeholders = document => [...document.matchAll(/\[DA COMPLETARE — ([A-Z]-\d+):[^\]]+\]/g)].map(match => match[0]);
    assert.deepEqual(placeholders(html), placeholders(app));
    assert.equal(placeholders(html).length, expected + 1);
    assert.ok(placeholders(html)[0].startsWith('[DA COMPLETARE — ' + prefix + ':'));
    for (const document of [html, app]) {
      assert.match(document, /BOZZA NON APPROVATA/);
      assert.match(version, /-draft\.\d+$/);
      assert.ok(document.includes('Versione di prova ' + version));
      assert.ok(!document.includes('Versione ' + version));
      assert.doesNotMatch(document, /Versione \{LEGAL_VERSIONS\.|30 novembre 2026/);
    }
  }
  for (const document of [terms, appTerms]) {
    assert.doesNotMatch(document, /Firebase|Vercel|in sviluppo|lavori in corso|in preparazione|\[VERIFY|7 bis/i);
  }
  assert.doesNotMatch(css, /@import|url\(https?:|javascript:/i);
});

void test('public pages bypass Workers API and unknown paths remain 404', () => {
  assert.equal(config.assets.not_found_handling, '404-page');
  assert.equal(config.assets.html_handling ?? 'auto-trailing-slash', 'auto-trailing-slash');
  assert.deepEqual(config.assets.run_worker_first, ['/api/auth/kinde/start', '/api/auth/kinde/register', '/api/auth/kinde/callback',
    '/api/auth/kinde/transfer/status',
    '/api/auth/kinde/deletion/start', '/api/auth/kinde/deletion/callback', '/api/auth/kinde/deletion/status',
    '/api/auth/kinde/deletion/event',
    '/api/auth/session', '/api/auth/logout', ...PUBLIC_D1_ROUTES, ...RETIRED_ACCOUNT_SYNC_ROUTES]);
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
});

void test('PWA navigation fallback excludes public documents and retired diagnostic URLs', () => {
  const denylist = sw.match(/denylist:\s*\[([^\]]*)\]/)?.[1] ?? '';
  assert.ok(denylist.includes("/^\\/__\\//"), 'Firebase Auth helper exclusion must remain');
  assert.ok(denylist.includes("/^\\/(?:about|privacy|terms)(?:\\/|\\.html|\\?|$)/"), 'public legal page exclusion must remain');
  assert.ok(denylist.includes('RETIRED_DIAGNOSTIC_NAVIGATION_DENYLIST'), 'retired diagnostic must not fall through to the app shell');
  assert.match(sw, /createHandlerBoundToURL\('\/index\.html'\)/);
});
