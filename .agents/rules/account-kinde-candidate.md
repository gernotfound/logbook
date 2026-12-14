# Integrazioni Kinde nel client — candidati CF-03/04/05

**Ambito:** contratti dei flussi fitness Kinde/D1, denominati `candidate` nel codice per ragioni storiche. Dal cutover autorizzato del 12/12/2026 la baseline pubblica seleziona fitness; il solo contratto non è un'autorizzazione né una prova di collaudo. Le descrizioni di incrementi candidati, ingressi non montati, flag e blocchi identity-only antecedenti al cutover sono checkpoint storici o contratti della modalità `identity`, non lo stato corrente. Per il rilascio verificato e lo stato provider consultare [guida operativa](../../docs/operations/current-guide.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063).

**Mappa di lettura per responsabilità (evita ripetere i medesimi checkpoint):**

| Contratto da verificare | Sezioni pertinenti | Fonte complementare |
|---|---|---|
| Ingresso e autorizzazione | CF-07/C4 attestazione privata; Recovery identity guard; preflight OAuth | [Auth e sessioni private](../../cloudflare/api/auth-session-candidate.md) |
| Guest→account | Prova di import completato, prenotazione locale, escrow e readback, multi-batch e recovery | [Storage candidato](storage-cloudflare-candidate.md) |
| Mutazioni fitness | Navigazione, bozze, journal e ricevute dopo consenso | [Bozze device](device-drafts.md) e [Domain Operations](domain-operations.md) |
| Revoca, diritti e cancellazione | CF-05 e relativi boundary Kinde; nessun purge da un ACK solo | [Consenso e diritti](health-cloudflare-candidate.md) e [CF-06](account-cf06-erasure.md) |
| Evoluzione storica | Sezioni cronologiche 17/11–03/12; condizioni valide per quel singolo incremento | [Issue unica #1063](https://github.com/gernotfound/logbook/issues/1063) e relative PR |

**Regola di manutenzione:** non trasformare un checkpoint candidato in istruzione operativa. Aggiungere qui solo invarianti e failure path non già specificati negli specialisti; lasciare prove di singole PR nella relativa discussione GitHub. Non rimuovere contratto, test o fail-closed perché la prima implementazione è pre-lancio.

**Fitness pubblico — quote e verifica di un owner noto.** AuthGate usa la stessa soglia del binding per sessione e per finestra su quattro contatori del percorso pubblico. Lo stato di sessione e consenso, le letture di snapshot D1 e la lettura delle ricevute hanno ciascuno un contatore dedicato. Mutazioni, rilascio chiavi e lifecycle conservano il contatore originale. Ingresso, autorizzazione e ricontrolli della stessa route addebitano lo stesso contatore selezionato dal Worker. Restano obbligatori sessione, CSRF dove previsto, consenso, Recovery e prove prima del CAS e della risposta. Una negazione `429` anche dopo commit conserva intenti, journal ed escrow; niente ACK fittizio o secondo controllo soltanto per ricostruire lo stesso esito. Riprendere da ricevuta autentica con nuova prova; nessun aumento autonomo delle quote. I percorsi privati senza configurazione Fitness pubblica conservano il contatore originale.

Il bootstrap, la hydration e le normali mutazioni Fitness rivalidano l’owner già noto con `POST /v1/consent/status`. La prova richiede la scadenza verificata restituita dal Worker, UID, epoca, revisione del consenso e il cookie CSRF della stessa sessione. Le prove precedenti e successive a provisioning, scansione, claim e consegna restano distinte. Scoperta della sessione e flussi di lifecycle usano le loro verifiche dedicate.

**Ingresso ordinario nel diario pubblico (riallineamento UI).** `App` abilita `autoOpenDiary` solo nel ramo fitness. Dopo sessione e consenso verificati, gate della copia ospite completato o non necessario, e preparazione esplicita di una nuova generazione dove richiesta, il pannello richiede lo stesso `realm.open()` dell'azione manuale. Nessun plaintext prima di `ready`. L'avvio automatico è una sola richiesta per istanza verificata, solo online, in foreground e senza operazioni account in corso; una nuova osservazione trusted di sessione può riaprire il diario. Errori o chiusura volontaria sospendono l'avvio automatico per lo stesso UID/epoch/revisione, fino a scelta esplicita o nuovo accesso. Il recupero dopo ACK o errore usa readiness, non ripete l'intento; la verifica di una ricevuta ambigua resta esplicita. Il ritorno dalle impostazioni aperte dal diario può riaprire attraverso la stessa readiness se il realm era stato sospeso dall'operazione. Le fixture isolate e l'ingresso preparation conservano l'apertura esplicita. Nessun nuovo grant, bypass o writer; i fence e i limiti di quota restano invariati. Il rifiuto tipizzato `replica-capacity` apre direttamente il registro del solo account autenticato, in sola lettura fino a una scelta esplicita di ritiro. Il motivo di recupero sopravvive al rimontaggio del pannello durante le riverifiche della stessa identità/epoca/revisione, come solo hint di routing RAM: nessun grant, snapshot, testimone o conferma viene riutilizzato. Dopo una nuova verifica trusted e i gate guest, rileggere il registro senza ripetere il claim negato; un errore effettivo viene ricordato anche se lo stato realm viene chiuso prima del render, mentre una risposta tardiva di una readiness invalidata non sospende la prossima osservazione trusted. Due azioni di riapertura concorrenti non devono sospendere due volte il realm; rimuovere l'hint su uscita, cambio di ambito verificato o ripresa esplicita/ritiro verificato. Il recupero ordinario mostra registrazioni e ultimo aggiornamento noto, conferma con rischio offline e azioni essenziali; i controlli avanzati restano disponibili ma chiusi per default. Una richiesta di prima registrazione già sigillata può impedire il ritiro: la conferma informa anche del suo annullamento, che deve essere provato dalla primaria prima di ristabilire il testimone esatto del target e ritirarlo. Esito incerto o committed preserva la richiesta e non autorizza il ritiro. Dopo il ritiro verificato (o la supersessione verificata della stessa incarnazione), la schermata di recupero ripete automaticamente una sola readiness, quando il lock dell'azione account è rilasciato, la scheda è in foreground e la connessione disponibile; una nuova osservazione trusted può riprendere l'ingresso ordinario. La prova del ritiro non concede fitness né garantisce la capienza corrente: un nuovo rifiuto mantiene il registro, esito incerto non avvia il diario. Nessun archivio o journal viene cancellato automaticamente. Gli altri errori non sono etichettati come capienza, ma consentono l'accesso esplicito al registro. Le descrizioni storiche che richiedono un clic di apertura nel pubblico sono superate esclusivamente per questo ingresso ordinario.

## CF-07 / C4 — ammissione pubblica account (candidato v2)

Il confine pubblico è distinto dal precedente pilota owner-only. `routePublicFitnessFirstPartyApi` invia esclusivamente al binding privato `D1_API` la richiesta senza body sanitario su `/__internal/fitness-authorize`, che richiede `CF07_PUBLIC_FITNESS_ACCESS=enabled` su API e AuthGate, assenza della configurazione pilota, sessione Kinde valida, email verificata, policy CSRF/consenso della route, Recovery indipendente aperta alla generazione esterna (almeno 2), guard attivo e assenza di deny. Non usa digest dell'owner pilota. Il gateway scarta il marker del browser e imposta `x-logbook-private-pilot-recheck: v2` solo dopo il `204` esatto, vuoto e `no-store`; AuthGate distingue il path v2 e il marker interno iniziale v2. Il D1 ripete le prove prima degli effetti e delle risposte come nel contratto precedente. Nella risposta privata `200` AuthGate restituisce `x-logbook-private-recovery-generation` con la generazione già provata; API v2 e attività rifiutano una prova assente o non canonica e mantengono quella generazione nei successivi controlli, anche dopo sospensione e riapertura. Il valore non proviene dal browser e non viene esposto al browser. Configurazioni miste, prove v1, marker non canonici, quote o Recovery non valide non concedono accesso. I diritti e il lifecycle rimangono separati dall'ammissione fitness. Il frontend in modalità `identity` risponde 404 alle route fitness; il selettore del candidato `fitness` non è una prova di pubblicazione. Le flag di ammissione privata sono state configurate e rilette l'11/12/2026, insieme all'aspettativa GitHub; verificare il readback combinato e la modalità effettivamente distribuita secondo la [guida operativa](../../docs/operations/current-guide.md). Il guard identità è distinto e già armato. Il successivo cutover coordinato richiede configurazione/readback, gate essenziali, montaggio del fitness e collaudo funzionale. Non introdurre nuovi servizi o sottoscrizioni.

### Protocollo v1 — prove private owner-only, non ingresso pubblico

Il solo AuthGate privato espone `POST https://auth-gate.internal/__internal/pilot-authorize` per una **futura** autorizzazione di collaudo: non è una route browser. Riusando la verifica sessione primaria D1, richiede `x-original-route` di un endpoint fitness o `/v1/consent/initial`, policy email/consenso corrente, CSRF dove previsto e UID Kinde canonico derivato dalla sessione autenticata nel database (mai da header browser). La risposta positiva è soltanto `204` senza UID, token, cookie o redirect; non è un ACK, una concessione fitness duratura o un'apertura dell'ingresso pubblico.

La verifica `204` esige simultaneamente `CF07_PILOT_ACCESS=enabled`, `CF07_PILOT_OWNER_SHA256` valido sul digest SHA-256 di `thelogbook:pilot-owner:v1:` + UID Kinde server, `CF08_IDENTITY_RECOVERY_FENCE=enabled`, `CF06_RECOVERY_GENERATION` esterna e una D1 Recovery indipendente **open** senza denial, letta nuovamente prima della risposta. Tutti questi valori sono gestiti solo dal provider, mai nel repository o nel browser. Flag/pin assenti, non canonici, mismatched o Recovery indisponibile producono un rifiuto. Diritti, logout, revoca e cancellazione restano sul normale boundary AuthGate e non richiedono l'ammissione al collaudo.

**Collegamento v1 nelle sole fixture private:** `routePilotAdmittedFirstPartyApi` non è più montato dal gateway pubblico; nelle prove sintetiche per ogni route fitness o primo consenso richiede prima un `204` vuoto e `no-store` dal service binding privato `D1_API` su `/__internal/pilot-authorize`. Il Worker D1 inoltra soltanto cookie, CSRF, origin e route policy al suo `AUTH_GATE`; nessun body sanitario o header `x-original-*` del browser viene inoltrato come fidato. `200` ordinario, altri 2xx, `204` senza `no-store`, cookie, redirect, errori e timeout non sono prove; nessuna richiesta applicativa segue un rifiuto. Anche la disconnessione o l'annullamento del browser interrompe il preflight nel Worker D1: il suo `AbortSignal` raggiunge `fetchPrivateAuthGate`, che fallisce chiuso anche se il service binding ignora l'annullamento. Un `204` arrivato contemporaneamente all'abort non crea un grant; il percorso pubblicato rimane hard-404 per fitness. Diritti, revoca, stato consenso e attività restano separati. Il trasporto `routeCandidateFirstPartyApi` è limitato a fixture sintetiche/interni e non è il gateway della PWA distribuita.

**Boundary D1 candidato:** dopo un preflight `204` il gateway imposta `x-logbook-private-pilot-recheck: v1` SOLO sulla richiesta inoltrata al Worker D1; la versione del browser viene scartata. L'header non è una capability: obbliga il D1 a ottenere **nuove** prove pilota da AuthGate al suo boundary, dopo letture/attese asincrone e prima di restituire ogni risposta sanitaria. Per le route sync il primo controllo pilota è unito alla normale autorizzazione privata `/__internal/authorize`: il solo Worker D1 imposta `x-logbook-private-initial-pilot: v1` sul service binding, AuthGate verifica UID/CSRF/Recovery e restituisce `pilotAdmissionConfirmed: true` assieme ai claims ordinari. Una conferma assente, malformata o rifiutata non permette di proseguire; il normale controllo su `__internal/authorize` senza tale flag non è un'ammissione pilota. Le attestazioni successive pre-CAS e pre-risposta rimangono **204** indipendenti e consumano quota. Nessun header browser abilita o sostituisce questa prova. Lo stesso controllo scatta se il Worker privato riceve una configurazione CF07 esplicita, anche senza header; i soli chiamanti sintetici privati senza configurazione né header conservano il percorso precedente del candidato per il test e NON costituiscono un ingresso pubblicabile. I gate del commit cifrato, CAS replica/cancel, consenso iniziale e rilascio ADK interrogano nuovamente AuthGate immediatamente prima del mutamento o dell'uscita della chiave. Diritti, revoca, stato consenso e cancellazione non richiedono pilota.

**Revoca durante il commit:** se la prova pilota sparisce **prima** del CAS, non si scrivono documenti né ricevute; se sparisce **dopo** la transazione D1 già conclusa, la risposta non è un ACK e la ricevuta resta durevole, rileggibile solo dopo nuova ammissione valida. Non eliminare né ACKare il journal locale senza readback esatto. Non esiste transazione atomica fra D1 app e Recovery: rimane una finestra di revoca simultanea al CAS, contenuta da snapshot/epoch e ricontrolli post-commit, ma non eliminabile dal solo gateway. I test sintetici non provano il comportamento su cloud reale né il recupero del device.

**C4 — collaudo residuo:** il cutover v2 è stato autorizzato e distribuito il 12/12; non riattivare il pilota v1. Mantenere i fence pre/post-CAS e documentare il limite cross-D1. Restano continuità/recuperabilità essenziale, capacità, ingressi reali, dispositivi e piano di stop/riparazione in avanti; riusare SEC-1C già dichiarata dal custode senza ripeterla per routine. Il pin e il guard identità Production sono stati armati e le flag v2 configurate e rilette l'11/12. Per ciascun rilascio verificare modalità, gate strict e stato provider corrente; nessun PASS complessivo deriva dal provisioning o dalla sola integrazione.

## CF-03 — prova durevole di import guest completato (candidato, 04/12/2026)

Il solo `account-readback-confirmed-guest-intact` è una fotografia
temporanea e **non** apre automaticamente l'account. Il candidato
`finalizeKindeGuestImportCandidate` richiede un'ulteriore verifica trusted
Kinde e consenso account, un nuovo readback D1 completo (ADK, business e
metadati causali), identità dell'escrow account, digest ciphertext guest,
assenza di pending e journal non riconciliati. Sotto il Web Lock di lifecycle
guest registra atomicamente nell'envelope cifrato **account** il record
`guestKindeCompletion`, legato a UID, intento, sorgente e ultimo ACK D1.
Una modifica account concorrente fra readback e transazione invalida il
commit; la callback IndexedDB ricontrolla anche il consenso guest.
Una risposta perduta può essere ripresa rileggendo lo stesso marker
autenticato. Dopo la verifica asincrona del digest guest, anche la
riapertura storica e il risultato di finalizzazione ricontrollano escrow,
marker, consenso guest e fence di integrità account; non richiedono che
l'intero business account sia ancora immutato dopo l'import. Nessun campo business, generazione, consenso, ciphertext guest,
escrow, journal o D1 viene cancellato/riscritto dalla finalizzazione.

Il gate UI del fitness account concede l'apertura degli editor
soltanto dopo il commit confermato oppure al reload dopo verifica del marker
cifrato, dell'owner Kinde corrente, dell'escrow e del digest guest. Prima
del commit ogni errore, consenso cambiato, guest divergente o D1 parziale
preserva i due archivi e blocca gli editor. Il marker conserva la prova
storica del readback, **non** è un'autorizzazione online perpetua, un ACK
nuovo o un titolo di purge. La copia guest e l'escrow restano conservati
e il vecchio guest rimane congelato; la pulizia è un flusso separato, con
prove e consenso esplicito, non un effetto collaterale del readback.
Queste funzioni sono montate in modalità `fitness` dopo il cutover; in `identity` non sono accessibili. L'accettazione finale richiede ancora prove indipendenti di lifecycle, recovery, PWA e dispositivi reali.


## T1 — Recovery identity guard: contratto di lettura e rollout

Il controllo identity-only opzionale legge due volte la D1 Recovery
`first-primary`: **ogni lettura SQL congiunta** verifica `mode=open`,
`generation` esterna pinnata e assenza di
`recovery_account_erasure_denials` per l'UID OIDC firmato. In precedenza
l'ultima prova controllava soltanto la generazione; un deny scritto
fra le letture poteva lasciar passare una richiesta con identità o cookie
già emesso. La seconda prova account+generazione rifiuta quel race.
Questo controllo riduce la finestra, ma **non** costituisce una
transazione atomica fra D1 né una garanzia contro scritture successive
alla risposta. I check di conservazione della sessione e dei dati
rimangono indipendenti.

La sequenza consentita per il rollout è documentata in
[CF-03 Recovery identity rollout](../../docs/operations/cf03-recovery-identity-rollout.md).
La PR #1605 ha introdotto il binding Recovery inerte nei due Worker.
I manifest dichiarano `RECOVERY_DB` e preservano le variabili esterne con
`keep_vars`. Il rollout identità è armato (vedere il runbook), con pin esterno e readback delle versioni attive; non ripetere l'attivazione. Continuità delle future decisioni e lifecycle restano gate separati. Una decisione
terminale già registrata richiede continuità del controllo anche durante
una sospensione o un ripristino.

## CF-03 — ripresa del cookie guest dopo callback (candidato, 04/12/2026)

Nel callback guest nuova registrazione, il solo UID derivato dalla nuova verifica OIDC non è una prova sufficiente: la D1 deve contenere il binding immutabile UID+digest dell'intento guest (0023). Se il cookie di una sessione guest emessa non è mai stato ricevuto, un nuovo callback OIDC/PKCE con lo stesso intento può ruotare **la sola** sessione legata allo stesso UID, epoch e hash ancora attiva. L'UPDATE atomico invalida il precedente token e CSRF; una sessione revocata esplicitamente, scaduta, di altro owner o di altro epoch non è riattivabile. Con il candidato 0027, un login normale sostituisce ogni sessione precedente; soltanto una nuova prova OIDC dello stesso intento guest può ruotare credenziali ancora non scadute e sostituite da un login (non riusare i vecchi token). 0023 è già applicata; l'estensione 0027 richiede la relativa migration e il collaudo live. Il recupero non concede fitness né consenso.

## CF-03/08 — Preflight OAuth sul registro Recovery (T1, candidato 01/12/2026)

Nel candidato CF-08 successivo, lo stesso pin verificato entra nel digest dello state OAuth (dominio versionato), senza nuove colonne. Il callback ricontrolla Recovery prima del consumo dello state e prima dello scambio del code: un tentativo inert o di una generazione precedente non è utilizzabile con il pin attuale. Se il registro è sigillato, il callback si ferma prima della mutazione e della rete; una transizione durante il consumo non restituisce credenziali. Il percorso identity-only senza opt-in conserva il digest originale. Il deny dell'owner OIDC e le prove prima/dopo emissione della sessione restano obbligatori; non è una barriera cross-D1.

La guardia identity-only resta **opt-in**, non abilitata nei manifest
Production: `CF08_IDENTITY_RECOVERY_FENCE=enabled` richiede in entrambi i
Worker privati Kinde/AuthGate `DB`, `RECOVERY_DB` indipendente e
`CF06_RECOVERY_GENERATION` esterno canonico. Il callback e l'AuthGate
continuano a verificare il deny account per UID, prima e dopo l'emissione
di sessioni e claim.

Con l'opt-in attivo, `/api/auth/kinde/start` e
`/api/auth/kinde/register` verificano **prima di scrivere lo state PKCE**
che Recovery sia `open` alla generazione esterna pinnata. La verifica
segue il rate limit OAuth e viene ripetuta **dopo l'INSERT**, prima del
redirect. Se il registro è sigillato, manca o cambia generazione, il Worker
risponde 503 senza cookie e senza redirect Kinde; una PKCE scritta durante
il cambio di stato resta inutilizzabile senza il cookie non emesso e viene
smaltita dalla normale scadenza. La verificabilità dell'UID richiede
invece il callback OIDC firmato e resta distinta dal preflight anonimo.

Il guard identità è armato su entrambi i Worker; la modalità fitness corrente richiede anche il confine v2. Non dedurre continuità delle future decisioni o autorizzazione fitness dalla prova di accesso.

## CF-03 / CF-08 — Accesso account Kinde protetto da Recovery (T1 candidato 01/12/2026)

Il codice candidato aggiunge lo stesso controllo `requirePinnedIdentityRecoveryAccess`
al provisioner Kinde **prima di scrivere il principal**, al callback
OAuth (prima e dopo l'emissione della sessione), al
readback `/api/auth/session` e all'AuthGate privato per tutte le route
autenticate. Con `CF08_IDENTITY_RECOVERY_FENCE=enabled` il Worker richiede
`RECOVERY_DB` distinto dal binding applicativo e il pin esterno
`CF06_RECOVERY_GENERATION` esatto: verifica generazione aperta, assenza
di deny account, poi la stessa generazione aperta. Inconsistenze, quota,
timeout o registro sigillato negano accesso, senza UID o successo presunto.
Il logout non deve dipendere dal consenso salute.

Il binding `RECOVERY_DB` consente di raggiungere il registro. Per attestare
la protezione in Production verificare IAM, binding e fase sulle versioni
che servono traffico su **entrambi** i Worker, poi confrontare il pin esterno
con la generazione aperta della D1 indipendente. Il [runbook Recovery](../../docs/operations/cf03-recovery-identity-rollout.md)
distingue binding inerte, pin presente e attivazione coordinata. Senza opt-in
il controllo addizionale resta spento. Una D1 aperta
con due letture non fornisce transazione atomica cross-D1: replay,
seal/reopen, sessioni correnti e prove obsolete restano controlli obbligatori. Il rollback storico D1 non è più supportato (PO 06/12/2026); non progettare replay post-bookmark. Conservare deny/floor, pin e fail-closed.


**Quando leggere:** accesso e composizione React Kinde, editor fitness candidato, journal cloud, guest boundary, UI diritti e backup.

**Non inferire:** una feature implementata in codice candidato non equivale a montaggio nel frontend pubblico o autorizzazione fitness.

**Autorità:** [Ciclo account](account-lifecycle.md) e [`AGENTS.md`](../../AGENTS.md); i gate di migrazione sono nella [#1063](https://github.com/gernotfound/logbook/issues/1063).

**Composizione React corrente:** `App` monta l’ingresso Kinde e il suo
lifecycle fitness in base alla modalità dell’unico osservatore condiviso
`KindeAccountSessionProvider`. Il bootstrap pubblico in `src/main.tsx` usa il
modo versionato in `config/public-fitness-cutover.json` (identity nella fase di provisioning dei prerequisiti CF-06),
condiviso con gateway, attestazione di rilascio e smoke. In `identity` resta
`KindeAccountEntry identityOnly`; in `fitness` seleziona il provider fitness
e l'issuer Kinde pubblico fissato. Né URL, storage browser o impostazioni
Cloudflare selezionano la modalità React. I test hosted sintetici montano lo
stesso `App` con provider esplicito `mode="fitness"` e attraversano il gateway
v2, OAuth firmato, AuthGate con pin sintetico e D1 separate. Il frontend fitness
richiede la verifica live dell'ammissione v2 prima del deploy.
Il mount candidato non è autorizzazione: il realm si apre soltanto dopo consenso
trusted, sessione/epoch e readiness cifrata; Kinde richiede una capability account propria;
nessun writer guest può essere riusato.
Preparare e provare ogni incremento in locale/CI. Il cutover del 12/12
è pubblico, non ristretto a un owner. Il collaudo autorizzato su provider
e dispositivi reali completa le prove residue della #1063.
Preservare i test negativi del percorso identity-only e quelli del fitness v2.

**Contratto Production dopo il ritiro del collaudo (candidato 29/11/2026):**
`/` monta un solo ingresso Kinde `identityOnly`. L'utente sceglie
«Accedi» o «Registrati», che inviano un POST vuoto ai percorsi first-party
distinti `/api/auth/kinde/start` e `/api/auth/kinde/register`:
solo il Worker Kinde compone rispettivamente il login hosted o
`prompt=create`, con state, nonce, PKCE, binding browser e rate limit.
Le credenziali non passano dalla PWA. Il vecchio `/?collaudo-kinde=1`
non monta più fitness/consenso; ogni `/v1/*` candidato resta 404
nel Worker pubblico anche se flag di test obsoleti sono presenti.
Kinde identity-only **non concede accesso salute**. Verificare modalità e
generazione correnti della D1 nel preflight Recovery. I checkpoint sottostanti sono storici e non autorizzano
la riapertura dell'ambiente di prova.

### CF-03 — Prenotazione locale guest→Kinde (candidato, 02/12/2026)

Il controllo `inspectKindeGuestTransferSource()` verifica con la barriera PWA
le bozze e il journal locale prima di osservare un archivio guest AEAD.
`assertKindeGuestTransferEnvelopeReady()` impedisce anche l'adozione
silenziosa di journal storici di consenso, capsule e bozze di conflitto,
intent di replica e altri materiali di recupero esterni a `UserData`.
Rifiuta inoltre `pendingConflicts.nutritionPlanning`, ledger di
allenamenti chiusi, intento workout device e metadati causali già
registrati, perché il solo snapshot business non ne conserverebbe
la semantica. Il blocco è conservativo, non equivale a perdita dati.
Questa verifica è ripetuta nel Web Lock della prenotazione e nel
preflight post-OAuth: una revisione invariata da sola non può rendere
trasferibile un archivio con stato di recupero ancora presente.
`reserveKindeGuestTransferIntent()` registra, solo dopo una **scelta esplicita**
del chiamante, un intento owner-scoped in `localStorage` e una ricevuta
della scheda in `sessionStorage`, sotto Web Lock guest. Il record non contiene
dati fitness, UID Kinde, token, consenso account o ciphertext. Comprende
generazione guest, revisione, epoca del vault, marker di consenso e modalità
login/registrazione. Una scheda **priva** della ricevuta non può
riprendere il tentativo; tuttavia `sessionStorage` può essere **copiato**
da un'altra finestra con `opener` o in alcune duplicazioni scheda.
Questa ricevuta è un vincolo locale di continuità, **non** una prova
crittografica di scheda unica: OAuth e sessione devono essere attestati
dal Worker, e nemmeno tale attestazione autorizza trasferimento, consenso
o purge. Un record malformato, sconosciuto o scaduto non è uno slot libero.

Un reload ordinario che preserva `sessionStorage` consente la lettura
dell'intento; la perdita della ricevuta impone una **nuova scelta esplicita**:
`abandonKindeGuestTransferIntentExplicitly()` elimina soltanto il record
non segreto dopo aver verificato la generazione guest e la leggibilità del
vault, mai i business data. `revalidateKindeGuestTransferIntent()` richiede
anche che l'archivio sorgente cifrato coincida ancora con quanto osservato.
Una copia autentica non autorizza comunque l'importazione in Kinde.

**Preflight post-accesso dopo consenso account solo candidato:** `inspectKindeGuestTransferAccountPreflight()`
controlla la prenotazione esplicita della scheda originaria e il vault
guest prima e dopo le letture trusted di sessione e consenso Kinde.
Richiede anche `POST /api/auth/kinde/transfer/status` con CSRF di
sessione immutato e lo stesso ID casuale: il Worker privato prova che
l'hash della prenotazione era stato salvato nel tentativo OAuth consumato
una sola volta e poi nella **sessione attuale**, con UID/epoch verificati.
Un OAuth ordinario o una nuova sessione dello stesso UID non bastano.
Il risultato attesta solo il callback osservato: nessun grant, import,
commit, ricevuta D1, purge o scrittura sanitaria. Cambio guest, scheda,
consenso, UID, epoch o sessione fallisce chiuso. Anche il futuro writer
dovrà ripetere i controlli owner/guest dentro la transazione durevole.

**Prerequisito storico del rollout #1655 (già soddisfatto):** la migration applicativa
`0022_guest_oauth_session_witness.sql` aggiunge due colonne e un indice
di unicità. I nuovi Worker usano le colonne anche nel normale login:
**non integrare o distribuire quel codice sulla D1 ancora a 0021**.
Il verificatore read-only `scripts/verify-cf03-0022-d1-migration.mjs`
attesta la sequenza 21→22 e Recovery invariata ma non applica SQL.
Il **verificatore storico della 0021** deve continuare a rifiutare
manifesti successivi, mentre il workflow di manutenzione Production
`.github/workflows/cloudflare-d1-production-migrations.yml`, integrato
nella PR #1656, era **a quel checkpoint** pin-nato alla sola 0022: manuale su `main`,
con verifica exact-SHA, preflight e postflight 21→22. Il merge dello
schema nel repository **non** lo applica sul provider: l'esecuzione
di Wrangler sulla D1 applicativa Production richiede un GO separato,
readback e conferma della compatibilità prima del deploy OAuth #1655.

**Checkpoint Production (02/12/2026):** [workflow main-only #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724)
`completed/success` su `main 6ea022c4` dopo GO separato: SQL `0022`
applicato soltanto alla D1 applicativa. Readback Cloudflare indipendente:
ledger **22**, entrambe le colonne `guest_transfer_hash` e indice parziale
unico presenti; **Recovery 5/sealed/generation 1**. La sessione già
presente è rimasta nel database. **Verifica successiva (03/12/2026):**
il product owner ha mostrato una finestra privata con sessione Kinde
riconosciuta e nessun errore console riferito; readback D1 in sola lettura
conferma una nuova sessione non revocata/non scaduta, emessa dopo `0022`.
Quella prova riguarda l'accesso Kinde ordinario, non il callback witness.
**Rollout successivo (03/12/2026):** #1655 è stata integrata in
`main 1e59bbfb` (v2.897.0); CI [#47072131341](https://github.com/gernotfound/logbook/actions/runs/47072131341),
API/AuthGate [#47072600979](https://github.com/gernotfound/logbook/actions/runs/47072600979),
Kinde [#47072795577](https://github.com/gernotfound/logbook/actions/runs/47072795577)
e Static Assets/smoke [#47072960003](https://github.com/gernotfound/logbook/actions/runs/47072960003)
sono riusciti; il provider ha confermato i quattro Worker attivi. Rimane
assente una prova reale end-to-end del witness guest. Questi esiti non
conferiscono consenso, proprietà dell'archivio, ACK né GO fitness.

**Codice v2.899.0 integrato dalla PR #1660 in `main 3bbd9ad0` (UI non montata):**
`beginKindeGuestTransferOAuth()` ottiene il redirect HTTPS da un avvio
same-origin con header di prenotazione, senza navigazione automatica su
risposta non attendibile. `inspectKindeGuestTransferOAuthReturn()`
ricostruisce l'archivio guest cifrato dopo sblocco del vault sulla stessa
scheda, controlla il suo witness e legge l'identità Kinde due volte
attorno a `/api/auth/kinde/transfer/status`. Funziona anche se il primo
consenso account **non è ancora stato espresso**, ma non lo concede:
la preflight di trasferimento mantiene il consenso trusted obbligatorio.
Sessioni cambiate, cookie CSRF, sorgente obsoleta, prenotazioni scadute e
risposte anomale falliscono senza adottare né eliminare il guest.

**Gate guest→account montato in modalità fitness:**
`GuestKindeTransitionGate` conserva la schermata di blocco se non
riceve una configurazione esplicita `candidateIssuerOrigin` fidata.
Il chiamante autorizzato monta via import lazy `KindeCandidateGuestTransitionGate`. La UI del trasferimento espone solo la nuova registrazione e avvia `register` con controllo del vault
e della prenotazione; non consente login/import verso account già presenti.
Il callback è verificato nella scheda originaria senza adottare dati,
e il Worker richiede ammissione iniziale di un nuovo principal
TheLogBook in D1 **oppure** ripresa verificata con nuovo callback OIDC
dello stesso intento guest/UID/digest/epoch originale dopo un guasto di
sessione, non semplicemente `prompt=create`. Il retry non apre account
preesistenti estranei né riattiva sessioni revocate/scadute.
La UI distingue tentativo scaduto, altra scheda e record
illeggibile; annulla soltanto il marker con le API guest protette e
su richiesta dell'utente. Chiudere il dialogo invalida l'azione
asincrona in corso. Nessun parametro URL abilita il pannello.

**Candidato v2.900.0 — controllo negativo dei conflitti:**
`inspectKindeGuestTransferCollision()` valuta soltanto un archivio
account che il chiamante ha già ottenuto da vault e sessione Kinde
verificati. Se dati business dell'account sono presenti, non tenta il
merge automatico con precedenza guest: richiede una scelta esplicita e
una conservazione verificabile delle due alternative. Journal, intenti
D1, Recovery e consenso non coerente bloccano invece l'ammissione.
Se l'account appare vuoto restituisce una sola *osservazione locale*,
non un'operazione autorizzata o una prova di ACK. Il chiamante futuro
dovrà ripetere tutte le verifiche di guest, sessione e consenso
dentro il commit; questa funzione non cambia il flag guest, il vault,
IndexedDB, il server o i dati.

**Candidato v2.902.0 — prima fase di handoff durevole, guest ancora attivo:**
`stageKindeGuestTransferHandoff()` ripete il preflight HTTP completo
(prenotazione OAuth verificata dal Worker, sessione UID/epoch/CSRF e
consenso salute **account** autonomo). Prima del commit raccoglie
un digest SHA-256 dell'intero envelope guest osservato, inclusi
metadati di recupero e consenso (non solo UserData); nel Web Lock guest
e nella callback **sincrona** di `updateArchiveRecord('guest')`
ricontrolla generazione, vault, intento locale, cookie, revisione e dati.
La revoca del consenso sanitario guest blocca sempre questo percorso, preservando il ciphertext.
Scrive un solo marker `guestKindeHandoff` nel medesimo envelope AEAD
IndexedDB, avanzando la revisione di una unità, senza copiare i dati,
cambiare owner, inviare dati salute o simulare un ACK D1.
`validateLocalEnvelope()` rifiuta marker malformati/versioni estranee
e impedisce il campo sull'archivio account. `inspectStagedKindeGuestHandoff()`
recupera l'osservazione dopo crash/riapertura della **stessa generazione
guest** e distingue il digest/revisione obsoleti da una sorgente intatta;
non rilegge l'Auth remoto e **non concede alcun permesso**.
`retireStagedKindeGuestHandoffExplicitly()` elimina solo il marker
su scelta esplicita, in una transazione cifrata e con fence guest;
non annulla OAuth, journal o dati.

**Candidato v2.902.0 — escrow distinto sotto la DEK account:**
`stageKindeGuestAccountEscrow()` richiede un testimone guest
`intact`, la ricevuta OAuth Kinde del Worker, due letture di consenso
trusted sullo stesso UID/epoch/CSRF e un owner account privo di revoca
o cancellazione locale. Provvede al **solo vault del dispositivo
dell'account**, senza creare dati fitness account o fare claim D1;
con la sua DEK indipendente salva via IndexedDB un record
`guest-kinde-account-escrow` AES/XChaCha20-Poly1305 autenticato
dall'owner e dalla chiave di storage. La transazione è **create-only**:
un retry identico rilegge l'originale, un altro tentativo o un byte
corrotto bloccano senza sostituzione. Rilegge il testimone guest dopo
l'operazione; in caso di modifica lascia la copia cifrata per
recupero esplicito, non promuove i dati.
`inspectKindeGuestAccountEscrow()` recupera tale copia **solo**
dopo aver attestato sessione, consenso, owner e vault account con
`isKindeAccountLocalFitnessClear`, anche dopo reload/cambio flag;
non attribuisce alla copia consenso o grant di importazione.
**Ritiro esplicito senza escrow orfano:** se la copia account
esiste, `retireStagedKindeGuestHandoffExplicitly()` rifiuta di
eliminare prima il marker guest. `retireKindeGuestAccountEscrowExplicitly()`
può cancellare la copia account solo con lo stesso owner
Kinde e consenso verificato, sotto lo stesso Web Lock guest
usato dalla creazione; verifica l'assenza del record IndexedDB
prima di dichiarare il ritiro. Il guest resta intatto e il
marker guest può essere ritirato separatamente. L'account
revocato o in erasure usa i percorsi diritti, non aggira
il gate sanitario per riaprire un escrow.

`ownerLocalPurge` elimina e verifica anche la chiave IDB aggiuntiva
**prima** di cancellare la DEK, mentre `secureArchiveMigration`
rifiuta un record orfano quando manca il controllo vault e valida
l'AEAD durante la ripresa della migrazione.

**Confine del cambio modalità:** `requireUnlockedLocalKey('guest')` non apre il vault dopo `logbook_is_guest=false`. Perciò è necessario l'escrow cifrato account, leggibile dal solo nuovo owner verificato anche dopo crash. Non usare UID/tab receipt come chiave o permesso. Conservare il guest, consenso account autonomo, marker finale, journal e ricevute secondo il gate corrente. Il percorso è montato in modalità fitness; collaudo reale e protezione da vecchie schede restano da verificare.

## Contratti di integrazione account e presentazione

### CF-03/04 — Presentazione e navigazione fitness (30/11, riallineata 12/12/2026)

**Contratto corrente:** preservare la UI pre-migrazione approvata, secondo [Design System](design-system.md). L'isolamento riguarda stato, capability e writer, non la grafica. I precedenti pannelli di collaudo non sono un mandato a ricostruire le pagine.

Il diario account usa la presentazione `BottomNavContent` della PWA per
Home, Allenamento, Nutrizione e Dati, senza sottoscrivere `useAppStore` guest:
il vecchio `BottomNav` ne conserva l'adapter Zustand solo per il percorso
locale. `KindeCandidateHome` presenta un riepilogo
derivato esclusivamente dallo snapshot Kinde `ready`; non chiama gli hook
Home/Settings del realm guest né i loro writer. Include grafici
allenamento/calorie, trend peso, readiness e recupero muscolare. La modifica
dei dolori usa `active-pains.set` esclusivamente nel journal cifrato del realm
con witness sessione/owner e una sola mutazione alla volta, mai il guest writer.
`KindeCandidateSettings` espone aspetto locale del dispositivo, privacy,
termini, installazione, controllo aggiornamenti con la barriera PWA esistente,
oltre alle funzioni Kinde già candidate (repliche, backup, diritti, logout).
La vista aggiunge l'export CSV analitico dal solo snapshot del realm Kinde
`ready`, con lo stesso serializzatore tipizzato della PWA locale: non legge
`useAppStore` né apre nuove route. Prepara i Blob con BOM in modo esplicito,
poi offre download separati per gesto dell'utente. Il testimone della sessione
è ricontrollato alla preparazione e al click; i file temporanei in chiaro
sono revocati su scarto, smontaggio e cambio snapshot/owner. Un CSV non è
un backup completo, non conferma il salvataggio e non include copie ancora
non riconciliate. Il percorso è disponibile in modalità `fitness`, subordinato alle prove di accesso. La condivisione selettiva usa lo stesso snapshot verificato e il contratto di [portabilità](backup-and-portability.md#condivisione-selettiva), senza leggere lo store guest. Il ripristino completo resta distinto dall'importazione incrementale.
L'archivio esercizi mostra separatamente le voci personali e il catalogo
globale già presente nello snapshot, senza un secondo reader: il catalogo è
consultabile/duplicabile, ma non cancellabile o modificabile nell'editor
personale. Una duplicazione entra nel journal Kinde come nuovo esercizio
personale. Se nello snapshot non sono presenti voci di catalogo, il selettore del catalogo non viene esposto; la libreria personale rimane disponibile.
Non trasferisce dati o preferenze business guest; la parità completa e la
cancellazione account non sono dimostrate da questi pannelli.
Il contenitore e la barra di navigazione originali del diario sono usati con il realm verificato; consenso o identità da soli non bastano. Le Impostazioni di gestione restano accessibili ad archivio chiuso senza esporre dati fitness non verificati.
Cambiare sezione nasconde
solo il contenuto: i pannelli già pronti rimangono montati nello stesso
realm per preservare timer e bozze non inviate. Il recheck di una ricevuta
nasconde i dati e conserva montati **solo** i componenti che devono mantenere
timer/bozze o tab interno; gli altri editor (inclusa pianificazione) sono
rimontati dopo una nuova readiness per azzerare gli stati `local-pending`
obsoleti. La perdita di sessione/owner smonta l'intero pannello. Nessuno
snapshot precedente è mostrato durante il recheck. Lo stato di receipt/pending
è globale all'archivio, non alla
sezione selezionata. La perdita di readiness nasconde i dati fitness e la barra; il realm deve essere riaperto o riverificato prima di mostrarli. Le operazioni di gestione account mantengono le Impostazioni selezionate durante una sospensione compatibile con il loro contratto.
All'interno di Allenamento, Nutrizione e Dati i tab condivisi `SubNav`
mostrano un solo pannello alla volta. Dal riallineamento frontend il diario
usa la stessa barra a cinque sezioni della modalità locale (niente tab
annidati); Sessione, diario, Attività e Biometria rimangono montati quando
sono soltanto nascosti. Il diario account usa il contenitore originale
`#app-container` soltanto dopo le verifiche di accesso; le impostazioni
restano accessibili con le funzioni di gestione anche ad archivio chiuso. Una nuova apertura ordinaria riparte dalle
prime sottosezioni; durante il recheck non compaiono tab o plaintext.
La convergenza di presentazione non sostituisce le prove di collaudo del rilascio pubblico.

### CF-03 — Orologio D1 per sessione e consenso

Le scritture D1 dei timestamp di identità, sessione, logout e consenso
usano l'orologio SQL. I predicati di validità confrontano gli stessi
timestamp con l'ora D1 nella relativa lettura o scrittura. L'emissione
restituisce cookie solo dopo aver ricevuto la riga SQL con le scadenze
esatte. La transazione che autorizza la replica verifica anche l'istante
di emissione e rifiuta la sessione dall'istante esatto della scadenza.
Il controllo temporale delle credenziali OIDC resta nel boundary OIDC.

### CF-03 — Pianificazione condivisa delle mutazioni schede (22/11/2026)

`src/lib/routineSaveIntent.ts` valida il nome, le identità `exId`,
il numero di serie e i segmenti, e produce soltanto
`DomainOperation` tipizzate per creazione, modifica o duplicazione.
Non legge React, il vault, Auth o Zustand e non attribuisce receipt cloud.
Il guest continua a usare i propri witness e `dispatchDurableOperation`,
mentre la duplicazione Kinde usa lo stesso compilatore attraverso
`realm.submit()`. Il reducer Domain Operations resta l'autorità sulla
validità finale dello stato, sulle identità e sull'ordinamento.

Il form account dispone dell'adapter cifrato dedicato (#1366); apertura, mutazioni bufferizzate e recupero di `draft_routine` restano vincolati a owner/epoch/consenso, senza fallback guest. Il form è accessibile in modalità fitness con realm verificato; multitab, logout e PWA update su provider/dispositivi richiedono prove ulteriori. Non inferire una bozza
salvata da una `DomainOperation` non ancora committata.

### CF-03/04 — Duplicazione ed eliminazione delle schede Kinde (22/11/2026)

L'archivio candidato può ora duplicare ed eliminare schede senza bozza:
`KindeCandidateRoutines` cattura un witness di modifica dal realm `ready`,
richiama esclusivamente `realm.submit()` con `routine.upsert` e
`routine.delete`, senza usare `useTrainingRoutines`, lo store fitness guest
`useAppStore` o un provider di identità estraneo al realm. La conferma usa solo `useDialogStore` UI.
La duplicazione crea un identificativo casuale nuovo prima del commit;
il lock locale impedisce due submit contemporanei dallo stesso pannello.
L'eliminazione richiede `GlobalDialog` e riverifica il witness
**dopo** l'attesa della conferma, prima del commit. Quando fase/epoch,
consenso, owner o permit cambiano, il submit è respinto; un journal pending
non viene dichiarato cloud ACK e il pulsante di recheck non reinvia
l'intento. Non si cancellano automaticamente dati device in caso di errore.

La creazione e modifica di schede dall'editor candidato usano l'adapter di bozza cifrata Kinde integrato in #1366, non il writer guest/legacy; il contratto resta owner/consenso/fence/recovery.
Il checkpoint originale era identity-only; dal cutover il percorso è montato in modalità fitness. Test sintetici e CodeQL non costituiscono un collaudo account/D1 Production.

### CF-03 — Presentazione isolata delle schede Kinde (22/11/2026)

`KindeCandidateRoutines` monta la libreria condivisa `RoutineLibraryList`
soltanto con snapshot `ready` del realm owner-scoped, separata da
`useTrainingRoutines`, da Zustand e dalle preferenze/draft del guest.
`RoutineCard` rende le azioni di menu solo quando il chiamante
fornisce i rispettivi handler: il wrapper guest conserva modifica,
duplica ed elimina; il candidato Kinde offre duplicazione ed eliminazione
attraverso il realm; creazione e modifica sono state aggiunte nel candidato con #1366.
Ricerca, espansione,
riepilogo serie e mappa muscolare usano soltanto la libreria dello
stesso owner Kinde e sono smontati alla perdita del permesso.

Le bozze delle schede e l'editor sono disponibili nel candidato isolato (#1366), con controlli dedicati e senza confondere i testimoni guest. Il writer delle azioni
immediate è soltanto `realm.submit()` con journal cifrato: un'azione
account non può usare l'owner o il recupero del guest.
I test React contrappongono dati guest con gli stessi
identificativi; un E2E sintetico a due profili browser verifica la
lettura dopo una ricevuta D1 senza nuove scritture/ACK. Non è un
collaudo funzionale Production né abilita fitness pubblico.

### CF-03/04 — Storico allenamenti Kinde isolato, consultazione ed eliminazione (22/11/2026)

`KindeCandidateTrainingHistory` monta il calendario condiviso
`history/TrainingHistoryView.tsx` soltanto con lo snapshot di un realm
`ready`. Non monta `useTrainingHistory`, non legge `useAppStore`
e non eredita writer di altri realm. Il report riceve storico, libreria
e nutrizione dallo stesso snapshot owner-scoped, attraverso
`WorkoutReportView` senza stato globale.

La cancellazione di una sessione esistente richiede conferma esplicita,
un witness corrente di owner/sessione/consenso catturato prima della
conferma e una sola `realm.submit({ type: 'history.delete', id })`.
Un guard impedisce richieste simultanee dallo stesso pannello.
Un journal `local-pending` non equivale a un ACK D1 e non autorizza
a reiterare l'intento; recheck e recupero sono responsabilità del realm.
Una conferma tardiva dopo revoca/logout o una risposta di errore
di una sessione precedente non possono autorizzare una nuova
cancellazione né mostrare un alert obsoleto.

Seduta attiva ed editor dello storico sono ora disponibili nel candidato (#1400–#1402), con bozze cifrate separate e CAS sul dato osservato. La chiusura della seduta crea lo storico; l'editor modifica solo la seduta esistente, senza ricrearla se cancellata. Sono montati nel percorso fitness verificato. `WorkoutReportModal` e il suo writer guest
rimangono separati. Alla perdita di sessione, epoch, consenso o
chiusura dell'archivio la vista e i report vengono smontati.
Le regressioni UI controllano owner guest estraneo, operazione esatta,
conferma rifiutata, witness revocato, intenti concorrenti e fallimento.
Il compilatore emette tombstone privi di `value`, coerenti con il parser del journal cifrato; il controllo esatto degli intenti persistiti rimane obbligatorio prima dell'invio.

Il test browser isolato `kinde-history-delete.spec.ts` monta il dialogo di conferma
reale e verifica in due profili TLS distinti sia il rifiuto della richiesta,
sia una sola ricevuta D1 osservata prima della replica, sia il retry dello
stesso journal dopo HTTP 429 senza attestare un ACK non acquisito.

L'archivio rimane candidato non pubblico: suite sintetiche e CodeQL
non certificano il comportamento fitness su provider Production.

### CF-03/04 — Scadenza della vista Kinde candidata (21/11/2026)

Il realm fitness candidato richiede, oltre al consenso trusted, la scadenza
applicativa verificata `X-Logbook-Session-Expires-At-Ms` letta dal Worker.
Senza questa prova non espone un nuovo snapshot. L'osservazione D1
`observedAtMs` e la scadenza della stessa lettura primaria delimitano
il tempo residuo. Prima della richiesta di consenso il browser campiona
orologio locale e monotono. Sottrae il maggiore dei due tempi trascorsi,
compreso il readback finale, e rifiuta arretramenti rispetto al campione.
Il permesso resta legato a sessione, vault e consenso ed è verificato
anche dentro il commit. Un nuovo
`refresh()` online può acquisire una prova successiva, ma non ripubblica
plaintext senza completare nuovamente i controlli trusted. Il lifecycle React
chiude la vista candidata quando il permesso scade senza eventi di focus,
cookie o storage; il controllo periodico locale non effettua richieste di rete.
La scadenza chiude il realm anche nel percorso pubblico fitness; nessun grant residuo.

### CF-03 — Editor biometrico indipendente dal writer (21/11/2026)

`useProfileEditor()` mantiene soltanto bozza, revisione e intento
`profile.patch`: riceve esplicitamente owner, profilo e un testimone
revocabile della sessione insieme a un singolo writer Domain Operations.
`useSettingsProfile()` conserva l'adapter del realm locale
sul proprio owner; `useKindeCandidateProfile()` usa **solo** il realm
Kinde confermato e `realm.submit()` verso journal cifrato/D1. Lo stesso
form non può ripiegare sullo store legacy quando l'account è sospeso,
revocato o è cambiata la generazione, nemmeno A→B→A dello stesso UID.
Il form condiviso riusa lo stesso intento nelle due viste. La Promise
dell'editor attesta l'accettazione durevole dell'intento sul dispositivo
o l'assenza di modifiche da salvare. Il realm possiede lo stato della
conferma cloud per tutti gli editor: `local-pending` indica durabilità
locale comprovata e l'esito ambiguo richiede `recheck()` senza ripetere
l'intento. La patch contiene soltanto i campi modificati, così un valore
letto prima di un aggiornamento da un altro dispositivo non diventa una
nuova scrittura. Dopo gli await si ricontrolla il testimone e si ritirano
soltanto le revisioni dei campi incluse nel salvataggio. Il pannello fitness monta il form dopo la readiness verificata.
Alla chiusura dell'archivio il form viene smontato e torna disponibile la
gestione account. Verificare la parità funzionale reale degli editor già integrati, senza ricostruire i writer.

### CF-03 — Pianificazione nutrizionale con un solo writer per owner

La pianificazione usa un editor e un form condivisi. L'adapter guest/legacy
legge lo store soltanto per l'owner corrente. La vista candidata Kinde riceve
il profilo e la nutrizione esclusivamente dallo snapshot autorizzato del
realm e invia `nutrition-planning.replace` tramite `realm.submit()`.
La bozza e lo stato di salvataggio sono legati al testimone revocabile:
cambio owner o generazione nasconde i valori precedenti anche quando l'UID
coincide. Il realm è l'autorità sul journal in attesa: l'adapter della pianificazione
restituisce `local-pending` all'editor quando la ricevuta D1 non è ancora
verificata, senza convertire la durabilità locale in conferma cloud. Il pannello monta
l'editor soltanto nella fase `ready`: durante il commit e il recheck lo
smonta, così la riapertura con uno snapshot verificato non riporta l'avviso
stale `local-pending` del vecchio form. Il banner generale del journal
resta visibile finché la riconciliazione non è confermata, senza reinviare
il salvataggio dal form.
L'ingresso account monta la vista solo dopo consenso e readiness verificati. Ripristino e azioni di gestione restano
fuori dalla vista mentre il realm è aperto e tornano disponibili quando
viene sospeso.

### CF-03/04 — Diario pasti Kinde candidato

Il diario condivide form e intenti con la modalità locale. Nella vista Kinde
alimenti, pasti e assunzioni provengono dallo snapshot dell'archivio aperto.
Le mutazioni usano `realm.submit()` e le conferme ricontrollano la sessione
catturata. Un journal in attesa viene mostrato dal pannello dell'archivio.
Dopo la verifica resta selezionata la stessa data, senza ripetere l'intento.
Lo storico mostra soltanto i giorni con pasti nello stesso snapshot e ne
apre il diario in sola navigazione. La chiusura dell'archivio rimuove
entrambe le viste.

La scheda Integratori nello stesso archivio legge libreria e assunzioni
dallo snapshot Kinde. Crea, modifica, duplica e rimuove voci o registra e
rimuove assunzioni attraverso lo stesso writer degli altri editor. La
conferma di rimozione resta vincolata alla sessione che l'ha aperta. Durante
un commit il diario è nascosto. Dopo un salvataggio locale la bozza inviata
viene ritirata e le altre quantità già digitate restano nello stesso
archivio fino alla sua chiusura o invalidazione.

La scheda Alimenti usa l'archivio personale dello stesso snapshot e invia
gli intenti attraverso il writer Kinde. Creazione e duplicazione generano
un ID nuovo. Una modifica mantiene l'ID originale e fallisce se la voce
è stata rimossa. L'aggiunta rapida registra una copia nel diario di oggi.
La conferma per rimuovere una voce riverifica la sessione originaria e
lascia intatti i pasti che contengono una copia.

### CF-03/04 — Recheck del journal Kinde dopo esito ambiguo (21/11/2026)

Se `useKindeCandidateFitnessLifecycle.submit()` riceve
`local-pending`, la vista rimane nascosta e la fase diventa
`recheck-required`. L'azione esplicita `recheck()` richiama **solo**
`KindeCandidateFitnessRealm.refresh()`: verifica di nuovo identità,
epoch, cookie, consenso trusted e vault, quindi riconcilia il journal
e la ricevuta D1 originale. **Non ripete** `DomainOperation` e non
converte un timeout in ACK. Una risposta arrivata dopo logout, nuovo
owner/generazione o chiusura dello scope è respinta senza pubblicare
plaintext. Se il recheck fallisce, il vecchio scope viene chiuso;
una nuova apertura richiede una nuova readiness completa.
Se la rete cade durante il submit online dopo la verifica della
durabilità locale, `offline-pending` mostra soltanto lo stato del
salvataggio. Cookie, owner, consenso, scadenza, controllo del vault e
purge continuano a recintare questo stato. Gli editor e la vista restano
chiusi. Al ritorno online si riapre l'archivio con readiness trusted e
si riconcilia la ricevuta originale prima di consentire un nuovo intento.
Se il writer ha già verificato la ricevuta D1 e persistito l'ACK, un errore
della rilettura sposta la UI in `refresh-required`. Finché sessione,
consenso, scadenza, controllo vault e purge restano validi, è visibile
solo la conferma cloud. Gli editor restano rimossi fino a una nuova readiness
trusted. Riaprire l'archivio non ripete l'operazione originale.
Un errore terminale durante il submit rilascia lo stesso scope
senza eliminare ciphertext o journal. Le regressioni coprono React e
Worker/AuthGate/D1/IndexedDB sintetici con risposta persa **dopo**
il commit D1, accertando una sola modifica e un solo receipt.
La verifica della ricevuta ambigua rimane esplicita anche nel percorso pubblico.

### CF-03 — Lifecycle React Kinde isolato, senza grant legacy (21/11/2026)

`openKindeCandidateFitnessRealm()` verifica il percorso Kinde/consenso/owner,
idrata e riconcilia il checkpoint cifrato attraverso
`withKindeCandidateLocalReadiness()`, quindi restituisce un
ambito esplicito con snapshot copiato, `refresh()`, `submit()` e
`close()`. Il realm usa il writer Domain Operations senza installare
un lettore Auth globale o conservare le chiavi in RAM tra operazioni.
`submit()` usa `submitKindeCandidateDomainIntent()`: se un commit o
trasporto è incerto, la vista precedente è invalidata; un esito
`local-pending` conserva il journal ma non è un cloud ACK.

`useKindeCandidateFitnessLifecycle()` orchestra la stessa risorsa in
React soltanto con **abilitazione esplicita** e fase `consent-confirmed`
(email verificata, epoch e revisione positivi). Un cambio generazione
React, sessione/cookie, marker revoca, ritorno online, freeze, BFCache,
storage non classificato o unmount invalida il tentativo e nasconde la vista.
Un focus o cambio di visibilità ordinario nello stesso documento può conservare
il realm già aperto soltanto con prova volatile di archivio pulito, stesso
principal/sessione/vault, nessuna mutazione in corso, connessione online e
permesso ancora corrente entro entrambe le deadline di sessione e replica.
Per tutta la vita del realm, anche online, valgono i fence locali di purge e
vault e il minimo delle deadline di sessione e replica. Un'invalidazione
osservata ritira il permesso anche se i metadati vengono ripristinati; una nuova
readiness trusted è necessaria. Durante la verifica restano vincolanti i
fence locali e la vecchia deadline;
le nuove operazioni business attendono il confronto trusted completo, mentre
le bozze device restano limitate al loro editor già autorizzato. Il confronto
richiede nuova prova primaria, control, ADK, ciphertext e prova finale;
solo l'identità integrale dell'archivio rinnova il permesso nella stessa
generazione senza rimontare la UI. Differenza, prova non valida o scadenza
chiude il realm; il percorso bloccante non conserva editor né grant. L'osservatore sessione accoda la riverifica anche per storage
cross-tab, senza interrompere un'azione account già protetta dal lock;
eventi durante una lettura sono accorpati, salvo storage successivo
all'inizio della lettura. Focus e visibilitychange della stessa transizione
hidden osservata sono accoppiati anche se arrivano dopo il completamento della
prima verifica; un nuovo blur o hidden permette un nuovo rientro.
Se il nuovo rientro avviene durante una verifica quiet, resta accodato e viene
verificato dopo il suo completamento. Il claim appena adottato e il journal
appena drenato richiedono un checkpoint autenticato successivo per produrre
una prova di continuità: la ricevuta o la scansione precedente non bastano. Nessun timer
arbitrario estende l'autorizzazione; gli eventi hard non sono accorpati con il
percorso ordinario. Il solo cambio di preferenza estetica
`logbook:appearance:v1` non è una invalidazione. Clear e chiavi sconosciute
restano invalidazioni. La sospensione passiva non è una chiusura volontaria:
nessun plaintext o editor rimane visibile, l'ingresso ordinario attende
la nuova osservazione invece di richiedere un clic. Se offline, il focus
senza hidden può conservare soltanto un realm già autorizzato entro il
permesso offline esistente, non estendere il permesso o riaprire un realm
chiuso; BFCache, storage rilevante e scadenza restano fail-closed.
Una risposta asincrona
obsoleta non la può riaprire. Prima che la pagina venga congelata nella
cache Indietro/Avanti, `pagehide` chiude il realm e rimuove subito la vista
fitness. Al ritorno dalla cache, `pageshow` richiede una nuova verifica della
sessione attraverso lo stesso controllo di foreground. Per un principal fitness
già osservato e la stessa incarnazione CSRF, la nuova prova primaria
`/v1/consent/status` (email verificata, consenso corrente e deadline valida)
classifica la continuità con una sola richiesta. Un diverso stato valido
richiede l'osservatore completo di identità/diritti; errori di trasporto,
risposte malformate e 429 non concedono accesso né provocano retry automatici.
La nuova generazione, quando necessaria, invalida comunque realm, editor e permessi precedenti.
La sola seduta effettivamente iniziata e già presente nell'archivio verificato
può riprendere automaticamente dopo sospensione involontaria del documento.
Un hint RAM monouso contiene soltanto il ciphertext esatto della bozza device,
UID/epoch/revisione e confronto dell'incarnazione CSRF, senza editor o grant.
Dopo nuova readiness, il nuovo editor acquisisce il lock esclusivo e autentica
la bozza, confronta il ciphertext e la base cloud esatta; non scrive, non ripete
l'avvio e non adotta una bozza cambiata. Chiusura volontaria, commit ambiguo,
revoca, cambio sessione e incompatibilità eliminano l'hint o impediscono la
ripresa. Reload del documento, bozza preparatoria o conflitti richiedono
recupero esplicito; preservare tutte le copie.
Una singola evidenza volatile di hydration può attraversare la generazione UI,
non i dati in chiaro o le chiavi. La riapertura richiede nuovo consenso con
deadline, vault riaperto e mirror verificato, identico ciphertext autenticato,
journal pulito, stesso control/revisione/replica valida, ADK nuovamente ottenuta
e fingerprint coincidente, stessa generazione Recovery e readback finale.
Un confronto diverso usa il bootstrap canonico; un errore trusted non è un
cache miss. Nessun formato persistito, writer o ACK alternativo. L'apertura
automatica del percorso fitness pubblico usa la stessa readiness; le fixture
isolate e l'ingresso preparation restano espliciti. Nessuna installazione
`authenticatedIdentitySource` o `AuthContext.currentUser`.
Il vault è chiuso al termine di ogni scope, anche quando React continua
a conservare temporaneamente uno snapshot consentito.

**Salvataggio offline candidato:** lo stato consenso del Worker
può riportare `X-Logbook-Session-Expires-At-Ms` dopo il readback
primario e il controllo del registro indipendente, per una sessione
verificata con CSRF e consenso attivo alle versioni legali correnti.
Un realm già aperto online può usare questo limite per salvare nel
journal cifrato quando il browser segnala assenza di rete. Il permesso
vive nel documento, è vincolato a sessione, consenso, vault e replica,
e scade al primo limite fra sessione e replica. Il journal riusa
l'osservazione D1 e gli stessi campioni temporali del realm,
con la scadenza della replica come ulteriore limite. La vista e il
testimone di modifica condividono questo
controllo offline. React lo verifica al passaggio offline e durante il
controllo periodico, chiudendo la vista se il permesso non vale più.
La transazione IndexedDB verifica di nuovo envelope,
revoca, purge e scadenza. La scrittura resta locale fino alla rilettura
trusted al rientro online, quando `refresh()` riconcilia il journal
senza ripetere l'intento. Dopo un reload offline il realm candidato
non può riaprire l'account senza nuova readiness online. Restano da attestare lifecycle UI/reload/multitab/logout, Safari fisico e prove non distruttive autorizzate su Production; il binding privato non concede fitness.

### CF-03/04 — Intento fitness Kinde con journal cifrato e ricevuta D1 (21/11/2026)

`src/lib/auth/kindeCandidateDomainIntent.ts` compone, **solo nel percorso
candidato**, la readiness Kinde con consenso server trusted, vault device
temporaneo, replica verificata e journal completamente riconciliato, quindi
`commitDomainOperations()` con guard owner/sessione dentro la transazione
IndexedDB. La mutazione business e il journal semantico sono durevoli **prima**
della consegna cifrata a D1 tramite `deliverKindeCandidateJournal()`.
`legal-consent.set` è rifiutata: il registro trusted D1 è autorità per il
consenso e nessuna operazione fitness può creare una nuova prova legale.

La risposta distingue `local-only`, `local-pending` e
`cloud-acknowledged`: un errore di rete non diventa `local-pending` senza
rilettura della sequenza semantica originale ancora durevole, e un ACK cloud
richiede ricevuta verificata dal bridge e frontiera causale locale che copra
esattamente le operazioni committate. Una ricevuta di batch **non** garantisce
che tutte le future modifiche siano state drenate. Nessun retry reinventa
l'intento, l'UID non costituisce prova Auth e il vault viene rilasciato.

Il percorso è integrato nel realm pubblico fitness; la disponibilità offline e multi-tab richiede i rispettivi witness e collaudo. Non usare una flag per aggirare i gate.

### CF-05 — ambito di preparazione locale Kinde, senza grant globale (20/11/2026)

Il percorso candidato `withKindeCandidateLocalReadiness()` compone
bootstrap con consenso verificato, hydration AEAD, claim replica e journal
interamente riconciliato con un nuovo controllo del consenso trusted D1.
Dopo tale controllo rilegge l'envelope autenticato e confronta lo snapshot
originale, incluso journal e replica, con lease ancora valido: un writer
concorrente durante la rete non eredita la prova di readiness.
Realm e submit consumano lo snapshot attestato, non una seconda lettura
non verificata. Il writer ordinario ricontrolla nella callback IndexedDB
l'incarnazione replica, il lease, consenso e fence: un'altra modifica
business compatibile sul medesimo writer può essere integrata dal reducer,
un cambio di replica o una barriera no. La classificazione dopo rete
verifica ancora owner, consenso, incarnazione e journal/ACK, senza
trasformare la scadenza successiva al commit in un ACK fittizio.
Riapre un vault device soltanto durante una callback isolata e lo richiude
nel `finally`, anche per cambio cookie CSRF, sessione obsoleta, revoca
locale, errore del chiamante o dati incoerenti. Non installa
`authenticatedIdentitySource` e non
equivale a un grant fitness: ogni futura richiesta cloud deve continuare a
verificare sessione, consenso, owner e recovery nel Worker.
Il realm pubblico usa questa readiness senza trasformarla in un grant globale.

## CF-05 — Revoca Kinde candidata e stato UI (19/11/2026)

`KindeAccountEntry` mantiene un **secondo** opt-in esplicito
`candidateLifecycleEnabled` per la revoca candidata e il diritto di
lettura post-revoca. Se si seleziona `candidateMode="fitness"` senza
questo opt-in, l'entry **non raccoglie un nuovo consenso sanitario**, **non monta la shell fitness** e mostra un blocco
esplicito anche con consenso D1 verificato, sia con sessione condivisa
sia con entry autonoma. Il `KindeAccountSessionProvider` pubblico
rimane identity-only e non monta tali azioni. Il componente
`KindeCandidateWithdrawalPanel` nella vista `consent-suspended` offre riconciliazione read-only e, soltanto con marker pending e revisione 1, una distinta conferma per completare la stessa revoca. La vista withdrawal-pending conserva la sola identità verificata quando lo status consenso non è disponibile dopo un invio ambiguo, senza montare il fitness. Nel consenso attivo
contiene l'offerta volontaria
di backup seguita da conferma esplicita della cancellazione; un
cambio marker anche da un'altra scheda sopprime il backup e la
richiesta distruttiva. Il marker `staged:1` viene salvato prima del preflight HTTP e blocca
il fitness anche offline, senza attestare l'invio della revoca;
la UI offre una nuova conferma esplicita per inviare tale marker.
Il marker `pending:1` (POST potenzialmente inviato) non viene
cancellato né convertito in successo dal solo client, né reinviato
automaticamente dopo timeout o reload. Una nuova conferma distinta consente la ripresa idempotente della stessa revoca, con marker, identità e revisione verificati secondo CF-05. Il boundary di invio usa Web Locks esclusivi
per owner per serializzare le schede durante preflight, POST e readback.
La conferma concorrente non entra in coda (`ifAvailable:true`): il
recupero dopo un preflight fallito richiede un gesto successivo;
senza lock disponibile si conserva il blocco `staged:1` ma non si invia
una richiesta distruttiva.

`useKindeAccountSession.withdrawCandidateConsent` esegue solo il
boundary trusted Kinde e aggiorna la vista dopo la conferma server;
`reconcileCandidateWithdrawal` usa esclusivamente le letture
trusted per recuperare l'esito incerto senza **ripetere** il POST.
Il percorso `prepareCandidateRightsJson` resta separato, disponibile
anche all'email non più verificata con generazione di consenso 1,
e richiama il solo export di documenti ancora presenti. La vista
non conferma erasure completa, non crea vault/owner fitness e non
riattiva account. Il test di integrazione React conserva il blocco
identity-only/guest e le prove SQL Worker/D1 originali restano
autorità dei contratti di revoca.


### Consenso D1 autorevole durante ACK cifrato (19/11/2026)

La CI del primo candidato ha trovato un difetto concreto: il root business cifrato D1, che non è autorità per la prima accettazione, poteva contenere `legalConsent: null`; il normale `acknowledgeThrough()` lo rigiocava dopo una ricevuta remota e perdeva la scelta legale già verificata. Il bridge Kinde ora trasmette il `legalConsent` ricevuto da `readKindeCandidateAccess()` insieme al gate sessione/consenso fino alla consegna cifrata. Solo per il batch D1, il boundary atomico IndexedDB verifica che la prova corrisponda al consenso locale e impedisce che il business root sovrascriva la scelta legale durante l'ACK; se i valori divergono rifiuta l'ACK e conserva l'intento originale. Gli ACK dei contratti isolati restano invariati. Una ricevuta D1 non è mai un nuovo consenso, né prova che il journal completo sia stato drenato.

### Continuità Kinde → consegna journal nel candidato React (19/11/2026)

Il pulsante esplicito `Continua` del solo ingresso candidato Kinde invoca `prepareCandidateArchive({ drainPendingJournal: true })`. Il bridge già esistente verifica nuovamente UID/sessione/CSRF, consenso D1 e owner, riapre il vault device, confronta checkpoint e replica, quindi riconcilia il journal cifrato con un ACK verificato o accerta che non vi siano operazioni in attesa. **Il solo checkpoint o la replica attiva NON sono successo di consegna** e `journalOutcome: 'acknowledged'` prova un singolo batch, non necessariamente l'intero journal. Dopo ogni consegna il bootstrap rilegge IndexedDB sotto il medesimo vault/session fence e restituisce `journalDrained: true` soltanto se non esistono né pending né delivery intent; altrimenti restituisce `kind: 'journal-pending'` e chiude il vault temporaneo. L'interfaccia mostra il completamento solo con checkpoint e replica confermati, `journalDrained: true` e outcome `idle | acknowledged`. Risposte perse, modifiche arrivate durante l'ACK, journal non confermato, claim in riconciliazione ed errori rimangono `pending`/errore, con retry non distruttivo.

In modalità `preparation` questa azione non installa `authenticatedIdentitySource`, owner globale o grant fitness; l'ingresso ordinario usa il realm verificato. La chiave device del tentativo candidato viene sempre rilasciata (`retainDeviceVault: false`), la KEK resta solo lato Worker. L'eventuale revoca/erasure conserva precedenza sui risultati di richieste tardive: `isKindeAccountLocalFitnessClear` e i fence Auth/consenso sono ricontrollati nei bridge; il lifecycle Kinde integrato va collaudato anche in browser/provider.

### Continuità consenso Kinde → preparazione vault in React (candidato 19/11/2026)

L'ingresso `KindeAccountEntry` può collegare, nella modalità esplicita `candidateMode="preparation"`, la conferma autorevole del primo consenso a un pulsante ordinario `Continua` che richiama `useKindeAccountSession.prepareCandidateArchive()`. Non genera/mostra chiavi, non installa un owner fitness, non chiama direttamente D1 ed è disponibile soltanto dopo `consent-confirmed`; l'azione non parte automaticamente al mount o al login. Un risultato con checkpoint e replica verificati rimane soltanto una osservazione candidata; la consegna ambigua o fallita è mostrata come in attesa/errore e non diventa successo. Lo stato del componente è scoped alla generazione UID/epoch/revisione, quindi la sessione sostituita non può pubblicare il risultato precedente.

**MUST (confine pubblico):** Con `config/public-fitness-cutover.json` in modalità `identity`, `src/main.tsx` monta `KindeAccountSessionProvider mode="identity"` (deriva `identityOnly: true`, `candidatePreparationEnabled: false`) e `App.tsx` monta `KindeAccountEntry identityOnly`. Il pulsante candidato non è visibile né eseguibile nella PWA pubblica. La modalità pubblica fitness usa i propri gate di consenso, vault, ammissione v2 e lifecycle; le prove reali restano distinte.

### Collegamento React Kinde → bootstrap D1 candidato (19/11/2026)

L'osservatore condiviso `useKindeAccountSession` espone `prepareCandidateArchive()` soltanto per prove di integrazione con attivazione **esplicita**: nel provider pubblico `candidatePreparationEnabled: false` e `identityOnly: true`. Il metodo può partire soltanto da una sessione email verificata e revisione consenso account positiva, con generazione React corrente e lo stesso cookie CSRF; rifiuta guest, sessioni sostituite, doppio avvio, completamenti tardivi e teardown. La lettura Kinde continua a essere unica per la UI e nessun percorso esegue automaticamente il bootstrap al mount, al ritorno in foreground o al login.

Il bootstrap candidato si carica dinamicamente solo dopo questo gate e usa `retainDeviceVault: false`: **anche un checkpoint/claim D1 riuscito rilascia la chiave del vault dell'esatto tentativo**, senza revocare una nuova apertura concorrente. L'esito osservato non installa `authenticatedIdentitySource`, `currentUser`, owner fitness, sessione applicativa o diritti. Una futura abilitazione richiede comunque lifecycle consenso/revoca/rights/erasure, riapertura e fencing del vault, binding D1/KEK e collaudi veri; impostare il flag non rappresenta un GO funzionale.


### Identità nel controllo di aggiornamento PWA

Il ramo di aggiornamento dalla schermata di accesso legge la sorgente di identità del provider montato, mai un UID persistito o il client di una fixture. Il reload rapido resta possibile solo con memoria senza dati, nessun guest attivo o revocato e sessione locale invariata. Sorgente illeggibile: bloccare il reload.

### Regressione E2E guest senza rete Auth (18/11/2026, v2.531.0)

Il test browser `e2e/account/guest-network-isolation.spec.ts` verifica dopo attivazione guest che modifica salute locale cifrata, seconda scheda, reload e ripresa offline non originino richieste Auth/fitness o ai provider legacy, controllando dato riletto e ciphertext owner-scoped IndexedDB. Il primo ingresso non autenticato può verificare la sessione Kinde prima della scelta guest. Il controllo comportamentale si aggiunge al guardrail Vite che esclude gli SDK estranei al target dal bundle; non prova il runtime Safari fisico né l'accesso fitness. Preservare il divieto di I/O remoto all'import.

### React Kinde presence boundary (18/11/2026, v2.530.0)

Il runtime pubblico monta un unico `KindeAccountSessionProvider` **dentro** il `GuestOnlyAuthProvider`: la verifica della sessione browser Kinde è riusata dalla schermata di ingresso anziché avviare due probe concorrenti. Un cambiamento cookie CSRF, reconnect/focus o guest generation riconcilia lo stesso stato condiviso, con generazione e annullamento dei risultati obsoleti. Lo stato `identity-verified` è **solo presenza**; non installa `authenticatedIdentitySource`, non sblocca vault né abilita fitness/consenso/ADK/ACK. Il ramo pubblico continua `identityOnly`, il guest conserva il suo namespace e non è associato automaticamente a Kinde. Un futuro grant fitness richiede uno specifico adapter Kinde con consenso/D1/chiavi/sync e diritti verificati; **non** interpretare il contesto presenza come authorization.


### Preparazione account Kinde non montata (18/11/2026)

Il candidato `prepareKindeCandidateOwner()` compone verifica fidata email/consenso, recovery del vault device Kinde, hydration cifrata e claim D1 recuperabile. La generazione della sessione del chiamante e il CSRF host-only restano fissati attraverso ogni await; non installa `currentUser`, non trasferisce guest né abilita direttamente le funzioni fitness. `isKindeAccountLocalFitnessClear()` rifiuta guest attivo, revoca salute locale (anche pending), cancellazione account e generazione locale divergente; tale verifica è ripetuta in hydration, claim e journal. Restano obbligatori il runtime Auth/consenso/diritti, API/provider Production e test multi-device/Safari prima del cutover.


### Confine lettore di identità autenticata indipendente dal provider (17/11/2026, candidato)

`src/lib/sync/session.ts` è provider-neutral. `authenticatedIdentitySource` accetta il lettore sincrono del solo provider attivo, con rifiuto di un secondo provider incompatibile o UID malformato. In modalità `identity`, la presenza Kinde non installa un owner account; il lifecycle fitness candidato richiede sessione e fencing verificati. Le fixture legacy installano il proprio reader soltanto durante i test; un UID persistito non prova identità, vault, consenso o operazioni D1.

### Bridge claim Kinde candidato (18/11/2026)

La nuova `claimKindeCandidateReplica()` presuppone sessione e consenso attivi, vault device già creato e sbloccato per lo stesso UID, baseline legale server-derived e generazione sincrona del chiamante; non installa il reader Auth e non concede un account fitness. Blocca mutazioni se l'owner del controllo D1, il cookie CSRF, il consenso, il vault o la replica non coincidono, e conserva gli intent cifrati recuperabili dopo risposta remota ambigua. Serve ancora la composizione runtime di identità, lifecycle consenso/diritti/erasure, replica/journal e verifica API/provider prima di eliminare il blocco `identityOnly`.


### Sorgente di identità, bootstrap e separazione guest

`authenticatedIdentitySource.install` conserva il reader quando esistono più mount dello stesso provider e rifiuta un provider concorrente; un disposer tardivo è innocuo. Un hint owner valido non è una sessione e non viene usato come utente attivo da `storageOwner()` senza reader registrato. Marker corrotti o non verificati restano fence conservativi: non autorizzano purge.

Il bootstrap `src/main.tsx` monta `GuestOnlyAuthProvider` e `KindeAccountSessionProvider`. Guest non adotta owner account, usa `useGuestLogin`, `logoutActiveGuestSession` e `guestLocalPurge.ts` per Web Lock, revoca durevole, controllo fra schede e ripresa del purge. Revoca e purge interrotto rimangono fail-closed. La scelta guest non adotta owner cloud; la schermata di ingresso `KindeAccountEntry` segue la modalità versionata del cutover. Conservare regressioni di branding, tema, login Kinde, isolamento rete/bundle e assenza di SDK estranei al target.

In modalità `identity` non avviare trasferimento o scritture cloud guest; nel candidato fitness seguire il contratto guest→Kinde. Aperture/chiusure UI non modificano owner, generazione, vault o journal. La sola presenza Kinde o la pulizia locale non concedono grant fitness.

### Continuità sessione Kinde per letture multi-step (17/11/2026)

Identità, consenso e replica candidati devono fissare il cookie CSRF di sessione **prima** della prima lettura HTTP, non soltanto fra due letture. UID, `fenceEpoch` e revisione consenso uguali non provano la stessa sessione A→B→A. Il cookie canonico è indispensabile prima di interpretare un `200 authenticated`; la sua assenza è ammessa solo per un `401 unauthorized` canonico. Cambi, duplicati, valori malformati e incoerenza dopo un'attesa falliscono chiusi. La prova CSRF è distinta dall'autorizzazione server e non concede owner, vault, ADK o sync.

### Fence sincrono azione/foreground Kinde (17/11/2026)

Un evento `focus` o `online` nello stesso turno di un comando Kinde non deve invalidare la generazione del comando prima del commit di `busy` React. Usare un latch sincrono di operazione, rilasciato anche per errori/teardown; un recheck foreground può partire solo senza operazioni in corso. L'osservatore non autorizza fitness, consenso o accesso ad archivi, anche in caso di sessione verified.

### Azione Kinde legata alla sessione visualizzata

L'ingresso React conserva in memoria la prova del cookie per la sessione
che ha mostrato il tasto di disconnessione. Il client ricontrolla quel token
prima di inviare il logout. Una scheda con una schermata obsoleta non può
revocare la sessione sostitutiva. Il riscontro resta un 401 attendibile,
perché il Worker rimuove il cookie della sessione appena terminata.

### Riconciliazione sessione Kinde foreground (17/11/2026)

La schermata React Kinde `identityOnly` rilegge lo stato trusted al ritorno dal background o della rete, invalidando risultati precedenti e accorpando gli eventi simultanei. Errori o sessioni non verificate non concedono owner, consenso, vault o fitness; il guest attivo non effettua queste letture. Attribuire eventuali anomalie al boundary effettivamente osservato.

### Confine identità per l'avvio guest (17/11/2026)

`useGuestLogin` riceve `readAuthIdentity(): unknown`, oggetto opaco stabile soltanto nella stessa sessione, e `authRunRef` monotono. Il provider guest non fornisce identità account. Ogni sessione autenticata deve usare un token stabile **non** ridotto al solo UID e cambiare generazione al riaccesso A→B→A. Dopo ogni await, il guest lock verifica generazione, owner, sessione e vault prima di pubblicare dati.

### Riavvio OAuth senza sessione attestata (17/11/2026)

Nell'ingresso React `identityOnly`, un errore di lettura dell'identità non deve bloccare un nuovo accesso esplicito tramite Kinde: il POST same-origin di avvio ha gate propri CSRF/state/rate-limit. Non trasformare l'errore in login autenticato, consenso o permesso cloud. La prova del POST HTML nativo attraversa il pulsante di accesso ordinario della PWA nei test browser; nessuna pagina diagnostica separata viene pubblicata.

### Sessione e logout applicativo

La verifica della sessione e del logout applicativo attraversa il client ordinario e il Worker. Il logout richiede CSRF host-only e un successivo status 401 canonico; non dimostra logout SSO Kinde, purge o recuperabilità dell'archivio. I test del client e l'E2E del percorso ordinario sostituiscono le verifiche della diagnostica ritirata.

### Osservatore email e primo ingresso UI Kinde (candidato CF-03, 16/11/2026)

`readKindeCandidateIdentity` legge due status trusted con controllo di generazione e CSRF per distinguere sessione assente ed email non verificata, mantenendo i percorsi rights-only separati dal fitness. La modalità `identityOnly` non interroga consenso/ADK. Il percorso fitness e guest→account ha gate di sessione, consenso, owner e storage propri; un positivo di identità o consenso non sblocca da solo IndexedDB o replica.

### Destinazione dopo il callback Kinde

Dopo l'emissione della sessione D1, il Worker risponde con un redirect 303 a `/` sullo stesso origin. La destinazione è fissa, senza parametri OAuth o dell'utente. All'arrivo la schermata account React verifica la sessione tramite `POST /api/auth/session`; il redirect da solo non concede accesso al vault o ai dati. Il percorso ordinario è l'unico ingresso pubblico di accesso; gli URL della diagnostica ritirata devono restituire 404, senza fallback alla shell.

## CF-03 — confine browser Kinde: identità e accesso fitness distinti

Il candidato `src/lib/auth/kindeCandidateClient.ts` fornisce un lettore **solo consultivo** di sessione e consenso Workers/D1, senza modificare storage o abilitare la sincronizzazione. La lettura segue `POST /api/auth/session` → `POST /v1/consent/status` → nuovo controllo `POST /api/auth/session`, sempre con cookie host-only e policy HTTP same-origin/no-store; dati, revisioni ed epoch incongruenti sono errore, **non** logout/guest implicito. Il chiamante deve fornire un guard per la generazione corrente e non può usare un risultato `consent-confirmed` come prova di disponibilità ADK, vault, sync o ACK. Il consenso guest non si eredita dall'account.

Authorization Code + PKCE usa la navigazione HTML nativa `POST /api/auth/kinde/start` (login) o `/api/auth/kinde/register` (registrazione), senza campi o segreti. Le sole query ammesse sono `?tab=training` e `?tab=nutrition` su login/registrazione ordinari, mai su trasferimento guest o cancellazione. La destinazione è vincolata al digest dell'intero state monouso, al browser e alla generazione Recovery; dopo il consumo verificato il callback può restituire solo `/` o una di queste due destinazioni interne. Il Worker accetta solo body effettivamente vuoto, anche se rappresentato da stream, e rifiuta campi aggiunti o Content-Length ingannevole. Il redirect 303 cross-origin **non** va recuperato via fetch. `submitKindeHostedSignIn` è usato nel percorso di ingresso Kinde; la pubblicazione HTTP delle route e il comportamento reale richiedono prove distinte. Nessun grant fitness deriva dall'avvio OAuth. Vedere [guida Kinde](../../docs/operations/kinde-auth-setup.md) e [guida operativa](../../docs/operations/current-guide.md).

### Dipendenza di sicurezza temporanea del candidato Kinde (18/11/2026)

Il backport `picomatch` della PR #1209 è limitato al tooling e non
modifica il contratto Auth, consenso, chiavi o erasure. Il monitor
giornaliero produce solo una issue al rilascio ufficiale verificato;
non autorizza upgrade automatici, cambi OAuth, deploy o rimozione
delle protezioni sui dati. La CI verde sulle dipendenze non costituisce
GO funzionale Kinde/Workers.

### Deadline del body delle risposte Kinde (18/11/2026)

La verifica della sessione Kinde limita separatamente il tempo di
consumo del body JSON, oltre ai byte e al numero di chunk. Un HTTP
200 che invia solo una risposta incompleta e poi si blocca non puo'
impedire indefinitamente il controllo dell'identita': la lettura
termina in errore fail-closed, non crea alcun owner o consenso.
Il controllo non allarga le route pubbliche e non emette ACK cloud.

### Logout guest indipendente dal provider (18/11/2026)

La chiusura della modalita' locale e' nel modulo
`src/contexts/auth/logoutActiveGuestSession.ts`, richiamato
dal provider guest. La procedura è indipendente dai trasporti remoti:
l'identita' guest resta provata dalla generazione corrente,
si richiede conferma di cancellazione e il Web Lock protegge
revoca, pulizia e reset. Il chiamante fornisce soltanto
`purgeGuest`, che deve conservare l'ordinamento ciphertext →
key e la semantica fail-closed dell'archivio. Nessun vecchio
account, cookie Kinde, UID o consenso account puo' autorizzare
la cancellazione guest. Una nuova generazione nel frattempo
annulla l'operazione precedente senza eliminare dati.

### Protezione cancellazione locale

Il guard `src/lib/db/ownerPurgeIdentityFence.ts` legge la sorgente di identità autenticata condivisa dal runtime. Un owner hint è un fence conservativo, mai una prova Auth. Ogni cancellazione rilegge UID e storage sotto lock: identità concorrente, storage non leggibile o provider corrotto interrompono il purge. L'ordine ciphertext → device key resta invariato.

## CF-05 — UI candidata per la copia prima della revoca (19/11/2026)

`KindeCandidateBackupPanel` e
`useKindeAccountSession.prepareCandidateBackup()` sono disponibili
soltanto nell'entrypoint Kinde **candidato esplicitamente abilitato**
(`identityOnly:false`, modalità `candidateMode` esplicita), dopo
identità email verificata e consenso `consent-confirmed`. Il provider
montato da `main.tsx` mantiene `identityOnly:true` e
`candidatePreparationEnabled:false`: la UI non viene esposta agli
account pubblici e non attiva il fitness.

L'azione non crea né migra un vault: richiede l'archivio device
già `active` e lo apre con un grant temporaneo owner-scoped, che
viene rilasciato in `finally` senza interferire con aperture
successive. Sessione, cookie CSRF, UID/epoch/consenso e marker locali
negativi restano controllati lungo la scansione Kinde/D1. Il file
`logbook-backup` Schema 3 è disponibile come link di download
**solo dopo** verifica completa e creazione esplicita del Blob URL,
separata dal click sincrono del browser (Safari incluso). Cambio
sessione, revoca/erasure locale o smontaggio della UI causano rifiuto
del click o rilascio dell'URL, non un successo implicito.

La UI spiega che il JSON contiene dati sanitari leggibili, permette
di scartare il file temporaneo e non interpreta il click come copia
effettivamente salvata. La revoca del consenso e il percorso rights-only
post-revoca NON sono montati in questo incremento. L'eventuale
attivazione runtime richiede verifica del lifecycle completo,
consenso, rights/erasure, browser/provider e KEK indipendente.

### CF-03 — recupero della scheda e ospite senza dati (PR #1755, integrata)

Un ospite che ha esplorato la PWA senza creare dati deve potersi
registrare normalmente. Il ramo candidato non deve fabbricare journal
di importazione, batch D1 o ACK: dopo escrow AEAD e prova del ciphertext
ospite invariato, `finalizeKindeGuestEmptyRegistrationCandidate()`
richiede sessione/consenso account fidati, account locale privo di
business/journal/storia causale e checkpoint D1/registro repliche
autenticati e senza operazioni precedenti. Registra soltanto
`guestKindeEmptyRegistration` nell'envelope cifrato dell'account,
distinto da `guestKindeImport`, `guestKindeD1Acknowledgement` e
`guestKindeCompletion`; non elimina il guest. Il recupero del
testimone verifica owner, escrow, sorgente e consenso corrente.
Gli ospiti con veri dati business usano esclusivamente il percorso
ordinario con ricevute D1 reali.

Se la scheda originale non conserva più il tab receipt, il recupero
`recoverKindeGuestTransferTabExplicitly()` richiede un gesto esplicito,
la generazione guest originale, la sorgente/copia cifrata immutata,
due letture della stessa identità email-verificata e la corrispondenza
`/api/auth/kinde/transfer/status` **della sessione Kinde corrente**
con l'ID originale. Soltanto tale prova può ripristinare il suggerimento
di scheda o rinnovarne la scadenza locale: non esegue un nuovo OAuth,
non adotta account preesistenti e non trasferisce alcun dato.
Quando la sessione originale non è disponibile,
`retryOriginalKindeGuestRegistrationOAuth()` consente un **nuovo gesto
esplicito** sulla *stessa* prenotazione, senza sovrascriverla: verifica
generazione, vault, handoff eventuale, sorgente e ciphertext, richiede
una nuova state/nonce/PKCE al Worker già esistente e naviga solo verso
l'issuer Kinde configurato. Una callback OIDC indipendente resta
obbligatoria; il server accetta soltanto il binding immutabile del nuovo
account registrato con quell'intento. Non inventare login, ricevute o
import sulla base del solo URL ottenuto. Il protocollo server rifiuta
la rotazione di sessioni guest già **revocate o scadute**; il riavvio
OAuth non aggira questo blocco e non è attestato funzionante in quei
casi. Dopo una callback valida, la perdita del tab receipt richiede
comunque `recoverKindeGuestTransferTabExplicitly()` con la sessione
nuovamente comprovata. Non considerare tab receipt o timestamp prove
di login/consenso. Un'assenza dell'escrow con marker account
`guestKindeEmptyRegistration` preservato blocca gli editor: i dati
mancanti non sono un account ordinario vuoto.
Una sorgente guest divergente dopo ACK parziali richiede ancora
riconciliazione verificabile: non esiste cutover implicito e il
guest rimane conservato. L'orchestratore distingue l'ACK D1
(`account-batch-acknowledged-guest-diverged`) dalla successiva
rilettura AEAD completa: se il ciphertext guest diverge durante la
consegna, la UI ferma il retry automatico e non promuove un ACK
a prova di recuperabilità. L'escrow, il guest e gli ACK autentici
restano intatti finché una riconciliazione autorizzabile non li
confronta.

**Classificazione post-ACK (prova negativa, non merge):** la perdita o
indisponibilità del consenso sanitario ospite è uno stato separato
(`guest-source-consent-unavailable`), non prova che i byte o il
contenuto siano cambiati. La lettura fallita, corrotta o assente del
ciphertext guest propaga errore: non viene mascherata come divergenza
confrontata con successo. Solo un digest letto due volte in modo stabile,
differente dal digest nell'escrow, giustifica l'esito
`guest-diverged`. Dopo una ricevuta D1 autentica il journal e la
ricevuta rimangono salvati, anche se il consenso viene meno; nessuna
operazione di import/cutover viene autorizzata. La rilettura verifica
il consenso guest prima di ogni richiesta, incluse le pagine del
checkpoint D1. Lo stesso controllo vale per la rilettura che prepara
un batch. Una revoca rilevata fra due pagine ferma la scansione e
conserva la ricevuta e le copie locali.

**Livelli di prova distinti nella UI:** `account-batch-acknowledged-guest-diverged`
prova un ACK di batch ma non una rilettura; `account-prefix-confirmed-guest-diverged`
prova soltanto il prefisso D1 verificato, con il residuo non confermato;
`account-readback-confirmed-guest-diverged` prova l'intero snapshot
**originale** dell'escrow su D1, ma non le eventuali modifiche successive
alla copia ospite. Nessuno dei tre risultati autorizza a sbloccare
gli editor, ripetere l'importazione, correggere silenziosamente la
sorgente o cancellare le copie.

**Ritorno alla copia guest divergente in sola lettura:** il pulsante
candidato dalla schermata account richiede una nuova rilettura D1
AEAD del prefisso o della copia originale completa e la verifica
Worker della sessione legata all’intento originale. Prima e dopo il
cambio di modalità, archivio account, escrow e guest cifrati devono
essere rimasti identici a quelli osservati dalla stessa operazione.
Il vault guest autentica il marker originale e una revisione locale
maggiore. Il ritorno usa la stessa generazione, conserva la
prenotazione e mantiene bloccati gli editor. Prima del ritorno
registra nell’envelope account cifrato la rilettura storica legata
all’intento originale, alla ricevuta D1 e alle impronte di guest,
escrow, stato account e sessione. Il commit locale confronta
l’archivio account per intero senza alterare dati, journal o ricevute.
Dopo il reload il confronto mostra la revisione osservata solo se
le stesse prove corrispondono ancora. La rilettura storica può essere
parziale e non autorizza replay o scritture. Qualsiasi riconciliazione
richiede una nuova verifica sulla primaria D1.

**Confronto business read-only nella vista guest originale:** il percorso
`inspectKindeGuestReconciliationCandidate()` richiede la generazione guest
ancora valida, prenotazione `register` della scheda originale non scaduta,
handoff AEAD leggibile, sessione Kinde con consenso **account** indipendente,
status Worker `matched` per lo stesso intento, e sblocco separato del vault
account. Confronta in memoria `guest.data` attuale con la fotografia
`escrow.data` immutabile e rilegge entrambi i ciphertext dopo rete/attese,
sotto il lock guest e con nuovi controlli di sessione/consenso. L'operazione
produce **solo conteggi** delle aggiunte, modifiche e rimozioni per
allenamenti e giornate nutrizionali, variazioni negli altri campi e
differenze non classificabili. Una scheda precedente può avere aggiornato
l'archivio senza rispettare i fence moderni: il confronto è quindi
diagnostico, non identifica una nuova sequenza causale autorizzata.
Quando esiste un archivio account locale collegato da un testimone
`guestKindeImport` al medesimo escrow, il confronto diagnostico valuta
anche la terza copia: differenze guest senza collisioni **locali**,
valori già presenti nell'account e conflitti sulle medesime identità
business. Le sezioni root vengono confrontate atomicamente; modifiche
non rappresentabili o nascoste dalla proiezione restano non classificabili.
L'account locale viene riletto dopo l'ultima verifica Kinde: una
modifica concorrente invalida il confronto. L'assenza di collisioni
locali non certifica la copia cloud né la causalità.

**Riconciliazione guest dopo divergenza tardiva:** il controllo della revisione non è sufficiente. L'azione esplicita nella UI guest candidata riusa il witness OAuth originale e i digest delle tre copie, acquisisce solo l'ADK esistente `recovery-inspect`, legge tutti i documenti D1 con AEAD e confronta due control identici con lo stesso owner/epoch/consenso. Un documento già confermato assente o causalmente regressivo, o uno snapshot diverso alla stessa revisione, interrompe il confronto. Il confronto a tre vie non tratta un prefisso come antenato completo; differenze su documenti il cui metadata causale è avanzato sono sospese anche se il valore è tornato uguale. Salva esclusivamente la revisione, il digest dell'inventario e i conteggi della verifica nel testimone owner-encrypted con CAS dell'envelope e verifica finale dei tre archivi. Dopo reload è evidenza storica, non grant: una nuova scansione e una scelta esplicita per conflitti/non classificabili restano necessarie prima dello staging di operazioni semantiche, delivery, ACK o finalizzazione. Nessun dato business, pending o receipt viene modificato da questa azione.

**Ripresa dell'import originale parziale dopo divergenza (candidato):** dalla UI guest in sola lettura, solo dopo prova dell'esatto prefisso AEAD e un checkpoint corrente (anche con scritture peer causalmente successive al prefisso confermato, purché tutti i documenti residui e le identità mensili da importare siano ancora assenti), un gesto esplicito prepara il successivo prefisso del journal originale ricompilato dall'escrow. Un gesto distinto riprende la ricevuta o invia lo stesso ciphertext; una nuova submission richiede il prefisso intero AEAD alla stessa revisione, replica valida, consenso, sessione e tre archivi invariati. Dopo ACK, la prova storica resta obsoleta finché un terzo gesto non verifica integralmente il prefisso (o l'import completo) e registra una nuova prova owner-bound. Una revisione D1 avanzata dopo lo staging non autorizza nuovi invii: una prova primaria esatta not-committed, seguita dalla prova integrale del prefisso e dell'assenza di collisioni sul residuo, consente soltanto di sigillare un sostituto con nuova identità nello stesso CAS della proof, per un gesto separato. Una prova committed richiede esclusivamente la ricevuta esatta, senza nuovo commit. Documenti confermati mancanti/regressivi, metadata cambiati a parità di clock, documenti residui già presenti, identità duplicate o già presenti nei metadata causali (anche tombstone in altri mesi), un'intenzione incompatibile o witness cambiati non autorizzano sostituzioni. Le scritture peer lecite restano nella primaria: l'ACK locale continua a descrivere soltanto il journal originale. Dopo receipt, la prova distingue il checkpoint successore dall'ACK storico anche se la revisione coincide con l'ultima receipt; rifiuta modifiche peer attribuite alla stessa transazione dell'ACK, e blocca una rilettura diversa alla stessa revisione osservata. La revisione CAS successiva è legata alla proof del prefisso, senza riscrivere l'ACK storico; il sender e l'ACK condivisi richiedono l'ID del percorso di recupero dedicato; una proof prefix obsoleta non riabilita il mittente ordinario. La riconciliazione completa adotta la baseline D1 autenticata prima di compilare le sole modifiche ospite indipendenti; il marker successore impedisce la finalizzazione equivalente che presuppone un archivio D1 identico. Le modifiche guest tardive non vengono incluse nel journal originale: potranno essere riconciliate soltanto dopo la prova completa. Non sbloccare gli editor o cambiare modalità su un ACK parziale.

**Staging della riconciliazione (candidato):** dopo conferma esplicita del digest osservato, una nuova scansione identica può preparare un solo batch bounded se l'import originale è interamente ACKato, il delta è indipendente e rappresentabile senza perdita. Una revisione primaria avanzata è ammessa solo dopo readback integrale AEAD, mantenendo nel baseline le modifiche cloud e compilando soltanto i valori guest ancora mancanti su documenti causalmente invariati. Il journal semantico e il ciphertext immutabile sono installati insieme nel vault account, con CAS dell'envelope e preservazione del precedente ACK, guest ed escrow. Il sender/ACK originale e il percorso ordinario non possono consumare questo batch. La ripresa esplicita usa il sender condiviso receipt-first con identificativo del batch dedicato: una nuova submission richiede lo stesso checkpoint AEAD usato per lo staging e i witness attuali. Se la primaria è avanzata prima della ricevuta, solo una prova `not-committed` per l’esatto batch permette di preparare un sostituto. Una scansione AEAD completa e stabile verifica che i documenti del delta abbiano ancora i metadati causali dello staging. Lo stesso journal, il baseline aggiornato, il nuovo ID e la prova del checkpoint sono aggiornati insieme via CAS. La preparazione del sostituto non invia dati e il percorso ordinario non può sostituire un intento ospite. Una prova `committed` riporta alla lettura della ricevuta esatta. L’ACK atomico conserva la ricevuta originale e registra separatamente la revisione della nuova ricevuta. La successiva scansione integrale verifica business e metadata causali prima del testimone di rilettura. Dopo una ricevuta autentica, un checkpoint primario successivo può essere adottato se ogni documento confermato conserva o supera causalmente il baseline e il business coincide a parità di clock. La revisione osservata può avanzare anche dopo un pivot interrotto. Si aggiorna insieme al baseline nella stessa transazione locale, mentre la revisione della ricevuta resta immutabile. Una regressione conserva la ricevuta ma blocca il completamento. Il marker da solo non autorizza editor, owner cutover o purge. Dopo un'altra verifica integrale attuale, la scelta esplicita di proseguire nell'account controlla RAM e tab pulite, committa il testimone di completamento con la nuova receipt separata dall'ACK originale e ritira il marker pendente nella stessa transazione. Solo dopo riverifica degli archivi cambia la modalità browser e richiede reload; un crash fra commit e pivot recupera il testimone con nuova scansione, senza un nuovo commit D1. Finché l'import originale o la riconciliazione non sono finalizzati, neppure un journal vuoto dopo ACK autorizza il rinnovo della generazione del consenso o lo staging/adozione/ritiro di repliche: mantenere l'envelope leggibile per i diritti, senza riabilitare l'invio. Il claim iniziale precede l'import business. Una proof con revisione locale obsoleta conserva il legame strutturale con il batch sigillato (anche CAS avanzato), ma non consente rete o ACK. Se il ciphertext guest è differente ma business, baseline e checkpoint originale risultano integralmente equivalenti, la finalizzazione esplicita conserva l'ACK originale e il nuovo digest guest separato, senza preparare o inviare alcun batch. Il pivot interrotto richiede ancora una scansione autenticata. Restano aperti multi-batch, conflitti e metadati avanzati nei documenti da aggiornare, revoca durante recupero e GO pubblico.

**Riapertura dell'escrow dall'account:** `inspectKindeGuestAccountEscrow()`
non interpreta più qualunque errore della sorgente come una modifica
dell'ospite. L'osservazione della differenza richiede consenso guest ancora
verificabile, lease/sessione account validi e due digest stabili dei byte
IndexedDB con struttura cifrata valida. Archivio assente/malformato, lettura
fallita, revoca e modifica concorrente interrompono il controllo: nessuna
scelta di nuova importazione può derivare da tale errore. La validazione
della struttura **non** prova l'AEAD senza la chiave guest; una differenza
di byte è soltanto un'indicazione diagnostica e non autorizza replay,
sostituzione dell'escrow o eliminazione delle copie.

**Policy per una futura riconciliazione:** i due insiemi cifrati non
sono un merge di array con precedenza ospite: l'account contiene già
operazioni causali/ACK D1 su uno snapshot escrow immutabile. Il vecchio
`mergeUserData()` usa precedenza guest in caso di ID duplicato e non
può preservare automaticamente modifiche, rimozioni, orologi,
tombstone e preferenze concorrenti. Serve prima una prova idempotente
dei delta e della loro proprietà e una scelta esplicita solo in
presenza di veri conflitti business; niente risigillatura implicita,
doppio writer, CRDT parallelo o cancellazione di copie. Questo
incremento non finge di avere risolto tali conflitti.

La PR #1755 è integrata in `main`. La classificazione post-ACK
resta parte del percorso fitness candidato, non del flusso pubblico
identity-only. Né i merge né la CI sostituiscono il collaudo D1/Kinde
reale e il GO fitness del product owner.

### CF-03 — import locale account+journal (candidato, non montato)

Dopo l'escrow, `stageKindeGuestAccountBusinessImport()` ammette soltanto
un owner Kinde già inizializzato con checkpoint D1 autenticato, consenso
account indipendente e replica attiva. Una scansione AEAD D1 fresca deve
risultare vuota nei dati business; il vault account locale deve avere
baseline corrispondente e nessun dato, journal o conflitto da risolvere.
`commitLocal` applica business e SemanticOperations e registra il
testimone `guestKindeImport` **nella stessa transazione IndexedDB**:
un retry della medesima sorgente non riemette operazioni causali.
Sorgenti diverse, dati account preesistenti e risposte indeterminate
falliscono chiusi conservando le copie.

Questo è **solo un commit locale candidato**. Il marker account NON è
una ricevuta D1 né una prova che la sorgente guest sia ancora invariata.
Nessun invio, ACK, cleanup, ritiro guest o montaggio UI è attivato. Per
il trasferimento completo occorrono prova/freeze cross-owner, gestione
dei conflitti, consegna journal con ACK D1 autentico e recupero dei crash.

Il percorso ordinario `deliverCloudflareJournalCandidate` rifiuta
un envelope con `guestKindeImport` **finché manca** `guestKindeCompletion`.
La sola ricevuta D1, anche con prefissi già ACK, non sblocca il journal:
servono la finalizzazione dopo readback integrale e i gate Kinde/consenso
correnti. Anche `commitDomainOperations` e `commitLocal` generico
rifiutano modifiche account non finalizzate nella transazione IndexedDB.
`prepareKindeCandidateOwner`, `hydrateKindeCandidateArchive` e il
checkpoint/snapshot writer `hydrateLocal` devono bloccare lo stesso import,
indipendentemente da `drainPendingJournal`; la barriera dentro IndexedDB
rimane necessaria contro il cambio stato durante la scansione remota.
Una UI account senza escrow né ciphertext guest non può dedurre un
account pulito: se esiste un envelope cifrato account, deve ispezionarlo
senza ruotare il vault già in uso e bloccare ogni testimone import privo
dell'escrow sorgente. Cifratura corrotta o assenza della chiave restano
errori di recupero, non archivi vuoti.
Dopo la finalizzazione, i nuovi batch ordinari usano le proprie ricevute
D1 senza sostituire l'ACK storico dell'import; il parser del vault mantiene
l'invariante del primo ACK e la causalità dei nuovi writer/repliche.
Il codice rimane candidato e il guest originale non viene cancellato.

### CF-03 — verifica ciphertext sorgente senza riaprire il guest (candidato)

L'escrow account formato **2** conserva anche lo SHA-256 del ciphertext
dell'envelope guest dopo il marker. Il digest è letto prima e dopo l'apertura
autenticata del guest durante lo staging, custodito sotto la DEK account e
confrontato dopo l'import e nei retry. L'osservazione da account non apre
la DEK guest: confronta soltanto i byte cifrati IndexedDB. Una sorgente
mancante, corrotta, risigillata oppure modificata dopo lo staging produce
`changed-requires-new-choice` e impedisce **un nuovo import locale**;
nessuna copia viene cancellata. Il digest rilegge gli stessi byte dopo
l'attesa WebCrypto e fallisce se l'archivio è cambiato durante il calcolo.
Il primo commit business+journal ricontrolla il consenso guest dentro
IndexedDB, anche sul no-op idempotente; un retry già staged rilegge
marker, escrow e fingerprint dopo l'ultimo accesso Kinde.
Il fingerprint non è una freeze transazionale cross-tab, non prova un ACK
D1 e non autorizza il cleanup.
Il formato 1 dell'escrow non è mai stato rilasciato sul frontend pubblico
e il candidato non ne effettua un upgrade che perderebbe la provenienza.

Lo scan D1 per ammettere il **primo import** deve essere privo di documenti,
non soltanto privo di dati visibili: un root o mese svuotato può ancora
conservare tombstone e metadati causali. Ogni documento esistente impone
una riconciliazione separata e preserva l'account, senza priorità guest.

### CF-03 — preflight primo batch D1 (sola lettura, candidato)

`inspectKindeGuestImportD1Preflight()` apre esclusivamente la DEK
account già creata, valida consenso e sessione Kinde e lega il marker
locale all'escrow AEAD e al ciphertext guest immutato. Confronta la
replica attiva con due letture D1 `control` stabili intorno a uno
scan completo AEAD `recovery-inspect` privo di documenti: root o mesi
già esistenti, anche svuotati, sono storia causale e richiedono scelta.
Rilegge account, ciphertext guest e consenso dopo tutte le attese.
Restituisce solo un'osservazione; non emette ADK, scrive SQL, prepara
batch, fa ACK, cancella il guest né trasferisce una grant al caller.
Un batch già staged richiede recupero della ricevuta originale, non un
secondo writer. Il gate di trasferimento fitness usa il preflight nel proprio boundary.

### CF-03 — preparazione batch D1 immutabile senza invio (candidato)

`stageKindeGuestImportD1Batch()` usa il preflight read-only,
poi ricontrolla owner, consenso, escrow e fingerprint guest, l'archivio
cifrato locale, controllo D1 doppio e lo snapshot dei documenti toccati.
Rifiuta documenti D1 preesistenti e un import che richieda più di un batch
cifrato da 8 documenti, senza applicare merge impliciti. Usa esclusivamente
ADK `recovery-inspect` già emessa e `stageCloudflareDelivery` per
sigillare un unico `cloudflareDelivery` nel vault account, con ulteriore
controllo CAS del marker guest dentro la transazione IndexedDB. Nessuna
HTTP `commit`, ACK, cancellazione guest o apertura fitness. Dopo una
risposta locale incerta, un `cloudflareDelivery` esistente richiede
recupero della **ricevuta originale**, non la creazione di un nuovo batch.
Il gate di trasferimento usa questo staging senza attribuirgli successo di consegna.

Il primo import richiede inoltre assenza di dot storici in **tutti** gli
slot del ledger replica D1, inclusi quelli ritirati: `lastSeq=0` e
`checkpointClock` vuoto, oltre a scan AEAD senza documenti.

Il preflight ricompila **esattamente** il primo journal guest→account
su base vuota con il compilatore e l'ordinamento causale della produzione.
Un'operazione append, duplicata o sostituita dopo l'import, anche a business
identico, impedisce lo staging D1 automatico; i ciphertext persistono.

### CF-03 — prova durevole dell'ACK account (candidato, non autorizza purge)

`guestKindeD1Acknowledgement` è un record owner-scoped opzionale nel vault
account. Soltanto una ricevuta D1 hash-bound dell'intento immutabile, già
convalidata dal trasporto, permette di registrarlo **nella stessa transazione
IndexedDB** che riduce il prefisso journal confermato e ritira
`cloudflareDelivery`. Il controllo locale richiede consenso trusted, epoch,
UID/intento/sorgente originali, batch ID, revisione e sequenza esatti.
Una conferma HTTP priva della ricevuta o un ACK locale diretto non scrive
questo record. La sua assenza non è prova di cloud vuoto; la sua presenza
non consente ancora di cancellare l'archivio guest, che richiede il gate
cross-owner, conferma server aggiornata e decisione esplicita separata.

### CF-03 — mittente batch guest già sealed (candidato, non montato)

`deliverKindeGuestImportD1Batch()` ammette **solo un batch guest già
persistito** nel vault account, con identità/consenso trusted correnti,
escrow originale e `guestKindeImport` corrispondenti. Chiede prima la
ricevuta D1 hash-bound dell'intento immutabile. Se presente, esegue soltanto
l'ACK locale con `guestKindeD1Acknowledgement` atomico; nessun nuovo
writer, anche con replica storica ritirata. Soltanto se la receipt è assente
può inviare gli **stessi** bytes AEAD, dopo fingerprint guest, ledger D1
primario ancora pristine, lease replica, account journal invariato e secondo
controllo trusted; un 409 o risposta incerta non generano un batch nuovo.
Il fingerprint e il journal locale vengono riletti anche dopo l'ultima
attesa Kinde. Il consenso guest è ricontrollato nel boundary sincrono di
nuovo invio e nella callback IndexedDB di staging; il recupero receipt-only
resta distinto e può registrare la prova di un commit già avvenuto senza
ritrasmettere il guest revocato. Non è una barriera atomica fra browser e D1.

Un edit guest che corre durante HTTP può lasciare D1 e guest divergenti:
l'account può essere ACKed, ma il risultato distingue esplicitamente la
sorgente divergente. Mai purge, owner cutover o dichiarazione di migrazione
completa; si conserva il guest e l'escrow anche dopo l'ACK. Il percorso
non concede accesso agli editor senza finalizzazione verificata.

Il testimone ACK conserva anche la tupla storica originale della replica
(`slot`, `replicaId`, `generation`) ricevuta dal batch SHA-bound;
la sua validazione non assume che una futura replica locale abbia ancora
lo stesso slot. La verifica della tupla avviene nel commit ACK IndexedDB.


## CF-03 — Readback indipendente dell'import guest dopo ACK (candidato 03/12/2026)

`inspectKindeGuestImportD1Readback` richiede sessione/consenso Kinde correnti,
owner-vault ed escrow AEAD autentici, marker locale D1 già ACKed e guest
ciphertext leggibile. Esegue un controllo D1 primario prima e dopo una nuova
scansione completa aperta con ADK `recovery-inspect` già emessa. Confronta
l'esatto insieme dei path, business normalizzato dall'escrow guest, baseline
account e metadati causali AEAD (incluso writer/seq/revisione), con la revisione
della ricevuta. La copia guest e l'archivio account sono riletti dopo
l'ultimo controllo trusted di rete, e il marker guest dopo l'ultima lettura
locale; un cambiamento account rende il risultato `reconciliation-required`.
Il preflight e lo staging rileggono analogamente le prove locali dopo
l'ultima attesa Kinde prima di predisporre un batch.
Il fingerprint guest divergente è distinto dal readback account riuscito;
nessun archivio o chiave viene modificato/eliminato. Offline, scansioni
incomplete, UID/epoch diversi o errori AEAD non equivalgono a prova.
Questa osservazione può scadere immediatamente: **non** è un token di cutover
o permesso di purge e non congela gli editor guest concorrenti.
Il readback dei prefissi multi-batch richiede inoltre
`proveGuestKindeImportPrefix`, l'ACK locale autentico e controlli D1
nuovi ad ogni invocazione. Gli account preesistenti restano esclusi dal
percorso automatico che aggiri il gesto di trasferimento esplicito.

**Normalizzazione business della root:** la scansione ADK preserva i valori originali; il confronto verso il guest accetta soltanto due eccezioni verificate dal contratto: `legalConsent: null` nel documento root mentre la prova autorevole Kinde/D1 resta positiva e costante, e il piano nutrizionale vuoto `NutritionPlanningSchema.parse({})` oppure identico alla factory `NutritionPlanningSchema.parse(createDefaultNutritionPlanning())` al posto del sentinel `null` (o viceversa) quando nessuno dei due record ha `nutritionPlanningOrigin: user-edited`. Altri campi, piani personalizzati e metadati causali diversi falliscono chiusi. Non usare quest'equivalenza per tagliare dati senza un cutover transazionale.


## CF-03 — Segnalazione sicura per import guest con oltre otto documenti (candidato)

`planGuestKindeImportBatches()` partiziona **soltanto in memoria** il journal
semantico originale per sequenze causali contigue, senza riordinare i commit.
Dopo l'intero preflight su Auth, consenso, escrow e D1 pristine, il risultato
`multi-batch-required` indica numero di batch e documenti e non confonde un
guest legittimo con conflitti: preflight e staging **standard** restano
fail-closed. Solo il chiamante candidato esplicito può attivare
`allowPartialImport` e sigillare il primo prefisso, senza inviarlo durante
lo staging; il sender richiede ricevuta reale e il successivo prefisso
richiede la scansione ADK completa. Un journal disordinato/alterato resta
un errore fail-closed. La diagnosi da sola NON costituisce un token di ACK,
un permesso di cutover o una prova Production. Guest ed escrow sono conservati.


## CF-03 — Prova del prefisso D1 dopo un ACK parziale (candidato, non montato)

L'import guest multi-batch è montato in modalità fitness; l'ACK parziale non completa il trasferimento.
La catena candidata di staging durevole, receipt D1 e ACK del primo
prefisso usa gli stessi boundary del motore di replica e può essere
esercitata nei test sintetici senza attivare un writer pubblico.
Un ACK parziale aggiorna solo il journal owner-scoped e la baseline
autenticata: in presenza di pending residui, il percorso guest preserva
**l'ordine originario degli allenamenti** solo dopo aver dimostrato che
ogni documento business prima/dopo il replay è equivalente per path;
una differenza blocca l'ACK e conserva i dati.

`proveGuestKindeImportPrefix()` e
`inspectKindeGuestImportD1Readback()` **leggono soltanto**:
ricompilano tutte le operazioni dell'escrow AEAD indipendente dal journal
residuo; richiedono un ACK su confine di batch, lo stesso UID/replica/
consenso/epoch e clock, il suffisso persistito identico, la baseline
corrispondente ai soli documenti confermati, due controlli D1 uguali e
una scansione completa AEAD. Il confronto include path, business,
metadati causali e writer per **ciascun batch**; `null` legale nel root
non sostituisce il consenso Kinde/D1. Proprietà opzionali
`undefined` e assenti sono equivalenti solo perché il formato JSON
serializzato le omette; valori definiti e piani modificati dall'utente
non sono normalizzati via. La variazione del ciphertext guest resta
segnalata separatamente dalla prova della copia account.

`account-prefix-confirmed-guest-intact` e
`account-prefix-confirmed-guest-diverged` sono **osservazioni transitorie**,
non grant autonomi per spedire altri batch, mutare la replica o cancellare il
guest. Staging del prefisso successivo, collegamento monotono delle ricevute,
recupero dopo crash/lost ACK e nuove prove D1/consenso per ogni iterazione
sono stati aggiunti come **candidato non montato** nella PR #1666.
Restano il fence durevole cross-owner, gestione dei conflitti, cutover e
prove su dispositivi/provider reali. Nessuna UI pubblica, nessuna
scrittura D1 Production e nessun GO fitness.

## CF-03 — Audit del boundary multi-batch e recovery (03/12/2026)

**Checkpoint e prove, non attestazione del rilascio:** la PR #1665
ha introdotto escrow guest sotto owner Kinde, journal + marker atomici,
staging di un batch cifrato e percorso receipt-first con ACK locale.
La [PR #1666](https://github.com/gernotfound/logbook/pull/1666)
aggiunge readback ADK, prova dei prefissi parziali e orchestrazione
riavviabile candidata, validata da [CI #47149409836](https://github.com/gernotfound/logbook/actions/runs/47149409836)
sullo SHA `aef57351` (Canonical e CodeQL PASS, 68 test guest→Kinde).
La presenza del codice nel repository non prova la sua distribuzione
o l'esecuzione di una scrittura D1 Production/Safari reale.

**Limite storico individuato nell'audit iniziale, poi corretto nella #1666:**
il vecchio sender terminava su `guestKindeD1Acknowledgement` e il vecchio
`acknowledgeThrough` non ammetteva ricevute concatenate.
Ora il testimone avanza solo con ricevute successive e la verifica ADK
dell'intero prefisso è obbligatoria prima di sigillare/inviare il
prossimo batch. Il preflight standard resta `multi-batch-required`
oltre otto documenti: soltanto la composizione candidata usa l'opt-in
esplicito. Nessuna prova read-only autorizza da sola un invio.

**Contratto del sender candidato, da preservare:** avanzamento
monotono del testimone `lastSeq`/`revision`, con prima ricevuta e
prefissi precedenti verificati; ogni batch deve essere una sequenza
contigua del journal originale e avere ID, ciphertext, D1 CAS, receipt
hash-bound e ACK locale durevoli. Dopo crash/timeout o risposta ambigua
cercare prima l'identica ricevuta, non risigillare né reinviare su
una nuova epoca; in assenza di prova restare bloccati con tutti i byte
conservati. Ripetere sessione, CSRF, UID, epoch, consenso, replica,
fingerprint guest, baseline e frontier D1 prima/dopo le attese e nella
transazione IndexedDB. Un'osservazione di readback non è un lease, un
consenso o un permesso di purge.

**Protezione del cutover:** senza un fence durevole valido tra editor guest
e account, il cambio di modalità può perdere scritture concorrenti. Prima
di qualsiasi disattivazione guest servono barriera di mutazione/recupero
cross-owner, gestione dei conflitti con account già popolato, prova
server della copia completa e verifica dell'assenza di aggiornamenti
guest successivi; le copie restano leggibili sino alla conclusione
dimostrata. Per la UX di conflitti richiedere al proprietario una
scelta di prodotto soltanto quando il confine tecnico fail-closed è pronto.
I test successivi devono coprire >8 documenti, crash in ogni confine,
lost response e ACK, rinnovo sessione, A→B→A, seconda scheda, revoca,
offline e readback con documenti mancanti/extra/metadati alterati.
Nessun automatismo di purge o GO sanitario consegue da queste prove.


### Incremento candidato — invii successivi con receipt monotone (03/12/2026)

La PR #1666 introduce il protocollo **candidato, non montato**
di primo prefisso opt-in, `stageNextKindeGuestImportD1Batch`, sender aggiornato
e ACK guest successivi. La forma persistita del testimone rimane `format: 1`:
`revision` e `lastSeq` identificano l'ultimo prefisso confermato, e
vengono sostituiti **nella stessa transazione IndexedDB** che ritira il
journal, solo se la ricevuta successiva prosegue lo stesso
`uid/intentId/sourceDigest/replica/fenceEpoch/consentRevision`. Un nuovo
intento D1 può coesistere con il testimone precedente soltanto se lo
segue per CAS revision e sequenza e il suo ciphertext originale è già
durevole. La nuova verifica D1 ADK pretende che anche tutti i vecchi
documenti e metadati corrispondano al prefisso originale: non basta il
solo contatore di revisione. Lost response non autorizza nuova
sigillatura e l'ultimo batch conserva l'ordine della storia guest quando
la proiezione business per-documento è equivalente. Il marker di revoca
salute del **guest** deve restare assente anche dopo l'escrow: è una
barriera di invio autonoma dal consenso account Kinde e viene riletta
prima/dopo il digest ciphertext. Il readback distingue questa divergenza
sul guest da un'eventuale copia account D1 già confermata.

**Orchestrazione candidata (PR #1666):**
`runKindeGuestImportD1Candidate` non è invocato dalla UI. Richiede
`readKindeCandidateAccess` con consenso trusted prima di sbloccare il
vault account; fissa lo stesso CSRF/session fence per l'intera esecuzione.
Rilegge l'owner vault fra ogni passo e decide solo da journal, intento
immutabile e ultimo testimone ACK: nessun ACK → staging primo prefisso;
intento salvato → sender receipt-first; ACK parziale → readback AEAD
completo e staging del successivo; ACK finale → ulteriore readback.
Ogni esecuzione termina dopo al massimo 1–16 batch, oppure subito su
divergenza, errore ambiguo, consenso ritirato o sessione cambiata.
Una ripresa deve cercare la ricevuta dell'intento originale; non può
ruotare batchId, nonce, writer o sessione per ottenere un ACK apparente.
Restituire un prefisso confermato **non** significa import completo.

**Stato del codice:** il gate exact-SHA [#47149409836](https://github.com/gernotfound/logbook/actions/runs/47149409836)
della nuova orchestrazione è **PASS** sul commit `aef57351`.
Non prova l'integrazione/deploy/runtime, né sostituisce freeze
cross-owner, gestione conflitti o cutover. Il preflight standard continua a restituire
`multi-batch-required`; un client pubblico non può attivare
l'opt-in o la UI account fitness. Prima dell'uso reale verificare
collisioni, crash, risposta persa, lease scaduti, revoca, secondo device
e Safari; nessun ACK o readback è un permesso di purge del guest.

## CF-03 — Decisioni di prodotto: registrazione guest-only e schermata di attesa (03/12/2026)

La UI candidata di guest→Kinde offre solo `register`, senza pulsante `login`. Il primo handoff cifrato nell'archivio guest e il successivo escrow account rifiutano gli intenti `mode: login` prima di inviare dati salute o modificare l'archivio. Le prenotazioni preesistenti rimangono recuperabili/annullabili esplicitamente; i normali login account al di fuori della migrazione restano invariati. **Attestazione server implementata nel candidato:** la pagina hosted `prompt=create` non garantisce identità Kinde effettivamente nuova; il Worker rifiuta intenti guest sull'endpoint login e il callback, dopo verifica OIDC, esige il primo INSERT `auth_principals` riuscito (`changes === 1`) sul D1 primario prima di emettere una sessione legata al `guest_transfer_hash`. L'hash witness guest usa il dominio versionato `TheLogBook:CF03:new-principal-guest:v2:` in callback e endpoint di stato: le sessioni create col precedente hash `guest-transfer:v1` sono incompatibili e non possono attestare un nuovo account dopo il rollout. Solo l'ammissione nuova all'app TheLogBook è provata (non l'età dell'identità Kinde); account TheLogBook già presenti/registrazioni concorrenti sono fail-closed. Resta obbligatoria la destinazione D1/local-vault senza business o storia causale, consenso indipendente e tutti i guard di sessione/fence. Un callback perso dopo la prima registrazione può lasciare un account senza una sessione guest importabile: preservare guest, non riqualificarlo implicitamente come nuovo.

Il gateway IndexedDB `updateArchiveRecord('guest')` del candidato rifiuta ora modifiche business/metadata dopo la scrittura atomica di `guestKindeHandoff`; ammette soltanto no-op e ritiro esplicito del marker con revisione successiva e tutti gli altri byte logici invariati. Questo protegge i writer che condividono l'envelope fra schede. Nel candidato, la prenotazione condivisa blocca inoltre le nuove scritture/cancellazioni sincrone tramite `deviceStorage`, con riconvalida prima e dopo l'operazione. `assertNoGuestDeviceRecoveryCopies` impedisce di considerare un import pronto in presenza di copie device-only, prima dell'escrow e durante il readback del ciphertext guest. **Non** copre i writer di una vecchia PWA né una race/ABA non osservabile di `localStorage`: resta una barriera deny-only, non l'attestazione di un cutover transazionale. RAM/UI, recupero dopo errori e gate di purge restano aperti anche se un readback D1 è PASS. La revoca del consenso guest, marker indipendente, deve restare possibile senza riscrivere il business.

**Annullamento fail-closed:** `cancelKindeGuestTransferIntent` e `abandonKindeGuestTransferIntentExplicitly` non ritirano la prenotazione se esiste ancora `guestKindeHandoff` nel vault guest: bisogna prima verificare e ritirare l'eventuale escrow cifrato account, quindi il marker guest, poi la prenotazione che blocca i device writer. Lo stato orfano/corrotto blocca, non libera l'editor per presunzione. Il consenso salute guest resta revocabile tramite il marker distinto senza riscrivere il business.

**Candidato #1667 — annullamento recuperabile e import concorrente (03/12):** il dialogo di preparazione chiama `cancelKindeGuestTransferSafely()` per verificare in lettura lo stato durevole e ritirare **escrow account, se esiste → marker guest → prenotazione**; un escrow assente consente l'annullamento anche prima del consenso account, perché `retireStagedKindeGuestHandoffExplicitly()` ricontrolla l'assenza del ciphertext sotto Web Lock. Un escrow presente richiede sempre autenticazione e consenso Kinde indipendenti; letture ambigue non autorizzano cancellazione; un crash fra fasi conserva gli originali, e un import locale account già registrato vieta di fingere un rollback. Il writer account usa `withGuestLifecycleLock()` durante la riconvalida dell'escrow e il commit del testimone `guestKindeImport`, lo stesso lock del ritiro, dopo le verifiche di D1: un escrow visto prima dell'attesa non basta. Mantenere il grant di vault fino al termine dell'operazione asincrona. Il dialogo ospite candidato rende visibile il tentativo sospeso, ne impedisce la chiusura durante un'azione e, dopo ritorno OAuth, richiede il consenso account esplicito tramite lo stesso `KindeInitialConsentForm` del normale candidato. `acceptKindeCandidateInitialConsent` conferma sul server UID/epoch/revisione, senza riutilizzare il consenso guest. Il comando separato di preparazione chiama `prepareKindeGuestAccountEscrowCandidate`: se il marker guest esiste lo riconvalida e non lo riscrive; altrimenti osserva nuovamente source/intento e lo persiste, poi `stageKindeGuestAccountEscrow` autentica di nuovo Kinde e crea il ciphertext separato con Web Lock. Un errore mantiene guest e copie. **Nessun cambio owner, invio D1 o purge** avviene in questo percorso. Il nuovo `KindeCandidateGuestImportProgressGate`, **lato account fitness candidato**, blocca gli editor in presenza di escrow e consente ripresa esplicita dopo crash: esamina l'import locale originale, evita bootstrap generico su journal import già presente, registra business+journal solo se non ancora importati, poi usa `runKindeGuestImportD1Candidate`. Quando un'invocazione termina con un **prefisso D1 verificato e guest intatto**, il pannello riprende automaticamente l'originale da journal/receipt, con al massimo **otto invocazioni per azione** e progresso monotono (revisioni e batch ancora necessari). Sessione cambiata, prefisso fermo/divergente, risposta ambigua o errore interrompono la catena senza nuovi invii; raggiunto il limite, resta disponibile la ripresa esplicita. Solo ACK e rilettura completa producono il messaggio di verifica D1; esso **non** autorizza cutover, attivazione fitness o purge. L'escrow rimane dopo l'esito. Il limite dei writer PWA vecchi e delle copie device resta aperto.

**Barriera logout e osservazione pre-switch (#1667, 03/12):**
`logoutActiveGuestSession` controlla la prenotazione Kinde prima
della conferma e sotto Web Lock prima di revocare la generazione;
`useGuestLogin` non la sostituisce con una nuova generazione;
`purgeGuestLocalData` blocca la distruzione anche se avviata direttamente
e nel recupero, verificando preflight/fence.
Il guard asincrono `assertNoOrphanedGuestKindeHandoff` si applica
anche quando la prenotazione non segreta è scomparsa: rilegge
l'envelope AEAD guest con la sessione attiva per individuare il
marker ancora persistito e nega nuove generazioni su ciphertext
non revocato dopo un passaggio interrotto. Nessun dato di un'altra
identità viene adottato o eliminato per compensare l'errore.
Sono preservati la semantica di errore quando Web Locks mancano
e il relativo test.
`inspectKindeGuestOwnerSwitchPreflight` confronta il marker guest,
l'escrow AEAD, il digest della sorgente, sessione/consenso OAuth
e snapshot RAM del tab corrente, con ri-letture a fine verifica. La prova
di snapshot **pulito e presente** è obbligatoria; la sua assenza non
significa che la scheda sia senza modifiche. Il controllo dei ciphertext
orfani nella nuova attivazione guest è installato nel provider pubblico
Kinde-first. Il guard di prenotazione non pretende un vault già aperto prima dell'attivazione.
Il nuovo comando di verifica nel dialogo candidato è **read-only
rispetto ai dati business e D1**. La capacità di vault può richiedere
la riconciliazione dei metadati device già persistiti. Un PASS
di questa osservazione non autorizza il flag guest=false, commit,
purge, merge o GO; le schede vecchie e la protezione del passaggio
tra owner restano aperte.

**Boundary candidati post-verifica copie (#1667, 03/12):**
`selectKindeGuestAccountModeCandidate` ripete il preflight e, entro il
guest Web Lock, rilegge l'originale AEAD, l'escrow account, il witness
Kinde e l'intento `register`, con blocco se c'è già un envelope
business account locale; ricontrolla prenotazione e snapshot RAM dopo
l'ultima attesa asincrona IDB/AEAD, senza altre attese prima del pivot.
Un edit o intento cambiato durante tale attesa blocca il passaggio senza
resettare lo store. Questo non prova atomicità con schede obsolete.
Cambia soltanto il flag guest a `false`,
preservando archivio originale, DEK e prenotazione. Il risultato
`reloadRequired:true` obbliga il successivo bootstrap a ristabilire
identity/owner e account escrow, non rappresenta D1 ACK.
Solo la UI candidata isolata `KindeCandidateGuestTransitionGate`
può invocarlo dopo la verifica delle copie, tramite un pulsante
esplicito. La UI pubblica continua a rifiutare il trasferimento. `reopenOriginalKindeGuestViewCandidate` consente di
preparare in sola lettura un ritorno **offline** all'originaria
generazione guest se marker AEAD, intento e chiave originali sono
autentici e non revocati; mai nuova generazione, mai annullamento
implicito della prenotazione, recovery di Stato UI solo dopo reload.
Su fallimento prima della verifica, inclusa una lettura storage fallita
durante la cattura della sessione subito dopo il pivot, tenta di tornare
a `guest=false`, conservando i ciphertext; un fallimento anche del
rollback resta un errore esplicito, non un recupero riuscito. Il ritorno offline ricontrolla modalità, intento, generazione,
revoche e cancellazioni dopo le attese; prima di azzerare lo store esige
ancora RAM vuota, senza scartare dati sopraggiunti durante l'autenticazione. Il pannello account candidato mostra questa sola
ripresa quando non è attivo il flusso D1 account e impone un reload
al termine; non riapre editor guest. Il gate D1 account blocca anche
ciphertext guest orfano quando mancano sia prenotazione sia escrow.
Le schede vecchie restano una fonte di scritture tardive che sospende
l'import; il flusso integrato tra le due UI e il readback D1
Production non sono ancora stati esercitati. La nuova osservazione `inspectKindeGuestOwnerSwitchPreflight`
pretende in aggiunta equivalenza business AEAD **esatta** e che
base/stato RAM siano uguali prima e dopo le attese server.

**PWA reactivation / recovery gate (#1667):** dialogo guest-only, recupero
offline dell'originale e pannello account D1 invalidano i risultati UI su
`focus`, `pageshow`, `storage` e `visibilitychange`; `pagehide` revoca le
operazioni in corso. Questi eventi non sono una prova atomica di assenza di
writer nella scheda vecchia. Lo stato locale cifrato, il journal e un nuovo
readback D1 restano le sole evidenze dell'eventuale importazione completa.

**Contratto SQL di ammissione guest:** il `kinde_guest_registration_bindings` in D1 applicativa associa
immutabilmente `uid` e digest `new-principal-guest:v2`. Una transazione
`D1DatabaseSession.batch` con FK differita inserisce prima questa
ammissione solo quando il principal non esiste, poi il principal con lo
stesso digest; errori e conflitti annullano entrambe le scritture. Un
callback OAuth successivo, verificato con PKCE e identità Kinde fresca,
può completare il login SOLO se UID, hash salvato nel tentativo, stato
`active` e `auth_epoch=1` coincidono con l'ammissione già persistita.
Nessun browser-provided uid, login su account preesistente o secondo
intento è accettato. Il percorso normativo `issueVerifiedSession`
rimane separato dall'ammissione e conserva l'ACK reale D1.
Il testimone uid/hash rimane immutabile mentre lo stato è `active`
o `disabled`, ma un trigger sullo stato terminale `deleted` elimina
il digest pseudonimo insieme alla cancellazione definitiva dell'account;
questa pulizia non conferisce accesso né riabilita login o guest.

La migration 0023 è già applicata; non rieseguirla. Il ledger/schema corrente è nel gate release e nella guida operativa. Nel percorso corrente il caso del callback che ha emesso la **sessione** ma i
cui cookie sono andati perduti è gestito con una nuova verifica OIDC/PKCE e
rotazione atomica della sola sessione guest ancora attiva, vincolata al
medesimo owner, epoch e intento immutabile. I vecchi cookie vengono invalidati.
La protezione contro la perdita dei cookie è verificata con fixture SQLite sintetiche, **non** con una prova live del callback interrotto su Production. Rimangono da attestare il recupero su browser/provider, continuità PWA e Safari fisico. Il guest resta conservato.

Il collegamento pubblico guest→Kinde richiede: barriera durevole al vero boundary di commit guest (comprese seconde schede), stato riavviabile dopo refresh/offline/crash, progressi confermati soltanto da ricevute D1 autentiche, readback dell'intero inventario prima del successo. Un semplice overlay che nasconde gli editor non impedisce commit concorrenti e non è una misura di integrità. Nessuna cancellazione automatica guest. Il collaudo pubblico non distruttivo già autorizzato usa dati fittizi dopo preflight tecnico; mantenere i permessi specifici per ogni operazione protetta. Non ripetere il cutover.

**SEC-3 integrato nel percorso fitness:** `/v1/consent/reaccept` richiede sessione verificata, CSRF, ammissione e terminale pari esatto. La risposta `reauthentication-required` invalida la vecchia sessione; non è una prova active. Lo status con nuova autenticazione riconcilia il witness indipendente, sotto lo stesso pin e con ammissione corrente. Le generazioni dispari successive possono essere revocate anche prima della promozione del witness (solo blocked). Il client candidato presenta una nuova accettazione esplicita, reautentica dopo il commit (refresh identity, nessun replay) e richiede preparazione esplicita del dispositivo prima di montare il nuovo fitness. Il marker della generazione successiva è pubblicato sotto il lock archivio soltanto dopo purge verificato, prima di rimuovere il marker di revoca. Il vecchio realm non può tornare scrivibile; un errore mantiene il blocco e permette ripresa esplicita. Il selettore pubblico fitness non sostituisce le prove di nuova generazione.
