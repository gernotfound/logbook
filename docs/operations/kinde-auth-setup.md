# Kinde — configurazione del provider per TheLogBook

> **Guida operativa con checkpoint storici.** La [checklist attiva unica #1063](https://github.com/gernotfound/logbook/issues/1063) sostituisce le vecchie issue come luogo di avanzamento. I riferimenti datati conservati nelle sezioni cronologiche sono **prove storiche**, non attività ancora aperte. Verificare sempre HEAD, codice e provider prima di usarli.


**Quando leggere:** configurazione Kinde, email/password, Google, OAuth/sessioni, callback e collaudi del provider. **Non inferire:** prove datate di login non attestano fitness account, consenso, recupero, email reset o Safari; lo stato live richiede readback competente.

**Confine del gruppo D (04/12):** la [mappa di lifecycle Kinde](../../.agents/rules/account-lifecycle.md#target-kinde-selezionato--contratto-corrente) distingue login pubblico identity-only, sessione applicativa (logout **non** SSO/global), guest locale, trasferimento **solo tramite registrazione di un nuovo principal TheLogBook o ripresa dello stesso intento guest dopo callback interrotto**, mai login/import verso account già esistenti estranei, e cancellazione account CF-06 non attivata nel pubblico. Le note storiche sul login verso account esistenti, sulle callback non montate o sulle vecchie prove Kinde non descrivono l'import guest attuale. Minimo password 15 code point e collegamento Google/email rimangono soggetti a verifica live del tenant, senza dedurla dai test.

**Checkpoint successivo 04/12/2026:** su [`main c357bc9b`](https://github.com/gernotfound/logbook/commit/c357bc9bba562d3473f844416c3f37baec450869) il rilascio identity-only è stato verificato in [CI/deploy/smoke](current-guide.md); D1 app **23** migrazioni, Recovery **5** sigillata. La `0023` e il callback guest non abilitano il trasferimento o il fitness pubblico. Le versioni e i ledger citati di seguito appartengono ai checkpoint datati: non usarli come inventario live.

**Checkpoint storico di rilascio (03/12/2026, precedente alla 0023):** [PR #1655](https://github.com/gernotfound/logbook/pull/1655)
integrata su `main 1e59bbfb`, versione **2.897.0**. Il witness nel callback
e nella sessione Kinde è distribuito: [CI main #47072131341](https://github.com/gernotfound/logbook/actions/runs/47072131341),
[API/AuthGate #47072600979](https://github.com/gernotfound/logbook/actions/runs/47072600979),
[Kinde #47072795577](https://github.com/gernotfound/logbook/actions/runs/47072795577),
[Static Assets e smoke #47072960003](https://github.com/gernotfound/logbook/actions/runs/47072960003)
tutti `success`; readback Cloudflare dei quattro Worker al 100%.
La D1 applicativa mostra `22/22` e Recovery `5/5 sealed/generation 1`.
Il proprietario aveva verificato un login Kinde ordinario post-schema
prima del rollout; nessun tentativo guest→Kinde witness è stato
collaudato end-to-end con il provider dopo la distribuzione.

**Codice candidato integrato su main con PR #1660, ma non montato nella UI pubblica:** l'adapter
`src/lib/auth/kindeCandidateGuestTransferStart.ts` lega la prenotazione
guest all'avvio OAuth via POST same-origin e risposta JSON (non al form
del login ordinario), imponendo issuer Kinde HTTPS pin-nato, callback
dell'app e ricontrollo della generazione guest prima della navigazione.
Il successivo `inspectKindeGuestTransferOAuthReturn()` verifica in sola
lettura la ricevuta locale della scheda, il vault guest sbloccato e il witness
trusted della sessione Kinde prima e dopo la risposta del Worker,
anche se il consenso account non è stato ancora raccolto. La ricevuta
in `sessionStorage` può essere copiata in finestre con `opener` e non
prova l'unicità della scheda: nessun grant o import è implicito.
Questa osservazione non sostituisce la preflight di trasferimento con consenso.
Il pannello `KindeCandidateGuestTransitionGate`, caricato solo con
configurazione candidata esplicita, propone avvio, verifica del ritorno e
annullamento protetto della prenotazione guest, senza promesse di import
già completato. La schermata pubblica rimane quella di blocco.
Non è collegato alla schermata pubblica, non conferisce consenso account,
non legge/scrive dati salute cloud e non rimuove il guest: fallimenti e
tentativi scaduti richiedono recupero/annullamento esplicito. La #1063
mantiene residui e GO distinti; fitness pubblico NO-GO.

**Controllo conflitti solo candidato v2.900.0:** il nuovo
`inspectKindeGuestTransferCollision()` è in sola lettura e
segnala account già popolato o con recupero da completare; non sceglie
cosa sovrascrivere e non tocca l'archivio guest né la D1.

**Preparazione persistita candidata v2.902.0:** il marker
`guestKindeHandoff` viene scritto nell'archivio guest AEAD in una
transazione IndexedDB dopo il preflight OAuth+sessione e il primo
consenso account **separato**. Resta leggibile soltanto con la
generazione guest attiva; il record non è un'autorizzazione
trasferibile all'account, non porta il guest in modalità account
e non abilita nessuna chiamata fitness pubblica.
Recupero del marker, digest stale e annullamento esplicito sono
casi separati dalla futura riconciliazione D1.

**Escrow cifrato nell'account (solo candidato v2.902.0):**
`stageKindeGuestAccountEscrow()` ripete l'attestazione OAuth e
consenso account e scrive un record AEAD create-only con la
**DEK dell'account**, senza toccare i dati business account.
Un tentativo identico conserva il ciphertext originario, mentre
una scelta diversa o un record corrotto richiedono recupero
esplicito. `inspectKindeGuestAccountEscrow()` richiede la
sessione Kinde e il consenso ancora attivi dopo il cambio
della modalità, ma offre solo un'osservazione dell'escrow.
Il ledger e l'ACK D1 non sono prodotti da questa fase;
il frontend pubblico resta identity-only.

**Checkpoint storici, non condizioni ancora aperte:** [#1656](https://github.com/gernotfound/logbook/pull/1656) ha integrato lo schema `0022` su `main 6ea022c4` (v2.894.0), applicato separatamente alla D1 Production dopo GO; [#1657](https://github.com/gernotfound/logbook/pull/1657) ha successivamente portato il contesto su `main d2af862c` (v2.895.0). La precedente CI [#46988778795](https://github.com/gernotfound/logbook/actions/runs/46988778795) era `success` su `dfe2dadf`, non sul candidato corrente. Quando furono scritti quei checkpoint, il nuovo login post-schema non era ancora attestato: la verifica successiva è riportata sopra.

**Checkpoint storico CF-03 T2, 30/11/2026:** la [PR #1591](https://github.com/gernotfound/logbook/pull/1591)
è integrata in `main 9e4c9eec221b199461522e5765da1991f1d84c19`
(v2.837.0): replay OAuth concorrente e cambio owner A→B→A sono regressioni
superate su SQLite/Worker reali in fixture sintetiche, con [CI exact-SHA](https://github.com/gernotfound/logbook/actions/runs/46472949732)
e CodeQL verdi. Non sono test del tenant Kinde Production, non avviano il
fitness pubblico e non introducono una politica di sessione unica. La
sessione D1 nel codice scade a **7 giorni fissi** senza rinnovo per attività;
il limite assoluto di 30 giorni è un secondo tetto, non un'estensione.

**Vincoli Kinde Free da attestare nel tenant:** la documentazione ufficiale
prevede [OTP a sei cifre, con scadenza predefinita di 120 minuti](https://docs.kinde.com/testing/playwright/test-passwordless-flows/);
[modificarne la durata richiede Scale](https://docs.kinde.com/build/set-up-options/access-policies/).
Il minimo password Kinde di base è otto caratteri: il workflow TheLogBook da
15 code point per iscrizione/reset è presente e testato nel repository, ma
non è provato live nella nuova baseline. Per [Google social](https://docs.kinde.com/authenticate/about-auth/identity-and-verification/),
il provider usa la configurazione di trust dell'email: `Verify, then trust`
era stato dichiarato salvato dal proprietario, non verificato con readback
indipendente dopo il fresh start. Non cambiare il piano, il tenant o il
linking sulla sola base dei default documentati. Signup, email non
verificata, reset, OTP monouso, logout SSO, `auth_time` di cancellazione e
Safari/iOS devono ancora essere provati con un collaudo autorizzato.

**Readback Cloudflare 30/11/2026:** `D1_API` è già presente come service binding
su `thelogbook-frontend`; l'accesso utente rimane identity-only e questa
configurazione non autorizza consenso, ADK o API fitness. Il programma
usa la D1 app Production e Recovery Production separata, non una D1 remota
di test. Le note di novembre sotto sul frontend senza `D1_API` sono storiche.

> **24/11/2026 — checkpoint storico:** accesso Google/logout/rientro nello stesso browser riferiti dal proprietario il 21/11 (#1057); precedente email/password verificata il 17/11. Non equivalgono a reset/verifica email, linking, policy password o Safari reali collaudati. Il candidato di cancellazione #1404 richiede discovery dello stesso issuer e `auth_time` effettivo (non ora di emissione JWT), state/PKCE/nonce monouso, stessa sessione/owner e Kinde Management soltanto dopo erasure applicativa. Il discovery del tenant registrato il 24/11 in #1404 omette mfa/phr: il candidato nega l'ingresso. Nessun nuovo callback o permesso Management live attivato. **Allora** il frontend identity-only non aveva D1_API; [quadro operativo](cloudflare-current-state.md) e #1060 prevalgono per lo stato corrente sugli snapshot datati sotto.

> **19/11/2026 · Revoca/diritti Kinde (CF-05, candidato isolato).** Il browser dispone dei boundary `withdrawKindeCandidateHealthConsent` (preflight sessione/consenso e marker `pending:1` durevole prima di ogni POST) e `withKindeCandidateRightsKey` (solo custodia della chiave cloud preesistente dopo revoca, sessione pin-nata e zeroizzazione). Non sono collegati alla UI pubblica: la revoca effettiva è irreversibile e deve essere preceduta da una scelta esplicita con possibilità di esportare. I test usano primo accesso sintetico, Worker e SQL D1 isolati, simulano risposta POST perduta e fallimento storage. La precedente assenza di lettura dei documenti è stata superata **nel codice candidato** dalle route `/v1/rights/scan`, dalla composizione JSON `kindeCandidateRightsExport.ts` e dalla riconciliazione read-only `reconcileKindeCandidateWithdrawal()` del POST perso: la revoca resta eseguibile solo con conferma esplicita, anche se l'email ha perso verifica. `KindeCandidateWithdrawalPanel` e `KindeCandidateRightsPanel` sono accessibili esclusivamente con entrambi i flag candidati e **non** dalla PWA pubblica identity-only. La scansione rights può leggere soltanto i documenti ancora presenti prima del cutoff del job, non garantisce completezza o formato ripristinabile; la riconciliazione non conferma l'erasure completa. Non equiparare `withdrawn` al soddisfacimento integrale dei diritti. Mancano collaudi dei provider e browser reali e della custodia indipendente KEK.



> **19/11/2026 · Bridge React candidato, nessun GO fitness.** `useKindeAccountSession` dispone di un ingresso esplicito per il bootstrap cifrato Kinde→D1, vincolato a sessione e consenso: il provider pubblico lo lascia disabilitato (`candidatePreparationEnabled: false`) e non effettua nuove chiamate API al login. Quando invocato nelle fixture isolate, scarica dinamicamente il bootstrap, rifiuta generation/cookie obsoleti e chiude il vault al termine dell'osservazione, anche se D1 ha restituito un checkpoint valido. Restano invariati `currentUser: null`, l'assenza del reader account e il blocco delle schede fitness. Il frontend reale non ha ancora `D1_API` e il Worker D1 non espone ancora la KEK cloud; nessun binding o secret è stato modificato.


> **18/11/2026 · Preparazione runtime Kinde, non GO fitness.** Da v2.530.0 la lettura di sessione Kinde è condivisa dal provider React e dalla schermata di ingresso senza una seconda lettura indipendente. Il provider pubblica soltanto una presenza osservata: `GuestOnlyAuthProvider.currentUser` resta nullo, `identityOnly` resta attivo e non esiste un owner fitness/grant né una chiamata ADK/consenso dal percorso pubblico. I bridge candidati per consenso, vault e D1 devono essere completati e verificati, quindi integrati con una nuova authorization indipendente prima di abilitare schede fitness. Nessuna configurazione OAuth, cookie, secret o binding cambia con questa release.


> **18/11/2026 · Guest isolation E2E v2.531.0:** una prova Playwright sul browser Chromium reale blocca e osserva Auth Kinde/Firebase e route sanitarie per tutta la sessione guest già attivata; verifica archivio cifrato in IndexedDB, seconda scheda e recupero offline del medesimo valore. Non implica che gli SDK legacy non siano più inclusi nel bundle, né una prova Safari/iOS o un grant fitness. Il primo CI rosso ha dimostrato che `src/lib/firebase.ts` importava e inizializzava reCAPTCHA Enterprise anche durante il guest; v2.531.0 rimanda tale bootstrap alle chiamate Firebase protette (`getDb` prima di Firestore, `ensureAppCheck` prima dei token), preservando il fail-closed. Unit test su import inert + ordine di inizializzazione e riesecuzione E2E sul nuovo SHA. Nessun servizio provider è configurato/alterato da questo cambio.

## CF-03 · disaccoppiamento fonte owner Firebase (18/11/2026, v2.525.0)

La `GuestOnlyAuthProvider` è l'autorità UI corrente e non rappresenta account autenticati. Nel precedente codice, il semplice import di `src/lib/firebase.ts` registrava globalmente il suo `auth.currentUser` nel lettore owner, pur senza montare il vecchio `AuthProvider`. Questo consentiva a una sessione Firebase persistita di influenzare `storageOwner()` e i blocchi di purge durante il bootstrap Kinde-first.

Ora il reader Firebase viene installato unicamente dal vecchio `AuthProvider` **quando effettivamente montato** (ancora usato dalle suite storiche), con lease per mount e teardown. Un import Firebase isolato non conferisce owner. Un vecchio `logbook_authenticated_owner` rimane intatto per sicurezza/recovery ma non determina l'owner corrente quando nessun provider è montato; il valore viene comunque validato e la corruzione blocca la lettura. I test coprono l'assenza di adozione in Kinde-first, l'esclusione di provider concorrenti e la sopravvivenza del reader a smontaggi parziali. Nessuna sessione Kinde viene automaticamente riconosciuta come autorizzazione ai dati salute.

**Verifiche residue:** Firebase Auth/App Check possono ancora inizializzarsi attraverso import legacy in `healthConsent.ts`, DB e UI; occorre eliminarli dal grafo runtime, non soltanto dal lettore owner. Restano separati sessione Kinde, primo consenso, archivio device e ADK, D1 API, journal/ACK, diritti/erasure e collaudi browser reali. Nessun provider live o binding modificato.


## CF-03 · ingresso Kinde e lifecycle guest separati dal provider account Firebase (18/11/2026, v2.524.0 candidata)

Il bootstrap della PWA monta `GuestOnlyAuthProvider`, che espone soltanto il guest locale protetto e nessun `currentUser` account. La UI Kinde rimane `identityOnly`, separata dai dati fitness; i metodi autenticati Firebase sono rifiutati. `AccountDeletionRecovery` relativo ai vecchi account è stato rimosso dal codice, dopo aver verificato che era già non montato. Le regressioni controllano inizializzazione anonima, rifiuto comandi Firebase, revoca guest cross-tab e logout locale.

Non confondere questo cambio con la rimozione degli SDK Firebase dal bundle: `db.ts`, `healthConsent.ts` e componenti di impostazioni importano ancora il provider; il lettore globale UID Firebase vive ancora nel modulo legacy. Finché questi percorsi non sono convertiti, non promettere nessuna richiesta Firebase per il guest. Kinde non ha ancora il lifecycle owner/vault/consenso/ADK/sync/rights/erasure collegato, il D1 sanitario non è pubblico e un account creato ora non può ancora usare le funzioni fitness. Questa fase non attiva la salute o modifica i provider live.

## CF-03 · ritiro della schermata Firebase non montata (18/11/2026, candidato v2.523.0)

L'ingresso account della PWA usa già `KindeAccountEntry identityOnly` e non monta più il form `LoginBox`. La vecchia implementazione Firebase email/password/Google, senza chiamanti nel codice UI, è rimossa insieme ai test dedicati al suo comportamento pre-lancio. I controlli di branding e tipografia ora puntano alla schermata effettivamente mostrata; le suite Kinde esistenti conservano i test dell'ingresso hosted, cookie/CSRF, errori, guest e conferma identità.

**Limite della fase UI precedente:** l'AuthProvider Firebase era ancora montato in v2.523.0; da v2.524.0 il bootstrap usa il guest-only provider, ma vari consumer di archivio/consenso/replica usano ancora Firestore. Questo incremento non configura il tenant, non abilita l'accesso fitness D1, non trasferisce archivi guest e non rende utilizzabile un nuovo account nelle funzioni salute. Per riuscirci servono un provider Kinde unico, local vault e session fencing, consenso/ADK, journal/ACK, diritti, erasure e prove runtime. Nessuna API sanitaria o dato reale viene attivato.


## CF-03 · blocco guest → Firebase dall'interfaccia (17/11/2026)

Il vecchio login Firebase non deve più ricevere un archivio guest tramite il pulsante «Accedi» della PWA o la scheda Account ospite. Il primo presenta un dialog con focus confinato, Escape e ritorno alla modalità locale; il secondo mostra un avviso, non i form Google/email del provider precedente. Nessuna richiesta login, consenso o sync viene avviata e nessun dato, vault, journal o generazione guest viene attribuito a un UID.

Il trasferimento guest→Kinde è **ancora bloccato**, non implementato: in futuro serviranno una scelta esplicita, owner e sessione Kinde attestati, consenso account separato e verifica durevole di local commit/ADK/ACK/recovery. Il logout guest protetto resta invariato. Firebase AuthProvider e i rimanenti chiamanti autenticati sono ancora nel runtime; questo incremento non è un cutover completo.

## CF-03 · continuità browser Kinde fissata prima delle richieste (17/11/2026)

L'osservatore di identità, la lettura di consenso e la consultazione dello stato replica candidati catturano un cookie CSRF di sessione prima della prima richiesta HTTP. Lo ricontrollano dopo ogni risposta, anche quando UID, epoca e revisione consenso rimangono invariati in una nuova sessione. Cookie mancanti sono ammessi unicamente per un 401 canonicalmente signed-out; un 200 authenticated senza cookie canonico, cookie duplicati o valori malformati falliscono chiusi. Primo consenso e bridge journal passano esplicitamente la stessa sorgente cookie ai rispettivi controlli annidati. Le richieste HTTP non aumentano.

È una garanzia di continuità client, non un'abilitazione del vault, una concessione di consenso o un'approvazione delle API sanitarie. Il provider applicativo Kinde, l'owner locale, guest→account e il cutover Firebase rimangono da integrare e collaudare.
## CF-03 · disaccoppiamento sorgente UID da Firebase (17/11/2026)

Il core `session.ts` usa un lettore di identità autenticata fornito dal provider attivo, invece di importare Firebase. Il provider legacy registra questo lettore solo quando la fixture `tests/fixtures/LegacyFirebaseAuthProvider.tsx` viene montata nei test. Il lettore non assegna permessi, vault né consenso: per adottare Kinde occorrerà rimuovere il provider Firebase, gestire generazioni e cookie di sessione, e collaudare il trasferimento dell'owner e i journal D1. Questo passaggio non abilita la registrazione fitness dei nuovi account.
## CF-03 — Lettura completa e autenticata D1 prima del cutover (candidato 17/11/2026)

Il bridge `inspectKindeCandidateCloudCheckpoint` unisce le prove Kinde/consenso, un cookie CSRF fissato prima del primo HTTP, l'ADK cloud a vita di singola operazione, una scansione D1 completa sulla stessa revisione, AEAD per UID/percorso e una rilettura finale di sessione e consenso. L'ADK viene azzerata nel `finally` anche dopo errori di scansione e cambio identità. Una scansione vuota non crea una copia locale.

**Non montato in React, login, IndexedDB né sync.** La lettura restituisce una mera osservazione, non un permesso a idratare, creare owner, adottare una replica, cancellare journal o riconoscere ACK. Prima del collegamento pubblico servono il provider Kinde completo, i gate della sessione/vault locale, riconciliazione del journal, recovery, prova HTTP isolata e un collaudo con nuovo account reale. `D1_API` resta non pubblicato.

## CF-03 · ritorno alla PWA con verifica della sessione

Nel candidato, dopo la verifica OAuth e l'emissione della sessione D1, il Worker indirizza il browser a `/`. La root React verifica nuovamente la sessione tramite `/api/auth/session` nel ramo Kinde solo-identità. La pagina `/verifica-accesso` rimane disponibile per controlli diretti. La callback autorizzata su Kinde rimane `/api/auth/kinde/callback`: cambia soltanto la destinazione della risposta del Worker. Il guest attivo resta nell'archivio locale. Il provider Firebase ancora montato e il collegamento a consenso, chiavi e replica restano da sostituire prima del collaudo funzionale completo.

## CF-03 · protezione sincrona delle azioni Kinde da eventi foreground (17/11/2026)

Durante logout, primo consenso candidato o avvio modalità ospite, un evento `focus`/`online` può arrivare prima che React pubblichi lo stato `busy`. La schermata usa perciò un latch sincrono della singola azione: l'osservatore foreground non invalida la relativa generazione nel mezzo dell'operazione. Una risposta già obsoleta continua a non concedere alcun permesso; il latch viene sempre rilasciato anche in caso di errore. I callback registrati da un effetto smontato non possono avviare controlli tardivi. Regressioni riproducono deliberatamente gli eventi nello stesso turno della richiesta.

## CF-03 · verifica della sessione Kinde al ritorno in primo piano (17/11/2026)

La variante React `KindeAccountEntry identityOnly` ricontrolla la sessione applicativa Kinde quando la finestra riprende il focus, torna visibile o recupera la connettività. Eventi di visibilità/focus nello stesso turno vengono accorpati; le risposte vecchie non possono prevalere su una lettura successiva grazie alla generazione dell'osservatore. In caso di errore il pannello resta bloccato, senza autorizzare consenso, chiavi cloud, fitness o replica; un accesso hosted successivo rimane una scelta esplicita. Nessun evento di foreground legge dati guest.

Questo controllo **non risolve né diagnostica** da solo l'anomalia del form HTML nativo su `/verifica-accesso` nel browser normale, né sostituisce l'`AuthProvider` Firebase. Per attribuire la causa al Service Worker, ai cookie o al gateway occorre osservare il POST originale e la risposta/redirect nel browser interessato, senza cancellare lo storage.

## CF-03 · recupero login quando la verifica sessione non è disponibile (17/11/2026)

**Nuova osservazione del product owner:** il login email/password e il cambio password hosted Kinde sono riusciti in incognito; nel browser normale, dalla pagina diagnostica `/verifica-accesso` il pulsante native POST `Avvia accesso con Kinde` non produce un avanzamento visibile. **Non è dimostrata la causa del secondo comportamento**: possono concorrere stato Firebase persistito, cookie Kinde, Service Worker, estensioni o una risposta HTTP bloccante. Non assumere che il 403 della sessione precedente sia ricomparso senza acquisire Network/response. Il Service Worker corrente esclude esplicitamente dalla navigazione offline `/verifica-accesso` e `/api/auth/*`, ma una installazione/stato preesistente richiede verifica runtime.

**Incremento sicuro:** la variante React `KindeAccountEntry identityOnly`, se il doppio `/api/auth/session` è inconcludente (rete/403/503/cookie incoerenti), mostra anche un pulsante esplicito per riavviare OAuth Kinde usando l'unico POST same-origin `/api/auth/kinde/start`. Questo non fa diventare autentica una sessione non verificata e non tocca consenso/vault/journal. Il server conserva rate limit, state e CSRF e il login richiede callback/sessione valida. La diagnostica HTML rimane un percorso distinto, da analizzare nel browser normale senza cancellare storage/IndexedDB.


## CF-03 · prima schermata account React Kinde senza permessi fitness (17/11/2026, candidato v2.506.0)

La schermata di primo accesso della PWA React usa `KindeAccountEntry identityOnly` per gli utenti senza account Firebase e senza modalità ospite. La sessione Kinde confermata viene visualizzata come **identità verificata**, ma senza accesso a `/v1/consent/status`, consenso 18+, vault, ADK, replica o altri dati. La scelta `Continua senza account` conserva l'attivazione guest isolata anche senza rete o quando Kinde è indisponibile; non trasforma il 503 in una prova di identità né concede il cloud. Per Kinde autenticato non avviene alcuna adozione guest o owner. La UI guest→account precedente rimane provvisoriamente Firebase: non eseguire un trasferimento su Kinde fino al nuovo contratto verificato. `AuthProvider` e `src/lib/sync/session.ts` dipendono ancora da Firebase. Callback OAuth resta nella diagnostica `/verifica-accesso`; ciò consente collaudi isolati ma non equivale a un ingresso applicativo completo. Verificare logout Safari/tab, consenso/chiavi/replica e guest→account prima di ritirare Firebase.


## CF-03 · sessione Kinde reale verificata, logout D1 diagnostico (17/11/2026)

**Prova browser del product owner:** creazione account email/password Kinde, callback verso `/verifica-accesso`, letture ripetute di `POST /api/auth/session` con `authenticated=true`, `emailVerified=true`, `fenceEpoch=1`, `healthConsentRevision=0`. Il precedente 403 sulle POST vuote è stato corretto nella PR #1198. Nessun UID o dato identificativo del soggetto nel repository.

**Nuova verifica logout:** nella pagina diagnostica compare dopo il 200 autenticato il pulsante `Termina sessione TheLogBook`: usa solo il cookie host-only CSRF, chiama `POST /api/auth/logout` same-origin e richiede una successiva risposta 401 canonica prima di confermare la revoca. Un 200 perso, un cookie assente, un 403 o una nuova sessione non sono prove di logout. **Non effettua logout SSO Kinde né purge device/IndexedDB**. Test simulati e CI richiedono conferma con browser reale, comprese corse fra schede.

**Confini aperti:** `src/main.tsx`, `AuthProvider` e il login da ospite in `LoginBox` usano ancora Firebase. La variante `KindeAccountEntry identityOnly` è montata nell'ingresso account React; i percorsi candidato consenso/ADK/journal/replica non sono pubblicamente attivi perché le rotte e il lifecycle account non sono ancora completamente integrati. Prima del cutover serve isolare owner/sessione/guest, dimostrare consenso 18+ e legal, chiavi indipendenti, journal durevole, ACK cloud, offline e diritti. Google e reset email non sono collaudati.


## CF-03 · ritorno Kinde isolato da Firebase (17/11/2026, candidato v2.503.0)

**Evidenza browser del proprietario:** dopo la callback Kinde, l'utente raggiunge la homepage, dove il form `Registrati` della vecchia `LoginBox.tsx` chiama ancora `validatePassword` Firebase e riceve HTTP 403 da `identitytoolkit.googleapis.com/v2/passwordPolicy`. Lo stack `background.js` / `runtime.lastError` negli allegati è riconducibile a estensioni browser e non prova una causa Kinde. Il ritorno alla homepage è un `303` voluto, **non** una prova che il frontend sia stato convertito. Il login Kinde va certificato tramite il successivo `/api/auth/session` 200 valido e non con l'URL di destinazione.

**Intervento di perimetro temporaneo:** dopo il code exchange, verifica OIDC, owner D1 e sessione emessa, la callback risponde ora `303 Location: https://thelogbook.me/verifica-accesso` invece di `/`. Il documento pubblico noindex e no-store esistente effettua la lettura `POST /api/auth/session` automaticamente all'arrivo e permette un nuovo controllo manuale. Non chiede, legge o conserva password, auth code, token o dati salute. Il cookie di sessione resta HttpOnly e host-only; la verifica distingue status verificato, 401 signed-out e indisponibilità. Una risposta 200 non avvia consent, dati salute, guest o sync. Test aggiornati al nuovo redirect, replay one-use, HTTP Worker e diagnostica.

**Vincolo ancora aperto (CRITICAL, CF-03/CF-04/CF-05/CF-09):** la root `/`, `AuthContext`, `LoginBox`, Firestore/App Check e diversi consumer di `DB` dipendono ancora da Firebase. La correzione evita di inviare l'utente sulla form Firebase durante il **collaudo**, ma **non chiude Firebase né completa il cutover della PWA**. Il lavoro definitivo deve sostituire il provider React, guest locale, consenso, storage/ADK, replica/ACK, diritti ed erasure tramite adapter Workers/D1 con gate e regressioni prima di rimuovere Firebase. Non disabilitare o cancellare provider esistenti finché non sono censiti e sostituiti i percorsi realmente in uso; nessuna migrazione di account/dati pre-lancio. Rimuovere questa deviazione diagnostica quando la root Cloudflare sarà pronta.


## CF-03 · correzione audience ID token (17/11/2026, candidato v2.502.0)

**Evidenza osservata:** sul callback reale il browser segnala HTTP 503 con fase fissa `id-token-audience`. Questo prova il fallimento del controllo JOSE su `aud`, non fornisce il valore effettivo del claim né autorizza a leggere o registrare token. Il provider Cloudflare ha confermato in sola lettura la presenza dei cinque secret OAuth, senza valori, e un deploy del Worker Kinde privato.

**Root cause nel contratto applicativo:** il codice precedente validava l'ID token contro una audience indipendente (`KINDE_ID_TOKEN_AUDIENCE`); nelle fixture questa era l'URL issuer. OpenID Connect Core richiede invece che `aud` contenga il `client_id` dell'applicazione destinataria. La guida Kinde per il test delle proprie API mostra il client ID fra le audience dell'ID token. Lo stesso `client_id` viene già usato per PKCE/token exchange e `azp`: riutilizzarlo per `jwtVerify` elimina la configurazione divergente, **senza** accettare token destinati ad altre applicazioni. La verifica access token mantiene la distinta audience API.

**Cambio mirato:** la callback richiede che `aud` includa `KINDE_CLIENT_ID`, accettando come eventuale secondo destinatario soltanto l'issuer già verificato (forma array documentata da Kinde), tramite il verificatore, preservando RS256/JWKS, issuer, nonce, subject, `azp`, scadenze, email verificata, `at_hash`, state monouso, rate limit, D1 e revoca. Test firmati coprono ID token con `aud` client ID, audience non autorizzata e token con solo issuer. Nessuna lettura o modifica dei secret Cloudflare, di Kinde, del database o dei dati utente. **Il precedente secret `KINDE_ID_TOKEN_AUDIENCE` resta ancora presente nella configurazione Cloudflare e nel controllo provider, ma non è più letto dal runtime:** rimuoverlo solo con successivo cambiamento coordinato di script, test e risorse autorizzate, senza inventare valori.

**Prova ancora necessaria:** dopo gate CI exact-SHA, merge e readback del deployment sul vero `main`, un nuovo tentativo di login deve verificare il percorso reale; il successo del codice non è già un login riuscito. Non riutilizzare mai il vecchio URL callback o il code/state. Se il provider reale non emette il client ID in `aud`, l'errore resterà chiuso e occorrerà evidenza affidabile sul contratto Kinde, senza allargare l'allowlist. Le fasi diagnostiche temporanee restano da rimuovere prima del GO finale.

Fonti: https://www.itu.int/rec/dologin_pub.asp?id=T-REC-X.1285-202505-I%21%21PDF-E&lang=e&s=type e https://docs.kinde.com/developer-tools/your-apis/test-your-api-user-token/.


## CF-03 · callback Kinde: differenziare durata JWT e sessione (17/11/2026, candidato v2.501.0)

**Prova browser recente:** la callback hosted sulla v2.500.0 ha risposto `503 {"error":"authentication-unavailable","phase":"access-token-lifetime"}`. Questa fase viene prodotta *solo* quando il JWT access ha superato `jwtVerify` (firma RS256/JWKS, `iss`, audience, expiry), `azp`/subject/grant/iat/exp e poi `exp - iat > 86400`: **non è un token scaduto**, ma una durata del token superiore al tetto arbitrario della nostra callback. Il valore esatto e le impostazioni dell'app Kinde non sono stati letti, né servono dati o JWT reali. Non conservare mai URL completi di callback, code, state o token.

**Contratto ufficiale:** Kinde documenta [access token di default 86.400 s, configurabili per applicazione](https://docs.kinde.com/build/tokens/configure-tokens/) e **sconsiglia** di estenderne la durata oltre un giorno perché credenziali API sottratte potrebbero restare valide sino a `exp`. Nel nostro login OAuth, però, il JWT access arriva tramite **una sola** richiesta server-side `authorization_code` + PKCE dopo il consumo atomico dello stato D1 vincolato al cookie: non viene mai salvato, condiviso col browser né usato come credenziale API. La prova dell'identità richiede separatamente **ID token firmato RS256**, issuer/audience/client/subject corretti, nonce originario, emailVerified e ID-token `iat`/`exp` con durata massima 3600 s, oltre al binding `at_hash` se presente. La sessione TheLogBook è emessa dopo verifica owner D1 e mantiene scadenza/revoca indipendente.

**Correzione minima:** eliminare il limite `exp-iat <=86400` **soltanto** nel verificatore access JWT della callback monouso, preservando i controlli `exp > now`, `exp > iat`, `iat <= now+skew`, firma, issuer, audience, azp, sub e grant umano. Il verificatore **generale/API** rimane limitato a **900 s**, indipendentemente dalla configurazione Kinde. Il codice non considera un access token lungo autorizzazione persistente. Rimuovere `access-token-lifetime` dalla whitelist diagnostica della callback perché non più raggiungibile; mantenerlo per rifiuto verificabile sulle credenziali API. Fixture firmate verificano 24h, 24h+1 e 72h nella sola callback, rifiuti dell'API, token scaduti/falsi, email non verificata, nonce errato, ID token troppo lungo, D1 login, replay e no-success su guasto.

**Rischio residuo distinto dal login:** la durata reale degli access token Kinde è >24h per almeno il token osservato; potrebbe essere una personalizzazione del tenant o un offset d'emissione. **Prima del GO finale, verificare in Kinde il valore Tokens → access token expiry e ripristinare una durata appropriata**, senza modificare ora impostazioni OAuth/credenziali del provider né attribuire al test un valore esatto non visto. Token API sottratti restano a rischio fino a `exp`; il limite 900 s del nostro verificatore impedisce comunque l'accettazione da parte di quel boundary. La separazione dei ruoli rende il login indipendente da una TTL non rilevante per la sua sessione. Il collaudo con Kinde reale resta obbligatorio dopo main/gate/deploy; se emerge un'altra `phase`, non allentare automaticamente il controllo successivo. Eliminare le fasi diagnostiche temporanee prima del GO.


## CF-03 · login Kinde access-token: diagnosi verificabile (17/11/2026, candidato v2.500.0)

**Evidenza nuova del collaudo manuale:** dopo il deployment della v2.499.0, una callback hosted Kinde da un nuovo tentativo ha risposto `503 {"error":"authentication-unavailable","phase":"access-token"}`. Lo stato OAuth browser-bound è stato consumato, la risposta del token endpoint è stata accettata ed è iniziata la prova crittografica dell'access token, **prima** della verifica ID token e di qualunque sessione D1. Il precedente `phase=id-token` proveniva da un altro tentativo: non dimostra che il provider emetta sempre lo stesso tipo di JWT, né che i due errori abbiano la stessa causa.

**Codice verificato:** `cloudflare/auth/kinde-oauth-flow.mjs` passa già `audience: config.apiAudience` alla richiesta `/oauth2/auth`, insieme a `openid email profile`, PKCE S256, nonce e state. Non manca il parametro audience. `kinde-token-verifier.mjs` però trasformava in `invalid-kinde-token` tutti i fallimenti `jose.jwtVerify` e i claim custom, perciò `access-token` copriva un problema di chiave pubblica, un'audience o issuer diverso, una scadenza, il client `azp`, un subject o una vita token non consentiti. **La causa concreta non è ancora nota e i Secret non sono stati letti o cambiati.**

**Patch temporanea:** conserva RS256, JWKS, issuer, audience, azp, subject, iat/exp e il tetto di 24h esclusivo per il code-exchange monouso, e continua a non usare quel JWT come credenziale API. Dopo validazione e consumo del browser-bound state, i soli 503 possono esporre una fra le categorie fisse `access-token-format`, `access-token-audience`, `access-token-issuer`, `access-token-expired`, `access-token-key`, `access-token-signature`, `access-token-algorithm`, `access-token-client`, `access-token-subject`, `access-token-grant`, `access-token-timestamps`, `access-token-lifetime` oppure `access-token` generico. La classificazione JOSE usa soltanto `error.code` e, dove disponibile, il nome immutabile del claim `aud` o `iss`. Non serializza errori/causes/valori/JWT/header/email/UID/cookie/code/nonce/URL e non crea log o tracking.

**Hardening collegato e fondato sulle fonti:** Kinde documenta `gty` come array nei token M2M, per esempio `["client_credentials"]` (https://docs.kinde.com/machine-to-machine-applications/about-m2m/token-structure-and-claims-for-m2m-applications/). Il vecchio confronto solo stringa non intercettava questa forma. I token macchina sono ora rifiutati sia quando `gty` è stringa sia quando un array contiene `client_credentials`; il normale `gty: ["authorization_code"]` resta valido. La libreria `jose` già supporta `aud` come array con destinatari multipli: non introdurre un workaround o un'allowlist larga in assenza di evidenza. Kinde documenta i requisiti JWT in https://docs.kinde.com/developer-tools/about/using-kinde-without-an-sdk/ e https://docs.kinde.com/build/tokens/about-access-tokens/.

**Prossimo gate:** dopo CI exact-SHA, Main Release Gate, CodeQL, deploy Kinde privato e readback Cloudflare, fare **un nuovo tentativo** con l'account Kinde esistente da `https://thelogbook.me/verifica-accesso`. Comunicare **esclusivamente il valore `phase`** se resta 503 (senza URL callback, token, codice o password); una risposta 303 al frontend seguita da session-status 200 verificato dimostra solo l'accesso, non il GO di consenso/dati sanitari. Utilizzare la fase reale per correggere la root cause; non spegnere validazioni JWT, nessuna attivazione D1 sanitaria. La diagnostica temporanea deve essere rimossa prima del GO finale.


## CF-03 · ID token: individuazione del controllo fallito (17/11/2026, candidato v2.499.0)

**Evidenza runtime dell'owner:** dopo la diagnostica della v2.498.0, una nuova callback hosted Kinde è stata rifiutata con `503 {"error":"authentication-unavailable","phase":"id-token"}`. Questo dimostra che il processo ha completato il token exchange, ha accettato il formato della risposta, ha superato la verifica preliminare dell'access token ed è entrato nella verifica `jwtVerify` sull'ID token. **Non prova** ancora quale fra firma/JWKS, issuer, audience, scadenza o algoritmo sia fallito. `auth_principals` e `auth_sessions` non sono stati creati in quel percorso; non riutilizzare i codici OAuth già esposti nella console, non copiarli nel repository o nelle issue.

**Fonte Kinde e rischio:** la documentazione ufficiale `https://docs.kinde.com/build/tokens/about-id-tokens/` e le schede SDK descrivono il claim `aud` con esempi differenti (dominio dell'ambiente e identificatore dell'applicazione). L'ID token va quindi verificato rispetto all'audience effettivamente autorizzata, non semplicemente dichiarato valido perché la firma lo è. Il Worker usa `KINDE_ID_TOKEN_AUDIENCE` indipendente dalla audience API. Non è stato letto alcun valore segreto né il token reale, quindi **mismatch audience resta ipotesi**, al pari delle altre cause.

**Estensione minima diagnostica senza bypass:** la `KindeLoginProofError` temporanea separa il risultato della verifica JOSE in un insieme chiuso di sole etichette `id-token-audience`, `id-token-issuer`, `id-token-expired`, `id-token-key`, `id-token-signature`, `id-token-algorithm`; un errore non riconosciuto resta `id-token`. La classificazione utilizza esclusivamente `error.code` e, per `ERR_JWT_CLAIM_VALIDATION_FAILED`, la **sola chiave statica del claim** (aud/iss), mai `message`, valori dei claim, header, JWK, firma, token, nonce, UID, email o URL. La risposta continua a essere 503, senza cookie e con `no-store`, solo dopo la verifica e il consumo monouso dello state browser-bound. Non viene accettato nessun ID token precedentemente respinto: stessi parametri `jwtVerify` (issuer, audience configurata, RS256, clockTolerance), stesso `azp`, nonce, emailVerified, PKCE, guard D1, rate limit e revoca.

**Rimozione obbligatoria:** al termine del collaudo, eliminare tutte le fasi temporanee prima del GO login/fitness. Dopo il merge e readback Cloudflare, eseguire **un solo nuovo login** con l'account Kinde esistente e comunicare **soltanto `phase`**. Se compare `id-token-audience` verificare, senza mostrare credenziali o token, quale destinatario garantisce Kinde per quella app e l'attuale parametro dedicato; correggere l'esatto valore autorizzato, non allargare indiscriminatamente il validatore.


## CF-03 · diagnostica temporanea callback OAuth Kinde (candidato v2.498.0, 17/11/2026)

Il collaudo reale sul nuovo `main` v2.497.0 conferma ancora `503 authentication-unavailable` al ritorno `GET /api/auth/kinde/callback`. La callback maschera correttamente tutte le eccezioni sotto lo stesso status, ma questo impedisce di distinguere exchange Kinde, firma/claim JWT, owner D1 e creazione sessione, favorendo correzioni ipotetiche. Il provider Kinde è ancora collegato al Worker privato della v2.489.0; gli incrementi v2.490–v2.497 non dimostrano un nuovo login riuscito.

**Readback D1 a soli aggregati, 17/11/2026:** `auth_oauth_attempts=0`, `auth_principals=0`, `auth_sessions=0` nel database CF-02 isolato realmente associato al Worker Kinde. Questo dimostra assenza di sessioni/owner applicativi nel database letto, non il motivo del 503 o i contenuti del token. Nessun UID/email/hash/token consultato; nessuna mutazione SQL.

**Diagnostica circoscritta e temporanea:** soltanto su `503` della callback che ha già **consumato lo stato OAuth e verificato il cookie browser**, il backend aggiunge al JSON il campo `phase` con uno dei codici statici `token-transport`, `token-response`, `identity-input`, `access-token`, `id-token`, `id-claims`, `token-binding`, `principal-storage`, `session`. Non trasmette status/body di Kinde, claims, ragioni dettagliate, indirizzi email, nomi, UID, cookie, auth code, state, nonce, segreti o JWT; nessun logging, tracking, stato diagnostico o terza parte sono introdotti. Lo scambio è monouso e non ritentato; callback senza stato valido e problemi D1 prima del consumo restano genericamente 400/503. Il normale JSON `error:authentication-unavailable` non cambia e il successo 303 continua ad avere esattamente due cookie di sessione. Si distinguono proof JWT e storage con fasi non identificanti anche internamente. Le risposte restano `no-store` e la diagnostica non può autorizzare dati fitness.

**Prossima prova reale:** dopo Canonical/CodeQL exact-SHA, merge, gate main e readback Worker Kinde privato, effettuare un solo nuovo login dal documento `https://thelogbook.me/verifica-accesso`; riportare **soltanto `phase`** (senza l'URL della callback). Un 503 senza `phase` indica un problema prima/durante il consumo dello stato o del confine HTTP. Se il risultato è `token-response`, verificare Kinde token endpoint e client app senza stampare segreti; se è `access-token`/`id-token`/`id-claims`, confrontare provider reale con contratti di firma e claim; se `principal-storage`/`session`, verificare schema e write D1 con dati sintetici. **Rimuovere il campo diagnostico al termine della campagna con una PR verificata**, prima del GO Auth completo. Mai riutilizzare o divulgare auth code da tentativi falliti. Non allentare le firme, issuer/audience, email_verified, stato, nonce, PKCE o revoca per far scomparire il 503.


## CF-03 — HTTP 503 dopo callback valida: durata access token del provider (candidato v2.489.0)

**Evidenza reale:** dopo la correzione `scope` v2.488.0, l'owner conferma che Kinde mostra un utente creato e che un nuovo login termina con `503 authentication-unavailable` da `GET /api/auth/kinde/callback`, anziché il precedente 400. La singola callback non è accompagnata da una traccia di diagnostica dei passi interni, perciò **non attribuire il 503 a un singolo punto senza ulteriore prova**. Il flusso backend può fallire per scambio del codice, JWKS/claim, D1 o emissione della sessione; un 503 non autorizza bypass.

**Incompatibilità verificata codice/documentazione Kinde:** `createKindeAccessTokenVerifier` rifiuta access token con durata `exp - iat` oltre 900 secondi; Kinde [documenta come durata predefinita dell'access token 86.400 secondi (24 ore)](https://docs.kinde.com/build/tokens/configure-tokens/), configurabile per applicazione. La configurazione attuale del tenant non è stata riletta, quindi **non è ancora dimostrato che il token emesso in questo caso duri effettivamente 24 ore**. I test precedenti usavano token sintetici da 5 minuti e non coprivano il valore di default reale.

**Correzione a perimetro minimo:** nel **solo percorso trusted di callback** dopo exchange di code+PKCE e state monouso, il verificatore JWT accetta la durata documentata fino a 24 ore, e soltanto per completare immediatamente la prova di identità con `iss`/`aud`/`azp`, firma RS256/JWKS, `sub`, ID token firmato con nonce originale, emailVerified, binding `at_hash` e scadenza ID token <= 3600 secondi. Non salva o restituisce access token Kinde, non autorizza direttamente alcuna API sanitaria e non modifica la sessione D1 o i suoi fence. **Il verificatore generale per access token API resta fissato a 15 minuti**, quindi non si allarga l'autorizzazione dei servizi. I test su D1 e JWT sintetici coprono il default 24h, replay, falsificazioni, durata >24h e l'isolamento della policy 15 minuti.

**Prossimo GO:** CI exact-SHA, CodeQL, Main Gate, deploy/readback Worker Kinde privato e smoke frontend; poi un **nuovo** tentativo di login dall'origin diagnostico con lo stesso account Kinde già creato. Se persiste il 503, occorre isolare lo stadio effettivo senza esporre authorization code, state, cookie, password o token nei log o negli output. Il tentativo precedente è già consumato e non è riutilizzabile.

**Preferenza UX confermata dall'owner:** l'opzione Kinde *Ask for user first name and last name* è stata disattivata. Il pannello Kinde mostra un utente corrente; questa è evidenza di identità nel provider, **non** di sessione D1 o completamento della PWA.


**Catena di rilascio verificabile:** in precedenza il workflow `.github/workflows/cloudflare-kinde-private.yml` aveva un trigger push limitato a modifiche del solo file del workflow e `workflow_dispatch`: una modifica al codice `kinde-oauth-flow.mjs` poteva quindi essere integrata su `main` senza aggiornare il Worker privato, lasciando invariato il 400 nonostante i gate frontend. Il candidato amplia in modo mirato il trigger main-only a `cloudflare/auth/**` e `cloudflare/api/logout-worker.mjs`, mantenendo il controllo dello SHA di `main`, l'attestazione `Milestone Verification` trusted completa, la compilazione/dry-run, la pubblicazione esclusivamente del Worker privato e il readback no-public-URLs. Include un test di contratto CI per evitare regressioni del trigger. Prima e dopo ogni deploy il workflow verifica in lettura i binding autorizzati e **tutti e cinque i Secret OAuth** come `secret_text` (`--require-configured-oauth`), senza leggerne i valori; un preflight incompleto blocca la scrittura e un readback incompleto fa fallire la pipeline. Nessun deploy viene eseguito da un branch o prima dei gate.


## CF-03 — errore callback 400 dopo prima registrazione: correzione candidata (16/11/2026)

**Prova runtime riportata dall'owner:** il form OAuth ora raggiunge Kinde; il provider ha inviato la verifica email, ha rifiutato una password troppo breve e accettato una password conforme di almeno 15 caratteri. Il ritorno browser `GET /api/auth/kinde/callback` ha restituito `400 {"error":"authentication-unavailable"}`. L'URL osservato conteneva `code`, `state` e `scope=openid%20email%20profile`. **Non copiare codici OAuth, state o URL completi in issue o log:** sono dati transitori sensibili.

**Root cause dimostrata nel codice:** `callbackParameters` in `cloudflare/auth/kinde-oauth-flow.mjs` rifiutava qualsiasi chiave diversa da `state`, `code`, `error`, `error_description`; Kinde può includere anche `scope` nel redirect (documentazione ufficiale: https://docs.kinde.com/authenticate/custom-configurations/redirect-users/). La risposta HTTP 400 avveniva prima di leggere la riga D1 di OAuth state, scambiare il code o verificare i token. **Non si è ancora verificato** se dopo questa correzione emergeranno altri blocchi, ad esempio cookie Lax non trasmesso, state oltre la scadenza 10 minuti o token reali non accettati.

**Correzione:** accettare `scope` come parametro opzionale **soltanto se contiene l'insieme esatto dei tre scope richiesti** (`openid`, `email`, `profile`), in qualsiasi ordine ma senza duplicati, scope mancanti, aggiunti o spaziature malformate. Mantenere il rifiuto di parametri sconosciuti/duplicati, cookie browser `__Host-`, legame stato/nonce/PKCE, consumo atomico e verifica firma/audience; le callback senza `scope` restano valide. Test real-shaped su schema D1 corrente per successo, replay e rifiuti prima del consumo, più attraversamento gateway HTTP pubblico e Worker privato.

**Stato dell'attivazione:** nuovo tentativo con avvio OAuth fresco **solo dopo CI exact-SHA, merge, deploy Cloudflare e smoke**. La callback precedente non va ripetuta/reincollata. Gli avvisi `background.js` / `runtime.lastError` sembrano di un'estensione Chrome, e il suggerimento DOM password compare sulla pagina ospitata Kinde: non costituiscono evidenza della causa del 400. Dopo la correzione testare sessione, verifica email, reset e Google separatamente senza usare dati salute.

**Preferenza UX del PO:** registrazione solo email, senza richiedere nome e cognome. Kinde documenta l'opzione `Authentication experience → Ask for user first name and last name` disattivabile per applicazione (https://docs.kinde.com/authenticate/custom-configurations/authentication-experience/). Non modifica il contratto OAuth; da verificare e configurare nel pannello provider, separatamente da questo fix.


## CF-03 — HTTP 403 sulla pagina diagnostica: correzione candidata (16/11/2026)

**Segnalazione browser reale:** dalla pagina `/verifica-accesso`, il form nativo `POST /api/auth/kinde/start` termina con HTTP 403 prima del redirect a Kinde. L'HTML della v2.486.0 impostava `<meta name="referrer" content="no-referrer">`; la specifica Fetch/MDN documenta che in una navigazione POST non-CORS tale policy può produrre `Origin: null`, correttamente respinta dai controlli CSRF first-party dei due Worker. È una causa coerente con il rifiuto osservato, **non una traccia Network della singola richiesta**: altri fattori (es. policy Cloudflare) restano da escludere col collaudo dopo la correzione.

**Soluzione minima:** impostare soltanto sul documento diagnostico `Referrer-Policy: same-origin` tramite meta, senza allentare il requisito `Origin=https://thelogbook.me` o i controlli `Sec-Fetch-Site` dei Worker. Nessuna referenza a URL di callback/credential/token cambia; la policy non trasmette referrer ai domini esterni, incluso Kinde. Regressioni: unit test del meta e Playwright Chromium/WebKit che sottomette il vero form nello stesso origin e osserva l'header `Origin` senza contattare l'API reale. La conferma in Production richiede CI exact-SHA, deployment/smoke e un nuovo tentativo browser dell'owner; non considerare la prova sintetica equivalente al login hosted riuscito.


## CF-03 — accesso diagnostico first-party per collaudo provider (candidato v2.486.0)

Il percorso temporaneo `/verifica-accesso` prepara un form HTML `POST /api/auth/kinde/start` **senza campi** e una lettura esplicita `POST /api/auth/session` nel browser: la prima richiesta ottiene dal Worker state, nonce, cookie e PKCE propri; la seconda verifica esclusivamente il contratto HTTP 401 oppure 200 con principal verificato, senza mostrare UID o token. Nessun login viene avviato automaticamente. Non sono presenti credenziali, tracking, storage di diagnostica, collegamenti alla UI ordinaria o API dei dati sanitari. Il servizio SW esclude il documento diagnostico dal fallback SPA, l'HTML e lo script hanno no-store e noindex. Questa pagina non è un secondo provider Auth e non concede accesso fitness, consenso o ADK.

**Percorso di collaudo manuale necessario:** aprire `https://thelogbook.me/verifica-accesso`, premere il pulsante per avviare il login ospitato Kinde, completare il flusso con un'identità dedicata di prova (registrazione e verifica email, Google e reset, con controllo delle password 8–14/15+), poi tornare allo stesso URL e selezionare **Verifica sessione Kinde**. La callback applicativa torna alla homepage: questo è previsto, non è prova di errore. Una risposta `verified` è una prova di sessione backend in questo browser, non di correttezza della procedura email/Google/reset in ogni scenario. Eseguire ogni caso separatamente e osservare gli esiti Kinde senza incollare password, codici, cookie o token nelle issue.

**Stato:** il codice candidato e i test sintetici non dimostrano il login reale nel tenant. Non creare account o inviare email automatizzate durante CI; l'interazione con Kinde richiede il browser dell'operatore. Rimuovere la diagnostica dalla pubblicazione una volta concluso il collaudo, tramite nuova PR verificata. Nessun cutover automatico della PWA.


## CF-03 — gateway OAuth-only distribuito sul dominio; collaudo Kinde necessario (16/11/2026)

**Stato pubblicazione verificato:** [PR #1175](https://github.com/gernotfound/logbook/pull/1175) integrata su `main` v2.484.0, SHA `dd93ad16fa47f795f1690a31cec4e20c146f29e6`; [CI candidata](https://github.com/gernotfound/logbook/actions/runs/43873755312) e [Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/43879661972) SUCCESS. [Deploy Cloudflare e smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/43880148635) SUCCESS exact-SHA. Su `thelogbook.me` sono esposte **solo** quattro route `/api/auth/kinde/start`, `/api/auth/kinde/callback`, `/api/auth/session`, `/api/auth/logout`, inoltrate tramite `KINDE_HTTP` al Worker Kinde privato. Il frontend non ha `D1_API`, non espone `/v1/*`, e `AuthContext` continua a usare Firebase. La CSP consente `form-action` soltanto per `https://thelogbook.kinde.com` oltre alla stessa origin.

**Readback provider Cloudflare:** sul Worker `thelogbook-cf03-kinde-http-isolated` sono presenti tutti e cinque i Secret richiesti `KINDE_ISSUER`, `KINDE_CLIENT_ID`, `KINDE_CLIENT_SECRET`, `KINDE_API_AUDIENCE`, `KINDE_ID_TOKEN_AUDIENCE`, ciascuno `secret_text`, con versione `c2eb32a4-cbc7-478c-9ba9-5f556a17621f` al 100%; `workers.dev`, preview e custom-domain privati assenti. Sul frontend sono presenti soltanto `ASSETS`, `APP_ORIGIN` e `KINDE_HTTP`; versione `2b19b304-f82f-44e4-b751-5edd1831b661` al 100%. Nessun valore delle credenziali letto, copiato in GitHub o diffuso in chat.

**Readback Kinde Details (browser collegato, sola lettura):** callback autorizzata `https://thelogbook.me/api/auth/kinde/callback` e homepage `https://thelogbook.me/` corrispondono al codice. Application login URI e Allowed logout redirect URLs restano vuoti: il logout corrente è revoca della sessione D1, non Kinde SSO. L'API Kinde `TheLogBook API` audience `https://thelogbook.me/api` è stata indicata come autorizzata nella schermata owner, e il workflow password 15 code point come `Live`; non sono state verificate credenziali/claim reali né il comportamento della password policy in iscrizione/reset.

**Prossime prove:** avviare `POST /api/auth/kinde/start` da una pagina first-party con cookie/state/PKCE originati dal Worker, mai costruendo callback manuali; collaudare con identità sintetiche (email/password e Google) token, verifica email, nonce, status e logout app; testare il workflow password 8–14 contro 15+ in iscrizione e reset, compresi i fail-closed. Non registrare dati salute reali nei test. La UI Kinde non è ancora montata, e consenso/ADK/replica/diritti/erasure richiedono implementazione e test separati prima del GO della PWA.

---

## Checkpoint storico — primo deploy Worker privato (16/11/2026, v2.479.0)

`thelogbook-cf03-kinde-http-isolated` è **distribuito privatamente** e verificato su Cloudflare dopo [PR #1173](https://github.com/gernotfound/logbook/pull/1173), `main` v2.479.0 SHA `44c294bf69261c31e37c2cdb3f78432941ae6aba`, [workflow #43830734570](https://github.com/gernotfound/logbook/actions/runs/43830734570). Alla prima pubblicazione privata (v2.479.0) erano presenti soltanto i binding DB D1 isolato, Auth Gate, limiter e origin, senza secret Kinde, route o domini pubblici. **Nota storica:** nella fase successiva sono stati inseriti tutti e cinque i Secret e pubblicato soltanto l'ingresso OAuth; lo stato effettivo è nel checkpoint corrente all'inizio del documento. Il riferimento storico sotto a 'non distribuito' risale a v2.474.0, prima di questa attivazione privata.

**Vincolo ancora valido:** l'integrazione completa di `AuthContext`, consenso, ADK e journal richiede verifiche indipendenti. La callback è stata riletta successivamente nella console Kinde (vedere il checkpoint corrente); la password policy in registrazione/reset non è ancora collaudata.

## CF-03 — ingresso account React candidato (16/11/2026, non attivato)

Il modulo `src/lib/auth/kindeCandidateIdentity.ts` legge due volte `POST /api/auth/session` con richiesta first-party no-store, valida rigidamente il principal e separa il caso **email non verificata** dal caso signed-out e dagli errori. Usa il cookie CSRF casuale per rilevare il cambio della sessione anche con UID, epoch e revisione invariati, senza diventare una prova di consenso salute. Il nuovo `src/components/UI/KindeAccountEntry.tsx` usa tale lettura e i boundary già esistenti per login Kinde hosted, primo consenso esplicito con tre scelte, stati di revoca e logout della sola sessione D1. Preserva i dati guest: quando viene segnalata la presenza dell'archivio ospite, non invia richieste account né propone un trasferimento non implementato. In caso di errore o consenso dubbio non concede l'accesso fitness. Anche un consenso verificato mostra il blocco dell'archivio finché non sia effettivo il passaggio del vault/replica/UX.

**La sola variante `identityOnly` è montata nell'ingresso account di `src/App.tsx`**: `src/main.tsx`, `AuthContext` e il login da ospite restano legati a Firebase. Il percorso candidato consenso/replica resta non montato. La sua sola presenza, con test Vitest di interazione e identity-only readback, non abilita Kinde, non promette email/reset/Google live né consente la pubblicazione delle route. Prima del GO occorre completare la vera adozione dell'identità Kinde e guest→account; verificare separatamente D1/KEK, tenant/15 caratteri, OAuth, consenso, dati, backup/erasure, recovery, multi-tab e Safari.


## Checkpoint storico — ricognizione precedente (v2.474.0, ancora NO-GO)

Su `main` v2.474.0 (`519f80c077b8ca40e8f3630ea4f110ffb342e012`) e nell'inventario live Cloudflare, il Worker HTTP `thelogbook-cf03-kinde-http-isolated` non risulta distribuito. Il frontend dispone del solo binding `ASSETS`; i due Worker API/Auth Gate restano privati. **Nessun readback Kinde è stato possibile in questa verifica**: stato di callback/logout, workflow di password ≥15 caratteri e recapitabilità delle email non sono attestati. La configurazione del workflow in repository non significa che il tenant la esegua. Non attivare route di login/Sync o interpretare il frontend pubblico come un GO applicativo.


## Candidato del workflow password Kinde (codice, non provider)

Il file [`kindeSrc/environment/workflows/thelogbookPassword/Workflow.js`](../../kindeSrc/environment/workflows/thelogbookPassword/Workflow.js) prepara il trigger ufficiale `user:new_password_provided` con `failurePolicy: stop` e lunghezza minima **15 code point Unicode** in registrazione e reset. La suite Node `tests/cloudflare/cf03-kinde-password-workflow.node.mjs` testa entrambi i motivi, Unicode e input non disponibile. Il codice usa soltanto il binding widget previsto da Kinde e non richiede dipendenze npm aggiuntive. Il manifest radice [`kinde.json`](../../kinde.json) fissa `rootDir=kindeSrc` e la versione runtime documentata `2024-12-09`, obbligatoria per la futura sincronizzazione; tale configurazione non attiva il workflow e la compatibilità effettiva va verificata nel tenant.

**Nota cronologica:** alla creazione del candidato il workflow non era attivo per effetto del solo commit GitHub. La schermata Kinde fornita successivamente dal proprietario mostra `Live`, ma non ne certifica ancora l'esecuzione in registrazione e reset. Prima di collegare il repository/sincronizzare su Production verificare il workflow già presente per lo stesso trigger, l'ambiente e le conseguenze: `Sync code` può attivare l'autenticazione reale e richiede specifica autorizzazione; non applicare alcuna configurazione provider tramite questa PR. La release finale richiede test reali 8–14 contro 15+ caratteri sia in registrazione sia in reset, incluso il fallimento dell'esecuzione del workflow. Nessun requisito di composizione aggiuntivo (simboli/maiuscole) è introdotto.

## Stato operativo corrente — 15/11/2026 (baseline verificata v2.464.0)

**Checkpoint storico del 15/11/2026 (v2.464.0):** baseline, CI e readback conservati nel [registro servizi esterni](external-services-register.md).





**Callback esatta implementata:** `https://thelogbook.me/api/auth/kinde/callback` nel file `cloudflare/auth/kinde-oauth-flow.mjs`; avvio `POST /api/auth/kinde/start`, status `POST /api/auth/session`, logout `POST /api/auth/logout`. Questi URL **non** sono ancora pubblicati. Il redirect Google→Kinde `https://thelogbook.kinde.com/login/callback` è distinto. L'osservazione storica in console non dimostra che Kinde abbia salvato la callback attesa; verificare il tenant prima del GO, senza assumere equivalente `/auth/callback`.

**Prossimi passaggi:** accertare la configurazione Kinde effettiva, registrare callback/logout e secret soltanto con autorizzazione specifica per OAuth Production, configurare KEK/binding server-side, completare l'AuthProvider e il percorso guest/account/consenso, poi prove su identità/dati sintetici con privacy e rate limiting. Non collegare il journal o riconoscere ACK prima delle prove di cifratura/owner/recovery. Nessuna credenziale sensibile è nel repository.

### Requisito password Kinde ≥15 — blocco provider (15/11/2026)

La [documentazione ufficiale Kinde](https://docs.kinde.com/authenticate/authentication-methods/password-authentication/) specifica una **lunghezza minima predefinita di 8 caratteri**, non i **15** approvati per TheLogBook. È quindi obbligatorio validare e rendere live un **workflow Kinde `user:new_password_provided`**, per registrazione iniziale **e reset**; il [trigger ufficiale](https://docs.kinde.com/workflows/example-workflows/new-password-provided-workflow/) espone `firstPassword` e `newPasswordReason = initial | reset`, e il [tutorial ufficiale](https://docs.kinde.com/workflows/workflow-tutorials/custom-password-validation-check/) descrive `invalidateFormField('p_first_password', ...)` e `failurePolicy.action='stop'`. Non imporre requisiti aggiuntivi arbitrari (maiuscole/simboli) e non considerare un controllo UI locale una protezione del provider. Verificare che non esista già un workflow per lo stesso trigger: Kinde ne ammette uno solo. Un'azione **Sync code** può rendere immediatamente live un workflow: non collegare il repository o sincronizzare Kinde Production senza autorizzazione specifica. Testare con password di 8–14 e 15+ caratteri in iscrizione e reset, e controllare errore del workflow/fail-closed senza divulgare password nei log. La configurazione effettiva del tenant non è stata osservata; fino ad allora questo requisito rimane **NO-GO**. [Issue CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057).

> **Google OAuth — Branding e proprietà verificati (14/11/2026, screenshot del proprietario).** La nuova proprietà **Dominio** `thelogbook.me` in Google Search Console ha restituito **«Proprietà verificata»** tramite integrazione Cloudflare che ha autorizzato l'aggiunta di un **TXT DNS di verifica** per il dominio. Il record non deve essere rimosso; il valore del token non è riportato qui. Il primo tentativo Google Branding era stato respinto perché la homepage `https://thelogbook.me/about` non risultava registrata al proprietario; dopo la verifica della proprietà, la schermata **Google Auth Platform → Branding** del progetto `thelogbook-oauth` mostra **«Il tuo branding è stato verificato e viene mostrato agli utenti»**. Nella stessa schermata sono visibili **nome TheLogBook**, **logo PWA esistente** (artwork da `assets/brand/thelogbook-icon-master.svg`), **homepage `https://thelogbook.me/about`** e **Privacy `https://thelogbook.me/privacy`**. Queste evidenze sono letture visuali delle console fornite dal proprietario, non read-back tramite API né misura della propagazione DNS. **Restano aperti:** Termini pubblici, adeguatezza e coerenza giuridica della Privacy, read-back di redirect/scope del client Google, conferma dei campi Kinde e login Google→Kinde→Workers reale; **nessun GO Auth/Sync** deriva dalla verifica del brand.

> **Checkpoint storico precedente alla verifica del Branding (14/11/2026):** nel progetto Google Cloud **`thelogbook-oauth`**, la scheda **Google Auth Platform → Pubblico** mostra **Stato di pubblicazione: `In produzione`**, **Tipo di utente: `Esterno`**, e pulsante **`Torna al test`** dopo conferma dell'utente su `Pubblica app`. È una prova visuale dell'avvenuta pubblicazione della **configurazione OAuth Google**; **NON** prova approvazione del brand/consent screen, effettiva autenticazione Google→Kinde, login TheLogBook o sicurezza del flusso OIDC/Workers/D1. Il proprietario ha inserito i propri Google Client ID/Secret nella connessione Google di Kinde secondo conferma precedente, senza diffondere valori. Le pagine pubbliche `https://thelogbook.me/about` e `https://thelogbook.me/privacy` sono state pubblicate e verificate dalla pipeline Cloudflare (PR #1104, SHA `23987f2dde6059e1d5357b79ba137f9effb1924a`, [run #43616173486](https://github.com/gernotfound/logbook/actions/runs/43616173486) SUCCESS). Le pagine Privacy sono preliminari: review e allineamento ai dati effettivi rimangono aperti nella [#1013](https://github.com/gernotfound/logbook/issues/1013). **Controllo Kinde Authentication — screenshot 14/11/2026:** nella pagina dell'applicazione `TheLogBook` risultano selezionati **Email connections → Password ON**, **Social connections → Google ON**; **Email Code OFF, Phone Code OFF, Username Code OFF e Username Password OFF**. Sono i valori visibili nella UI, coerenti con la configurazione desiderata, non una prova di login, di salvataggio indipendente né della validità delle credenziali Google. **Prossimo controllo:** aprire `TheLogBook → Details`, leggere Allowed callback URLs e Allowed logout redirect URLs, oscurando i Client Secret; confrontare con i percorsi effettivamente implementati e non inventare URL di Production né provare callback non operative. Documentazione ufficiale: [Kinde social Google](https://docs.kinde.com/authenticate/social-sign-in/google/), [Kinde app authentication](https://docs.kinde.com/get-started/guides/set-up-tasks/), [Google Audience](https://support.google.com/cloud/answer/15549945?hl=en).

**Kinde Details — screenshot e conferma del proprietario 14/11/2026:** lo screenshot iniziale dell'applicazione `TheLogBook` mostrava tutti e quattro i campi URI vuoti. **Successivamente il proprietario ha confermato di aver compilato `Application homepage URI` con `https://thelogbook.me/` e premuto `Save`.** Si tratta di una conferma dichiarativa: non è disponibile una rilettura del campo salvato tramite API o nuova schermata. `Application login URI`, `Allowed callback URLs` e `Allowed logout redirect URLs` risultavano vuoti nello screenshot precedente e **non è stata dichiarata alcuna modifica successiva** a quei tre campi. Un Client Secret appare mascherato nella UI e **non è stato letto né trascritto**. Il repository ora include il codice candidato start/callback OAuth, state e nonce monouso ed exchange code+PKCE, ma **nessun endpoint OAuth è stato pubblicato né collaudato con Kinde reale**; il Worker API Cloudflare non è pubblicato. `https://thelogbook.me/` è l'URI homepage **dell'app Kinde** per riportare l'utente alla schermata di accesso; **diverso dalla homepage informativa `https://thelogbook.me/about` pubblicata su Google OAuth**. Impostare l'URI di callback Kinde o login con URL inventati sarebbe scorretto. Lasciare login/callback/logout vuoti fino a implementazione, revisione e test dell'endpoint con lo schema HTTPS definitivo. La callback `https://thelogbook.kinde.com/login/callback` già autorizzata in Google Cloud è **Google→Kinde**, non **Kinde→TheLogBook**.

**Stato: provider configurato nell'interfaccia, CRITICAL, autenticazione applicativa NON OPERATIVA.** Questa è la fonte corrente per i passaggi di configurazione **Kinde** osservati o da verificare, distinta dal runtime Cloudflare. Evidenze dalle schermate del proprietario fornite nella chat del 14/11/2026 e dalla [documentazione ufficiale Kinde per SPA con API](https://docs.kinde.com/build/applications/authenticating-spa/); nessun accesso amministrativo diretto al tenant Kinde da parte dell'agente. La configurazione reale va riletta nel provider prima di procedere al GO.

**Preflight codice candidato:** `cloudflare/auth/wrangler.kinde.isolated.jsonc` aggiunge una configurazione non pubblica e senza credenziali; il gate CI ne verifica D1, service binding, limiter, assenza di routes e compilazione senza deploy. Le variabili provider necessarie rimangono NON configurate in questo candidato e non consentono una login reale.

## Checkpoint del codice — 15/11/2026

Su `main f10dd7089a4633096869faf88482250fe26b8edc` (v2.442.0) sono integrate A-06 #1133 (identity proof OIDC senza abilitare login ordinario non verificato), A-04 #1129 (stato `emailVerified` trusted), D-01 #1128 (UID consenso/diritti ADK) e A-01 #1125 (UID client verificato). CI JWT/SQLite e gate candidati verdi. **Non è un nuovo login rights-only:** una revoca effettiva della verifica email aumenta l'epoch e invalida la sessione precedente; un accesso rights-only futuro richiede nuova attestazione Kinde e scope persistente che non possa acquisire fitness automaticamente. Il modulo OAuth resta candidato non pubblicato e la configurazione tenant va riletta prima di modificarla.

## Stato verificato tramite schermate del proprietario

- Business: `thelogbook.kinde.com`; selezione iniziale regione dati **Europe – Ireland** (onboarding, non prova dell'intero percorso internazionale di dati, email o subprocessori).
- Metodi di accesso scelti nell'onboarding: **Email + Google**, con Facebook/X disattivati. Questo non prova che sia stata attivata la connessione **Email + password**: nei nuovi business Kinde il metodo email potrebbe essere basato su codice monouso.
- Dashboard aperta in ambiente **Production**, indicato **Not live**. Visualizzati **0 utenti totali** e **0 utenti attivi negli ultimi 30 giorni**. Questi conteggi sono un'istantanea della schermata, non una verifica API o conferma futura.
- L'onboarding ha creato automaticamente l'applicazione `My React App`, categoria **Front-end and mobile**. Non risultano dalle schermate URL di callback/logout, client ID, app server-side né una prova di token/sessione reali.
- **Nuova applicazione `TheLogBook` creata tramite `Add application`**, tipologia **Back-end web**: screenshot successivo mostra il wizard **Quick start** per i Back-end SDK. Questa è evidenza visiva di applicazione creata, **non** di configurazione callback, credenziali, login o Go live.

## Decisione tecnica per la configurazione da completare

La PWA rimane React/Vite, ma l'architettura target già selezionata centralizza OAuth code exchange, PKCE/state/nonce, sessione HTTP-only e controlli D1 sui **Cloudflare Workers API**, non in JavaScript eseguito nel browser. In [Kinde — Authenticating SPA](https://docs.kinde.com/build/applications/authenticating-spa/) l'opzione server-side con cookie condiviso sullo stesso dominio frontend/API richiede un'applicazione **Back-end web**; l'app Front-end and mobile attuale è invece un public client per token browser/PKCE.

**Quick start — stato mostrato:** nell'applicazione `TheLogBook` tipo `Back-end web`, **Other back end** è selezionato, con guida `Using Kinde without an SDK`. Il pannello presenta Authorization Code Flow (anche PKCE), OIDC discovery e JWKS pubblici. Gli esempi di `localhost`, `state` e `redirect_uri` sono illustrativi: **non sono callback o misure di sicurezza realmente configurate**. L'integrazione OAuth dovrà usare `state`/PKCE/nonce verificati e monouso sul Worker; non copiare snippet, token o segreti nei file di contesto. [Kinde senza SDK](https://docs.kinde.com/developer-tools/about/using-kinde-without-an-sdk/). **Aggiornamento successivo:** il progetto Google OAuth è ora pubblicato, come documentato in testa; questa circostanza non autorizza login reale nella PWA, billing, custom domain, cambi DNS o trattamenti di dati personali reali.

## Credenziale esposta durante l'onboarding

Uno screenshot della guida `Handling the callback` ha mostrato il **Client Secret** dell'applicazione. Per sicurezza il valore originario va considerato esposto e non deve essere trascritto in documentazione o issue. **Il proprietario ha confermato di aver eseguito la rotazione del segreto presso Kinde il 14/11/2026; conferma dichiarativa, senza read-back amministrativo.** La revoca effettiva del valore precedente resta da verificare, soprattutto se Kinde permette di mantenerlo valido durante la rotazione. Il nuovo secret non deve apparire in screenshot; dovrà essere registrato unicamente come secret del Cloudflare Worker server-side quando il backend autorizzato sarà pronto. Non usarlo in Vite/React né in GitHub.

**Authentication — configurazione salvata e mostrata il 14/11/2026:** nell'applicazione `TheLogBook`, **Email → Code OFF**, **Email → Password ON**, **Google ON**; connessioni telefono/username OFF. La UI ha mostrato `Connections updated. Go you good thing!`, quindi il salvataggio è confermato dalla schermata del proprietario. Questo **non** certifica che Google abbia OAuth Client ID/Secret propri, né che i flussi login/reset siano stati provati o che la password rispetti il minimo di **15 caratteri**. La successiva finestra `Add enterprise connection` deriva dal percorso **Enterprise connections** e non serve a Google social: Google Workspace/Cloudflare/SAML aziendale sono fuori dal perimetro richiesto. Annullare con `Cancel` e andare su **Settings → Authentication → Social connections → Google → Configure** per esaminare la connessione Google ordinaria (senza inserire ancora credenziali di Google Production). [Guida Kinde Google](https://docs.kinde.com/authenticate/social-sign-in/google/) · [Social vs Enterprise](https://docs.kinde.com/authenticate/authentication-methods/set-up-user-authentication/).

### Kinde Settings → Authentication — verifica in sola lettura

La pagina di amministrazione del tenant letta il 14/11/2026 mostra una **social connection Google già presente** con **2 applications enabled**, corredata da un collegamento **Configure**. Sono presenti anche **Email Code: 1 application enabled** e **Email Password: 1 application enabled**. Si tratta di conteggi per **l'intero business**, non di uno stato contraddittorio dell'applicazione `TheLogBook`: quest'ultima è stata confermata separatamente con Password ON, Google ON e Code OFF. L'app automatica `My React App` era ancora presente in questa osservazione storica, ma **il proprietario ne ha successivamente confermato l'eliminazione**; una rilettura API indipendente non è stata eseguita. Le connessioni **Enterprise** (Google Workspace, SAML, Cloudflare Access) sono un sistema distinto: per il login Google pubblico selezionare **Social connections → Google → Configure**, non **Add enterprise connection** e non **Add social connection**. Questa osservazione dell'interfaccia non certifica credenziali Google OAuth proprie, uso Production, callback o flussi completi. Non pubblicare Client Secret né screenshot che ne mostrino il valore.

### Connessione Google — configurazione dichiarata al 14/11/2026

- Nella connessione social Google, il proprietario **ha confermato di aver salvato `Email address trust: Verify, then trust`**. Conferma dichiarativa, senza una seconda lettura della schermata specifica dopo il salvataggio. Questa impostazione introduce una verifica aggiuntiva prima dell'associazione di un'email a un account esistente; non sostituisce le verifiche `email_verified` e owner/consent D1.
- La schermata del business dopo `Save` mostrava **`1 application enabled`** per Google, contro 2 prima dell'eliminazione dell'app iniziale `My React App` dichiarata dal proprietario. Rimane come applicazione target `TheLogBook` Back-end web.
- **Aggiornamento del proprietario (14/11/2026):** ha confermato di aver inserito nel pannello Kinde Google Social connection il **Client ID e il Client Secret dedicati Google Cloud** e di aver mantenuto `Verify, then trust`. La conferma non comprende un read-back amministrativo con i valori oscurati, né una prova di login reale; i valori non sono stati copiati in chat o nel repository. In precedenza i campi erano vuoti e si sarebbero usate le credenziali condivise Kinde, non idonee al login pubblico. La connessione è **dichiarata configurata, non collaudata**.
- Google OAuth dedicato: **progetto effettivamente creato `thelogbook-oauth`** con client OAuth Web `TheLogBook - Kinde`, redirect Google→Kinde indicata `https://thelogbook.kinde.com/login/callback` e audience Google **Esterno / In produzione** visibile nello screenshot. **Non è stata riletta indipendentemente la callback salvata nel client**, né è verificata la revisione del brand. Limitare gli scope a `openid`, `email`, `profile`; verificare i permessi effettivi. Guida: [Kinde Google social sign-in](https://docs.kinde.com/authenticate/social-sign-in/google/) e [Google OAuth Clients](https://support.google.com/cloud/answer/15549257?hl=en).
- Conservare il nuovo Google Client Secret **solo** nel pannello Kinde `Settings → Authentication → Google → Configure`, mai nel repo, nella PWA React o negli screenshot. Il client ID Google non è il client ID dell'app Kinde e la callback Google→Kinde non è la futura callback Kinde→Cloudflare Worker. Prima del GO testare Google con un utente sintetico, restrizioni, consenso OAuth, email verificata, Safari e recupero errori.
### App creata dall'onboarding — eliminazione confermata

Il proprietario **conferma di avere eliminato** l'applicazione automatica `My React App` (Front-end and mobile). La schermata successiva mostra **Google social connection: `1 application enabled`**, contro le 2 precedentemente osservate; questo è coerente con la conservazione della sola app `TheLogBook` (Back-end web), ma non dimostra autonomamente tutte le dipendenze e gli artefatti cancellati da Kinde. Non ricreare la SPA automatica o associare nuovamente Google a un secondo client per inerzia.

La precedente finestra Google era stata chiusa tramite **Save** secondo il proprietario. In seguito è stato creato il client OAuth dedicato e il proprietario ha confermato di averne configurato le credenziali nella stessa social connection mantenendo `Verify, then trust`. **La lettura diretta delle impostazioni salvate resta da effettuare** senza mostrare secret; controllare applicazione associata `TheLogBook` e corrispondenza della callback Google→Kinde `https://thelogbook.kinde.com/login/callback` nel client Google. Questa non è la callback Kinde→Workers.
### Google Cloud — progetto OAuth dedicato: verifica della selezione e sequenza di setup

**Cronologia delle schermate di configurazione iniziale (14/11/2026):** il proprietario ha mostrato `Google Auth Platform → Panoramica` con selettore **`TheLogBook - Google Login`** e URL con **`project=thelogbook-oauth`** nell'organizzazione `Nessuna organizzazione`. Dopo l'inizializzazione della Google Auth Platform, una nuova schermata sul medesimo progetto mostra il messaggio **`Configurazione OAuth creata`** e la nota **`Non hai ancora configurato nessun client OAuth per questo progetto`**, con pulsante **`Crea client OAuth`**. Sono quindi documentati **progetto selezionato e configurazione iniziale Google Auth Platform creata**. Una schermata successiva ha mostrato la creazione di un client **Applicazione web** con nome `TheLogBook - Kinde`; la scelta di lasciare vuote le origini JavaScript e di inserire la redirect `https://thelogbook.kinde.com/login/callback` è stata indicata al proprietario, ma **non verificata tramite read-back del client salvato**. Il proprietario ha successivamente **confermato di aver creato il client Google OAuth e di vedere il suo Client Secret**. Questa è una conferma dichiarativa della creazione, non una verifica indipendente della callback o dei campi salvati. Il Client ID/Secret non è stato comunicato in chat o inserito nel repository; **il proprietario conferma di averli inseriti e configurati nella social connection Kinde**. Salvataggio/read-back indipendente e login effettivo non sono stati verificati. Il proprietario ha indicato di usare temporaneamente la propria email personale per l'assistenza. **Screenshot precedente Google Auth Platform → Pubblico del 14/11/2026 (prima della successiva pubblicazione)** sul progetto `thelogbook-oauth`: tipo utente **Esterno**, stato di pubblicazione **Test**, **0/100** utenti conteggiati e nessuna voce nella lista utenti di prova. Il pulsante **`Pubblica app` risulta disabilitato**, con indicazione esplicita di completare la **pagina Branding**. **Nuova decisione esplicita del proprietario:** non vuole mantenere un periodo di Testing; vuole passare **direttamente allo stato Pubblicato**, dopo aver soddisfatto i prerequisiti Google. Il desiderio di pubblicazione non è la prova del suo completamento e **non è GO per l'accesso applicativo TheLogBook**, che rimane disabilitato fino ai collaudi Auth/Workers/D1. **Il proprietario ha successivamente confermato di aver salvato Branding**, ma non è disponibile un read-back dei singoli campi salvati; scope, link privacy/termini e logo effettivi restano da verificare. Sono richiesti dati del dominio e policy pubbliche reali, non URL inventati. Una precedente schermata era sul progetto Firebase `logbook-db-98cc4`: non modificarlo; controllare sempre l'ID progetto prima delle successive azioni.

**Branding — screenshot storico precedente all'approvazione e checkpoint repository (14/11/2026):** nel pannello `Google Auth Platform → Branding` del progetto `thelogbook-oauth` app name `TheLogBook`, email di assistenza e contatto sviluppatore risultano compilati; **logo vuoto, homepage vuota, privacy URL vuota, termini URL vuota, domini autorizzati senza entry**. Il pulsante `Salva` era disabilitato in assenza di nuove modifiche. Il controllo su `main 2077ece8fe9f1deacc3222958b98b3a26b30ac60` ha trovato `src/pages/PrivacyPolicy.tsx` e `src/pages/TermsAndConditions.tsx` come **dialog React** (`role=dialog`, `aria-modal=true`) e **nessuna risorsa/route autonoma legale nell'albero Git**: i testi interni non comprovano che URL pubblici HTTPS già esistano. La verifica HTTP live di `thelogbook.me` non è riuscita nell'ambiente dell'agente: **accessibilità pubblica non certificata**. Per procedere al Branding pubblico occorrono home page con descrizione e privacy accessibili senza login, termini pubblici (Google li indica nella propria policy per produzione), link coerenti nel consenso e dominio `thelogbook.me` verificabile in Search Console. Non inventare `/privacy` o `/terms`; per pagine nuove coordinarsi con la chat di migrazione frontend che governa il codice. **Rischio aggiuntivo da verificare, non un blocco già osservato:** il redirect Google→Kinde `thelogbook.kinde.com` appartiene al dominio condiviso del provider; la verifica del brand Google richiede autorizzazione/proprietà dei domini usati dal client OAuth. Non aggiungere `kinde.com` asserendo di esserne proprietari; in caso di blocco valutare la procedura supportata dal provider o il custom domain, senza costi/upgrade non autorizzati. Fonti ufficiali: [Google brand verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification), [Google OAuth policies](https://developers.google.com/identity/verification/authentication-policy-compliance), [Kinde social Google](https://docs.kinde.com/authenticate/social-sign-in/google/).

**Conferma storica precedente alla verifica amministrativa (14/11/2026):** ha verificato personalmente che `https://thelogbook.me` **si apre nel browser** e dichiara **Branding salvato** nella Google Auth Platform del progetto dedicato. Si tratta di attestazioni del proprietario, non di uno smoke live indipendente né della prova che siano stati compilati anche i campi mancanti nelle immagini precedenti. La verifica successiva del Branding Google e della proprietà Search Console è documentata nel checkpoint in testa; il read-back di callback/scope del client Google resta separatamente da completare. **Termini pubblici e revisione della Privacy** restano tracciati nella [issue #1013](https://github.com/gernotfound/logbook/issues/1013). Il logo mostrato da Google corrisponde al marchio PWA esistente in `assets/brand/thelogbook-icon-master.svg`; non introdurre una nuova identità grafica. La pubblicazione del login applicativo rimane NO-GO.

**Percorso ufficiale sul progetto nuovo, dopo verifica dell'ID:**

1. **Branding:** app name visibile **TheLogBook** (non il nome del progetto Cloud), email assistenza e contatto sviluppatore validi. Per la messa online controllare sito pubblico, informativa privacy, condizioni d'uso e dominio `thelogbook.me` realmente accessibili e verificabili, senza inventare URL; branding/verifica Google possono richiedere approvazione.
2. **Pubblico (Audience):** screenshot **successivo** al completamento Branding conferma **Esterno** e **In produzione**; Google OAuth è dunque pubblicato e accessibile come progetto OAuth agli account Google, soggetto alle verifiche di brand/scopes applicabili. Non confondere questa operazione con **GO Auth dell'applicazione**, credenziali Kinde funzionanti o login completato. Verificare gli scope richiesti e lo stato Centro di verifica in Google Cloud, senza aggiungere scope non necessari. [Google — Audience](https://support.google.com/cloud/answer/15549945?hl=en) · [Branding](https://support.google.com/cloud/answer/15549049?hl=en).
3. **Accesso ai dati:** utilizzare soltanto permessi minimi di identità (`openid`, `email`, `profile` o equivalenti `userinfo.email` / `userinfo.profile` indicati da Kinde). Non aggiungere Google Drive, Gmail, Calendar o scope sensibili se non necessari al login.
4. **Client → Crea client:** tipo **Applicazione web (Web application)** e nome riconoscibile, es. `TheLogBook - Kinde`; **URI di reindirizzamento autorizzati**: usare esattamente `https://thelogbook.kinde.com/login/callback`, riportato dal pannello Kinde. Non inserire `localhost`, il vecchio dominio Firebase o callback Kinde→Workers al posto di questo URI. L'URI deve essere HTTPS e corrispondere esattamente a quello inviato da Kinde. Non aggiungere origini JavaScript non richieste dal flusso Kinde-hosted.
5. **Credenziali Google → Kinde:** Client ID e Client Secret ottenuti dal client Web Google vanno inseriti **solo nella connessione Google di Kinde** (`Settings → Authentication → Social connections → Google → Configure`), senza mostrarli in chat o registrarli nel repository. Mantieni `Verify, then trust` e l'unica associazione con `TheLogBook`.
6. **Verifiche prima del GO applicativo:** anche se il proprietario sceglie la pubblicazione immediata di Google OAuth, provare con identità di prova login, email verificata, account linking, annullamento/errore, Safari/iOS e rinnovo/revoca della sessione **prima di abilitare il login nella PWA**. Gli scope di identità base non comportano automaticamente verifica degli scope sensibili, ma restano eventuali verifiche di brand/dominio e policy Google. Nessuna fatturazione o upgrade, nessun GO implicito per Auth/API Workers Production.

**Riferimenti primari:** [Google Auth Platform — setup](https://support.google.com/cloud/answer/15544987?hl=en), [Branding](https://support.google.com/cloud/answer/15549049?hl=en), [Audience](https://support.google.com/cloud/answer/15549945?hl=en), [Client OAuth](https://support.google.com/cloud/answer/15549257?hl=en), [Google OAuth Policy](https://developers.google.com/identity/verification/authentication-policy-compliance), [Kinde Google social sign-in](https://docs.kinde.com/authenticate/social-sign-in/google/).
## Controlli da completare, senza dedurre risultati

1. **Applicazione:** tipo Back-end web, ambiente scelto, client ID (public), autenticazione client confidenziale con secret custodito **solo** nel Worker server-side; nessun secret nel frontend, GitHub, issue o questa guida.
2. **Callback e logout:** origin e percorsi HTTPS esatti devono essere definiti dal codice candidato e allineati a Kinde; nessun URL di callback inventato o aggiunto a Production sulla sola base della documentazione. Cookie SameSite/Secure/HttpOnly, CSRF e stesso host per frontend/API verificati.
3. **Email/password:** attivare esplicitamente **Email + password** sull'app (non solo Email + code). Minimo **15 caratteri** anche per signup/reset: Kinde documenta il workflow `user:new_password_provided` per validazioni aggiuntive. Verificare errori, verifica email e reset reali. [Password authentication](https://docs.kinde.com/authenticate/authentication-methods/password-authentication/) · [Workflow](https://docs.kinde.com/workflows/example-workflows/new-password-provided-workflow/).
4. **Google:** verificare l'effettiva social connection, il trust della email, e l'uso di credenziali OAuth Google proprie prima del Go live; la sola visibilità del pulsante non certifica la configurazione. [Google social sign in](https://docs.kinde.com/authenticate/social-sign-in/google/).
5. **Sicurezza e privacy:** MFA per accesso amministrativo/utenti dove applicabile, bot/attack protection, enumerazione utenti, quote del piano Free, logout e revoca, gestione account eliminati, privacy EU/DPA, subprocessori e metadata email, test Safari/iOS. WAF Cloudflare sul sito non prova protezione degli endpoint Kinde-hosted.

## Confini con le altre chat

Questo branch documenta soltanto l'onboarding e la configurazione Kinde. Non modifica il codice/AuthGate su `main`, Cloudflare/DNS, database D1, OAuth Google Production, billing o infrastruttura in uso. Il codice e i gate correnti sono in [CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057), [runbook Cloudflare](cloudflare-workers-migration.md) e [registro fornitori](external-services-register.md). Il product owner ha successivamente **autorizzato l'integrazione della documentazione in `main`**; non ha autorizzato con ciò l'attivazione delle API Auth/Sync o altre configurazioni Production. La pubblicazione OAuth Google era stata eseguita dal proprietario e resta distinta dal rilascio dell'applicazione.


### CF-03 — candidato code+PKCE isolato (branch, 14/11/2026)

Il codice in `cloudflare/auth/kinde-oauth-flow.mjs` predispone le route
**non pubblicate** `POST /api/auth/kinde/start` e
`GET /api/auth/kinde/callback`. Il callback indicato è un
**percorso candidato**: la configurazione Kinde `Allowed callback URLs`
non deve ancora essere cambiata, perché nessun Worker lo espone sul
dominio. La callback Google→Kinde rimane distinta e invariata.

La nuova migration D1 `0008_kinde_oauth_attempts.sql` registra
state hash, binding del browser, verifier PKCE e nonce server-side con
scadenza massima di 10 minuti. Il claim via singola
`DELETE ... RETURNING` impedisce il replay tra Workers
concorrenti. L'exchange usa solo `client_secret` dal server
più il verifier S256: verificare sul tenant Kinde reale la combinazione
per **Back-end web** prima dell'attivazione. Token validi sono verificati dai
moduli già esistenti; sessioni D1 sono emesse soltanto dopo
`email_verified` e provisioning dell'owner. Non si è
testato né configurato il tenant Production da questa PR.

L'host finale, i parametri delle audience API, i valori credenziali,
il rate limiting di frontiera, la pulizia dei tentativi scaduti,
la protezione dei percorsi HTTP e la UX completa restano gate di
integrazione. I test Node/SQLite con JWT sintetici non certificano
l'accesso Google/email né la PWA su Safari.


### Preparazione HTTP candidate / API Audience (14/11/2026, NON attiva)

È presente il candidato **non collegato al frontend pubblico**
`cloudflare/auth/kinde-http-worker.mjs`, che compone i moduli
Kinde esistenti con un servizio AuthGate privato e quattro route sullo
stesso origin. Non è un GO e non implica autorizzazione a modificare
il tenant OAuth di Production.

La documentazione Kinde aggiornata richiede, per l'`aud` dell'access
token di una API proprietaria: **Settings > Environment > APIs > Add API**,
assegnare un Audience immutabile e autorizzare esplicitamente
l'applicazione `TheLogBook` a richiederlo. Il valore definitivo
deve corrispondere esattamente a `KINDE_API_AUDIENCE` (secret
config server-side) e alla validazione JWT; la mera presenza di
`Google ON` o del progetto Google OAuth pubblicato non prova
questa autorizzazione. Fonte: https://docs.kinde.com/developer-tools/your-apis/register-manage-apis/

Il percorso candidato di callback Kinde→TheLogBook è
`https://thelogbook.me/api/auth/kinde/callback`, **non**
`https://thelogbook.kinde.com/login/callback` (che è Google→Kinde).
Non inserirlo nelle Allowed callback URLs di Kinde prima di avere
un Worker pubblico che lo serva realmente e di autorizzare la modifica.
La route HTTP era ancora isolata **al checkpoint qui descritto**, precedente al montaggio Kinde identity-only. Per il routing attuale confrontare `cloudflare/auth-proxy.mjs`, `src/main.tsx` e [guida operativa](current-guide.md). Restano da verificare
l'accesso Kinde, la token Audience reale, sessioni, email/password
min 15, reset, logout SSO, integrazione UI e Safari. I secret non
devono essere trasferiti al browser né copiati nelle issue.

### CF-03 — integrazione sintetica degli endpoint (checkpoint storico precedente al montaggio)

**Ambito temporale:** questo incremento precede il routing Kinde identity-only. Ora `cloudflare/auth-proxy.mjs` inoltra le route OAuth/sessione/logout al Worker Kinde privato, ma continua a rispondere **404 alle route fitness**. Le asserzioni di non-collegamento e i limiti della suite qui sotto descrivono il checkpoint originale, non un test sul provider corrente.

Il candidato `cloudflare/auth/kinde-http-worker.mjs` non era collegato a un'origine pubblica **in quel checkpoint**. La suite `tests/cloudflare/cf03-kinde-http-worker.node.mjs` usa firme RS256 sintetiche per attraversare i boundary reali callback → sessione D1 → AuthGate → primo consenso → replica, incluse revoca, logout e isolamento owner. Non verifica le callback abilitate nel tenant Kinde, la policy password, invio email, login Google, browser Safari, cifratura cloud o ripristino. I valori reali del client secret restano esclusivamente nei secret server una volta autorizzati. Consultare [runbook Cloudflare](cloudflare-workers-migration.md) e [CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057).

### CF-03 — ingresso browser e sessione client (checkpoint storico precedente a Kinde identity-only)

**Nota:** lo stato del bootstrap pubblico è cambiato dal checkpoint originale: `src/main.tsx` monta `GuestOnlyAuthProvider` e `KindeAccountSessionProvider` in modalità identity-only. Le frasi sotto sulla mancata pubblicazione di route/UI sono storiche; non dimostrano né escludono l'operatività reale del tenant senza readback provider e collaudo browser.

Era predisposto `src/lib/auth/kindeCandidateClient.ts` per il successivo cambio di provider: navigazione nativa `POST /api/auth/kinde/start` senza password nel frontend, lettura read-only di cookie sessione D1 tramite `/api/auth/session` e di consenso tramite `/v1/consent/status`, con controllo di owner/epoch/revisione e divieto di trasformare il fallback in guest o in ACK cloud. `cloudflare/auth/kinde-http-worker.mjs` rifiuta form non vuoti ma gestisce anche empty POST con body stream del browser. Sono testate soltanto fixture sintetiche, non URL/callback reali del tenant. Al tempo di quel checkpoint nessuna route o UI Kinde era stata resa pubblica e il frontend usava ancora il vecchio provider Firebase. **Oggi questa frase è superata per il percorso identity-only**, ma la pubblicazione delle route fitness, la gestione dei dati sanitari e il GO rimangono separati.

### CF-03 — ripresa della PR integrata #1209 (18/11/2026)

La PR #1209 riprende il branch Kinde bloccato sul gate delle dipendenze
`picomatch@4.0.7`. Il backport della PR #1214 è stato consolidato nello
stesso candidato con il monitor ufficiale per la sua futura rimozione.
Non è un cambio di identità, provider o configurazione OAuth.

I controlli GitHub sullo SHA candidato (registrati nella PR e in #1057)
non equivalgono a prove di callback reali, Google, verifica/reset email,
consenso live, chiavi o replica. Nessun redirect/callback Kinde Production,
DNS, credenziale o binding Cloudflare viene cambiato da questa PR.
La rimozione completa degli SDK e dei percorsi Firebase rimane un lavoro
esplicito e separato, da completare quando il sostituto è verificato.
