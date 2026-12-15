import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PUBLIC_D1_ROUTES } from '../../cloudflare/public-d1-route-list.mjs';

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
  assert.match(about, /modifiche non ancora confermate potrebbero non essere disponibili su altri dispositivi/);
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
    assert.match(document, /30 novembre 2026/);
    assert.doesNotMatch(document, /Firebase|Vercel|in sviluppo|lavori in corso|in preparazione|\[VERIFY/i);
  }
  assert.match(privacy, /non vengono venduti/);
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
  const privacyVersion = legalVersions.match(/privacy:\s*"([^"]+)"/)?.[1];
  assert.ok(privacyVersion);
  assert.ok(privacy.includes('Versione ' + privacyVersion + ' · Aggiornata al 30 novembre 2026'));
  assert.match(appPrivacy, /Versione \{LEGAL_VERSIONS\.privacy\} · Aggiornata al 30 novembre 2026/);
  const version = legalVersions.match(/terms:\s*"([^"]+)"/)?.[1];
  assert.ok(version);
  assert.ok(terms.includes('Versione ' + version + ' · Aggiornati al 30 novembre 2026'));
  assert.match(appTerms, /Versione \{LEGAL_VERSIONS\.terms\} · Aggiornati al 30 novembre 2026/);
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
    '/api/auth/session', '/api/auth/logout', ...PUBLIC_D1_ROUTES]);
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

// The two independently served views must preserve every section, paragraph, link and list.
function normalizeLegalBody(body) {
  return body.replace(/ style=\{(?:h3Style|ulStyle)\}/g, '').replace(/\s+/g, ' ').replace(/> </g, '><').trim();
}

void test('public and in-app legal document bodies are identical', () => {
  for (const [html, react] of [[privacy, appPrivacy], [terms, appTerms]]) {
    const publicContent = [...html.matchAll(/<section aria-labelledby="[^"]+"><h2 id="[^"]+">([^<]+)<\/h2>([\s\S]*?)<\/section>/g)]
      .map(([, title, body]) => [title, normalizeLegalBody(body)]);
    const inAppContent = [...react.matchAll(/<Section title="([^"]+)">([\s\S]*?)<\/Section>/g)]
      .map(([, title, body]) => [title, normalizeLegalBody(body)]);
    assert.ok(publicContent.length >= 8);
    assert.deepEqual(publicContent, inAppContent);
    assert.doesNotMatch(html, /Web Analytics (?:è utilizzato|fornisce)/);
    assert.match(html, /principalmente (?:alle persone che vivono|a chi vive) in Italia/);
    assert.match(html, /una sola sessione applicativa per account/i);
    assert.match(html, /creazione verificata dell'account/);
    assert.match(html, /ultima attività registrata/);
  }
  // Article 21 requires the right of objection to be presented distinctly; Art. 12 protects access to rights.
  for (const document of [privacy, appPrivacy]) {
    assert.match(document, /<p><strong>Diritto di opposizione:<\/strong> puoi opporti in qualsiasi momento/);
    assert.match(document, /L'esercizio dei diritti è di regola gratuito/);
    assert.match(document, /richieste manifestamente infondate o eccessive/);
    assert.match(document, /ricorso giurisdizionale/);
  }
  for (const document of [privacy, appPrivacy]) {
    assert.match(document, /strumenti strettamente necessari non è richiesto un consenso separato/);
    assert.match(document, /Il consenso sanitario riguarda un trattamento distinto/);
  }
  for (const document of [terms, appTerms]) {
    assert.match(document, /dolo o colpa grave/);
    assert.match(document, /regole inderogabili sulla competenza giurisdizionale/);
    assert.match(document, /non sostituiscono gli obblighi di sicurezza/);
  }
  for (const document of [privacy, appPrivacy]) {
    assert.match(document, /I dati del diario provengono dalle informazioni che inserisci o importi/);
    assert.match(document, /la data dell'attività autenticata rilevata/);
    assert.match(document, /prima copia dei dati/);
    assert.match(document, /Le esportazioni del diario non sostituiscono necessariamente una richiesta di accesso/);
    assert.match(document, /trasmissione diretta a un altro titolare se tecnicamente fattibile/);
    assert.match(document, /occorre comunicare la revoca/);
    assert.doesNotMatch(document, /Google Analytics 4/);
  }
  for (const document of [terms, appTerms]) {
    assert.match(document, /Non sono richiesti backup manuali/);
  }
  for (const phrase of ['statistiche aggregate di base', 'account registrati e attivi per Kinde', 'Non aggiungiamo strumenti di tracciamento delle visite', 'addestramento di sistemi di intelligenza artificiale', 'entro un mese dalla ricezione', 'altri due mesi']) {
    assert.ok(privacy.includes(phrase), 'privacy product decision: ' + phrase);
  }
  for (const phrase of ['indipendentemente dalla professione', 'Il consenso che presti per i tuoi dati non costituisce consenso degli altri interessati', 'spegnimenti improvvisi', 'perdita accidentale di dati', 'esportare periodicamente', 'cerca di avvisare gli utenti prima della chiusura', 'senza email preventiva', 'senza garanzia di un tempo di risposta', 'Nessuna disposizione di questi Termini esclude o limita responsabilità']) {
    assert.ok(terms.includes(phrase), 'terms product decision: ' + phrase);
  }
  for (const name of ['session', 'csrf', 'oauth', 'delete_oauth', 'delete_receipt']) {
    assert.ok(privacy.includes('__Host-logbook_' + name));
  }
  // Final product: account deletion for inactivity cloud erase can start only when the revoke reaches the server;
  // CSS export is not a restorable backup; privacy references must be actionable inside sections 4 and 9.
  for (const document of [terms, appTerms]) {
    assert.match(document, /la cancellazione cloud non può iniziare finché la revoca non raggiunge il server/);
    assert.match(document, /Il CSV serve a consultare e analizzare i dati esportati e non è un backup ripristinabile nell'app/);
  }
  for (const document of [privacy, appPrivacy]) {
    assert.match(document, /non è un backup ripristinabile nell'app/);
    assert.match(document, /richiede una scelta espressa e un nuovo consenso/);
  }
  for (const number of [4, 9]) {
    const section = [...terms.matchAll(/<section aria-labelledby="[^"]+"><h2 id="[^"]+">([^<]+)<\/h2>([\s\S]*?)<\/section>/g)]
      .map(([, title, body]) => [title, body])
      .find(([title]) => title.startsWith(`${number}.`));
    assert.ok(section, 'terms section ' + number);
    assert.ok(section[1].includes('<a href="/privacy">Informativa sulla privacy</a>'), 'terms section ' + number + ' privacy link');
  }
});
