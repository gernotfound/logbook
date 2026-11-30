# CF-06 — Ricevuta account Kinde, recupero e preflight

**Candidato, non attivato in Production.** Questo documento riguarda la cancellazione completa dell'account; revoca dei soli dati salute, esportazione e pulizia del dispositivo sono operazioni distinte. Contratto normativo: [CF-06](../../.agents/rules/account-cf06-erasure.md). Registro servizi: [inventario](external-services-register.md).

## Ricevuta consultabile senza sessione

1. `POST /api/auth/kinde/deletion/start`, soltanto dopo conferma del proprietario e CSRF/sessione/rate gate, genera un token casuale di 32 byte per il **singolo tentativo**. Prima del redirect Kinde lo memorizza in due cookie `__Host-` Secure, HttpOnly, SameSite=Lax: prova OAuth di cinque minuti e ricevuta di 45 giorni. Non passa in query string, JavaScript, D1, log o risposta JSON.
2. Lo state OAuth nel D1 applicativo lega l'hash SHA-256 di quel token al session hash, UID ed epoch originari. Il callback ri-autenticato consuma lo state monouso e inserisce **l'hash**, mai il token, nell'intento immutabile. Un secondo tentativo rinnova il token: una callback della scheda precedente non può usare la prova nuova. Anche se la risposta del callback si perde, il cookie della ricevuta era già nel browser.
3. `GET /api/auth/kinde/deletion/status` legge solo l'hash del cookie. Rifiuta esplicite origini esterne e `Sec-Fetch-Site` cross-site; può accettare i browser che omettono tali header per una lettura senza side effect, protetta da SameSite e dalla same-origin policy. Applica un rate gate **separato** da login/callback; **non richiede la sessione ormai disattivata**. Il risultato `no-store` espone soltanto `state` e un riferimento tecnico di 16 cifre esadecimali, più il timestamp per `complete`: nessun UID, email, target Kinde, dati salute o secret.

| Stato | Prova richiesta | Cosa NON prova |
|---|---|---|
| `recorded` | Intento immutabile nel D1 primario; principal ancora attivo | Non prova deny indipendente, accettazione o cancellazione |
| `processing` | Richiesta coerente, principal disabilitato e deny esatto nel registro Recovery indipendente | Non prova cancellazione sanitaria, delle chiavi o Kinde |
| `complete` | Completamento SQL immutabile, principal `deleted`, target cifrato ritirato e deny Recovery esatto | Non prova il purge di ogni browser offline né dei backup del provider |
| `404` o `503` | Credenziale non riconosciuta oppure prova indisponibile/incoerente | **Mai** interpretare come account cancellato o assente |

Il cookie dura al massimo 45 giorni per quel profilo browser: cancellazione cookie, profilo perso, nuovo dispositivo o oltre scadenza **non** consentono un recupero automatico. Le prove D1 non vanno eliminate per far apparire una ricevuta. In caso di stato non consultabile, conservare gli eventuali marker e ciphertext locali e contattare l'assistenza attraverso il processo Privacy, senza includere il token nella richiesta. La conservazione del cookie e delle prove D1 va sottoposta a verifica privacy/retention prima del GO. Non è ancora collegato un client di cancellazione/polling nella PWA pubblica, né un purge locale basato su questa risposta.

## DELETE Kinde incerto: non inventare l'ACK

Il job scrive `present_at_ms` e `delete_started_at_ms` **prima** della chiamata Management. Se arriva il `DELETE` attestato, conserva `delete_acknowledged_at_ms`; con un successivo GET esatto `absent`, le prove di cancellazione applicativa e Recovery e il lease corrente, il trigger può emettere `complete`.

Se la chiamata DELETE restituisce timeout, 429, corpo incompleto o perde la risposta:

- il job conserva il target cifrato, l'intento, le fence e la sessione disabilitata; nessuna ricevuta terminale;
- un GET successivo che trova ancora l'identità può consentire un nuovo tentativo sotto lease/fence, dopo backoff;
- un GET esatto `absent` con `delete_started_at_ms` già presente produce `provider-reconciliation-required`, **non** un secondo DELETE e non `complete`. L'assenza può dipendere da una cancellazione avvenuta o da un intervento esterno, senza un ACK indipendente.

**Procedura operativa sicura:** mantenere la lane in pausa prima di intervenire, preservare D1/Recovery e inventariare il solo owner autorizzato senza stampare subject/cookie/credenziali. Raccogliere un'evidenza indipendente e verificabile dell'operazione Kinde sullo *stesso* subject e nell'intervallo giusto; il GET di assenza non basta. La dashboard Audit log Kinde Free mostra un giorno di retention e l'elenco ufficiale di eventi non garantisce la presenza di una cancellazione: **non considerarla da sola una ricevuta completa**. Per chiudere il caso serve un protocollo di riconciliazione provider aggiuntivo, con verifica dell'autenticità di quella evidenza e nuova regressione end-to-end. Il candidato odierno non contiene una scorciatoia amministrativa per inserire un ACK fittizio. [Audit Kinde](https://docs.kinde.com/manage-users/view-activity/view-audit-log/).

## Custodia, rotazione e quote

- `KINDE_MANAGEMENT_CLIENT_ID` e `KINDE_MANAGEMENT_CLIENT_SECRET`: esclusivamente secret privati per il Worker scheduled, M2M separato dall'OAuth ordinario, scope esatti `read:users delete:users`; non mettere i valori in codice, GitHub, frontend, issue o log. La richiesta token avviene solo per un owner già eleggibile dopo cleanup applicativo.
- `KINDE_ERASURE_KEY_B64` e `KINDE_ERASURE_KEY_ID`: chiave corrente AES-256-GCM dedicata al solo riferimento cifrato del subject, separata dalla KEK sanitaria. Conservare la **stessa** chiave in custodia indipendente con prova di ripristino: un nuovo valore non decifra i target già memorizzati. Per una rotazione, mantenere il vecchio materiale **sia nel Worker Kinde HTTP sia nel Worker scheduled** come `KINDE_ERASURE_PREVIOUS_KEY_B64` e `KINDE_ERASURE_PREVIOUS_KEY_ID`: il login di un owner già registrato deve verificare il vecchio target, mentre i nuovi enrollment usano solo la chiave corrente. Il runtime accetta esclusivamente ID corrente o precedente e rifiuta combinazioni parziali, identiche o malformate. Non ritirare la chiave precedente finché **ogni** target di quel `key_id` è stato concluso e verificato, o mentre sono pendenti incidenti/restore. Non esiste re-encryption in-place dei target immutabili; per una seconda rotazione serve prima drenare la prima generazione.
- Un tick scheduled processa al massimo un owner; il percorso provider esegue al massimo un token exchange, un GET e un DELETE e usa lease e backoff SQL per UID fino a un'ora. Il GET ricevuta fa una query primaria indicizzata e una prova Recovery quando necessario. Il test di scenario ha contato al massimo 45 query D1 nell'invocazione provider; **non** certifica righe fatturate, consumi reali, CPU o concorrenza provider.
- Cloudflare documenta **50 query D1 per invocazione Free** e blocco delle query al superamento dei limiti giornalieri di righe lette/scritte; Kinde restituisce 429 per frequenza/concorrenza e documenta `RateLimit-Reset`. Il job non deve ritentare in modo serrato una risposta incerta o riattivare account: preservare stato e riprendere solo con nuovo lease e prove. Prima del GO misurare piani, righe, budget per giorno, alert e preflight. Fonti: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Cloudflare quota enforcement](https://developers.cloudflare.com/changelog/product-group/developer-platform/8/), [Kinde rate limits](https://docs.kinde.com/developer-tools/kinde-api/api-rate-limits/).

## Verifiche e autorizzazioni ancora necessarie

La suite locale usa interi Worker, AuthGate, due SQLite indipendenti, OAuth firmato sintetico e simulate Management GET/DELETE: include perdita della callback, replay/seconda scheda, denial, logout, quota, chiavi diverse, uscita incerta e risposta terminale. I test non accedono a un tenant Kinde reale né a D1 Production e non sostituiscono la CI exact-SHA.

Prima di abilitare la cancellazione Production: inventario live e consenso specifico per l'identità di prova, attivazione controllata di Recovery/flag/secret con permessi minimi, prova della chiave in custodia, criterio per `provider-reconciliation-required`, regole privacy/DPA/retention, smoke E2E e rollback/procedura di supporto. **Non eseguire una DELETE reale con il solo GO al codice.** Il frontend pubblico resta identity-only, e una route raggiungibile ma chiusa dal flag non equivale a una funzionalità utente disponibile.
