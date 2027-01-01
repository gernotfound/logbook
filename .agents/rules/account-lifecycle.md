# Ciclo account, Auth e guest — TheLogBook

**Quando leggere:** email verificata, accesso guest→account, sessioni, account deletion, logout e purge.

**Non inferire:** Auth assente, timeout o tombstone scaduto non provano cancellazione completa né autorizzano purge locale.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

Per il lavoro e il perimetro correnti usare la [guida operativa](../../docs/operations/current-guide.md); i readback datati restano nella cronologia Git.

## Percorsi specialistici (lettura selettiva)

| Attività | Contratto pertinente |
|---|---|
| Cancellazione account/inattività Kinde, lease D1, pin recovery, Kinde-last | [CF-06 account erasure](account-cf06-erasure.md) |
| Integrazioni React/Kinde, UI e journal candidati CF-03/04/05 | [Integrazioni Kinde candidate](account-kinde-candidate.md) |

Leggere soltanto il contratto del percorso interessato, inclusi i suoi failure path. Il purge locale condiviso è descritto qui; l'erasure account è in CF-06.

## Target Kinde selezionato — contratto corrente

**Mappa dei contratti (baseline pubblica fitness dal 12/12/2026; non prova del tenant):**

| Operazione | Confine applicativo | Contratto e verifiche residue |
|---|---|---|
| Login e nuova registrazione | Due avvii hosted Kinde distinti (`/api/auth/kinde/start` e `/api/auth/kinde/register`), callback con PKCE/state/nonce e sessione D1 dopo prova OIDC verificata. Più schede condividono il cookie OAuth del browser: solo il tentativo più recente che conclude può pubblicare i cookie di sessione; una risposta tardiva di un tentativo precedente torna all’app senza sostituire la sessione valida. Il callback browser fallito restituisce HTML autonomo non cacheabile, con ritorno all’app; i client macchina conservano l’errore HTTP/JSON. La tabella `auth_oauth_publications` (0033) è nel repository e non è applicata in Production finché manca il GO di migrazione. | Minimo 15 caratteri via workflow Kinde, verifica/reset email e Google richiedono anche test/configurazione live del tenant; non sono attestati dalla sola presenza del codice. |
| Sessione e logout | Cookie di sessione `__Host-` HttpOnly e CSRF separato, scadenza fissa a 7 giorni (tetto assoluto 30); `useKindeAccountSession.logout()` revoca **solo la sessione applicativa corrente** con readback e poi elimina la copia dell'account da questo dispositivo ([Uscita volontaria](#uscita-volontaria-dallaccount)). | Non è logout SSO Kinde, revoca globale di tutti i dispositivi né prova di consenso o disponibilità del fitness. |
| Accesso su invito (PO 23/12/2026) | Il codice serve solo per creare un account: registrazione e passaggio ospite→account. Login e modalità ospite sono liberi. Dopo un rifiuto `non-associato`, senza un nuovo codice "Accedi" usa `/start?account=other`, che non porta una destinazione. Ogni `/start` usa `prompt=login`: Kinde conserva una propria sessione nel browser anche dopo l'uscita da TheLogBook e senza `prompt` farebbe rientrare senza credenziali. `/register` richiede il cookie `__Host-logbook_invite`; `/start` no. Il callback ammette senza codice solo un account già collegato a un invito; crea il principal solo nello stesso batch D1 che collega un codice libero (uno per account). Codici non collegati revocabili; collegati, consumati anche dopo la cancellazione. | Il flag locale evita di richiedere il codice sullo stesso dispositivo e non autorizza nulla sul server. |
| Ospite locale | `GuestOnlyAuthProvider` mantiene guest, archivio cifrato e generazione indipendenti dall'identità Kinde; in modalità identity l'ingresso account blocca un archivio ospite presente; in fitness propone il trasferimento protetto. | Nessun passaggio automatico di dati, consenso o owner dal guest all'account. |
| Guest→account | Montato in modalità fitness; non disponibile in modalità identity. | Il trasferimento guest offre soltanto **nuova registrazione**: il primo callback ammette un principal TheLogBook nuovo, mentre un callback OIDC successivo con **lo stesso intento guest immutabile** può riprendere un'ammissione già committata prima della sessione/cookie. Login verso un account preesistente estraneo all'intento, un nuovo digest o il riuso di una sessione scaduta/revocata esplicitamente sono rifiutati; con 0027 una sessione guest sostituita da login può ruotare solo con una nuova prova OIDC dello stesso intento. Un trasferimento interrotto si riprende invece con un accesso ordinario allo stesso account ([sotto](#evidenze-e-fonti)). I test sintetici non attestano un collaudo Kinde/D1 reale. Handoff, escrow, consenso account autonomo, journal, ACK e readback preservano il guest fino alla prova completa; dopo receipt e rilettura verificata si ritira soltanto la copia già trasferita, senza cancellare su fallimento, incertezza o sorgente divergente. |
| Concorrenza e recupero | Cambi sessione e guest generation invalidano i guard pertinenti; lo stesso UID dopo A→B→A non ristabilisce una sessione precedente. | Il percorso fitness richiede fence anche nel commit IndexedDB, recupero di crash/risposte perse, seconde schede e PWA vecchie: un readback riuscito da solo non prova l'intero trasferimento; il ritiro della copia ospite richiede anche la verifica dell'app sulla sorgente trasferita. |
| Cancellazione account e inattività | Percorso e runner configurati; il login da solo non avvia né prova una cancellazione. Stato: [runbook CF-06](../../docs/operations/cf06-deletion-receipt-and-reconciliation.md). | CF-06 richiede deny/Recovery, job riprendibile, erasure verificata e **Kinde per ultima**; `accepted`, `processing` o un timeout non sono `complete`. La soglia di inattività a 12 mesi è scelta prodotto, non prova del cron live. |
| Fresh start | Nessuna migrazione di utenti, UID, credenziali, chiavi o dati salute pre-lancio. | Il guest locale corrente e i nuovi formati supportati restano da proteggere; non introdurre bridge/backfill né rimuovere i guard di dati reali ancora presenti. |

Le colonne descrivono contratti distinti, **non** uno stato uniforme di collaudo. L'accettazione fitness, il tenant Kinde e la cancellazione Production richiedono le prove residue indicate nella [guida operativa](../../docs/operations/current-guide.md#lavori-ancora-aperti) e verifiche separate dei provider.

**Contratto 0027 (ledger e trigger attestati il 14/12):** una sola sessione applicativa non revocata per account. Ogni login riuscito sostituisce atomicamente quella precedente; non modifica epoch, consenso o chiavi. Il dispositivo precedente perde accesso cloud alla revoca e torna al login quando osserva la perdita trusted della sessione; la disconnessione non è prova di revoca. Conservare journal/bozze cifrati per la riautenticazione, senza replay dopo revoca sanitaria.  Il [writer P4 pubblico](account-online-sync.md) non richiede registrazioni replica. Logout di una sessione obsoleta non revoca quella corrente. Se il nuovo login vince fra il gate logout e la write, il readback di sostituzione non vale come ACK di logout. Il logout ordinario non emette cancellazioni Set-Cookie dei nomi condivisi, neppure dopo commit riuscito: una risposta tardiva potrebbe cancellare i cookie di un nuovo login. Le credenziali revocate non autorizzano più il server e scadono normalmente o vengono sostituite. Dopo ACK e 401 identità sul medesimo witness, il client conserva un solo digest locale del CSRF terminato (mai il token) per invalidare le altre schede e consentire soltanto l'ingresso guest esplicito quando non può osservare il server. Il digest non dimostra lo stato remoto, non autorizza fitness e non modifica il consenso. Solo un diniego dell'identità verificato sotto lo stesso witness porta al login, non il solo 401 di una route dati. Più schede con lo stesso cookie restano ammesse. L'account online-only è una decisione separata: [storage e sync](storage-and-sync.md#offline-e-riconnessione).

Kinde è il provider di identità. Il frontend monta GuestOnlyAuthProvider e l'ingresso Kinde secondo il selettore versionato. Nessun dato/credenziale/UID pre-lancio viene migrato. Il backend Worker verifica token Kinde con RS256/JWKS, `iss` e `aud` esatti, `azp` per il solo client autorizzato e scadenze brevi; un token valido **non** costituisce da solo prova di email verificata, consenso salute, o autorizzazione D1. L'identità Kinde (`iss` + `sub`) deve essere associata all'owner interno senza collisioni e verificata tramite flusso trusted prima che `session-issuer.mjs` crei una sessione. Nessun endpoint pubblico può emettere sessioni con UID forniti dal chiamante. Il provisioner interno `cloudflare/auth/kinde-principal-provisioner.mjs`, tramite `kinde-owner-id.mjs`, deriva un owner ID `k_` dal digest SHA-256 separato per dominio di `issuer + subject` **solo dopo** verifica OIDC con email verificata e nonce dal callback trusted. Il primo insert in D1 è idempotente e una read primaria valida lo stato; login successivi non riattivano owner disabled/deleted e non reimpostano `auth_epoch`. La derivazione non è una chiave cifrante né una prova di sessione. Il candidato HTTP `kinde-oauth-flow.mjs` già consuma state e PKCE monouso, verifica nonce e token firmati e crea la sessione D1; il Worker HTTP Kinde privato è collegato al gateway frontend OAuth/sessione; le route D1 fitness passano dal distinto confine v2 quando la modalità lo consente. Le prove manuali registrate in CF-03 il 27/11 comprendono registrazione email/password e verifica email confermata dal proprietario, reset password con successivo login, Google, logout della sessione applicativa e rientro SSO. Sono anteriori al fresh start del 29/11: non provano la registrazione su quella nuova baseline, il blocco delle email non verificate, la policy password minima, la revoca su altri dispositivi o il logout SSO. Cambio email, lifecycle completo e collaudo su dispositivi reali restano aperti. Nel protocollo CF-05/06, revoca ed erasure aggiornano il fence applicativo D1 per negare l'accesso anche con token Kinde ancora validi. Login, reset, signup e cambio password devono rispettare minimo 15 caratteri tramite workflow `NewPasswordProvided`, collaudato anche dopo reset. Google, emailVerified, guest→account, Safari/PWA, anti-replay, multi-tab/device e cancellazione account sono gate.

Il candidato `acceptKindeCandidateInitialConsent()` raccoglie la decisione esplicita
(maggiore età, Termini e dati salute), invia solo il formato Server-D1 corrente
e richiede una successiva lettura autorevole di sessione e consenso con UID,
epoca e versioni legali esatte. Errori 409/503 o risposta persa non autorizzano
un retry automatico: si verifica lo stato primario senza considerare un 200
come consenso già provato. Consente la scelta esplicita anche mentre il guest
ha un archivio da migrare, ma non ne assume mai proprietà e non lo cancella.
Il componente è montato nella modalità fitness corrente, subordinato alla sessione e ai guard di consenso; non è una prova di collaudo reale.

Il candidato browser `revokeKindeCandidateSession()` chiede al backend solo la revoca
della **sessione D1 corrente** con cookie host-only e token CSRF letto dal cookie
non-HttpOnly; non effettua logout SSO Kinde, purge IndexedDB, migrazione guest
o navigazione: il purge è un passo successivo del chiamante. La risposta HTTP 200 `signed-out` non basta da sola: serve
un nuovo status HTTP 401 con payload `unauthorized` validato. Se rete,
sessione, CSRF o generazione UI cambiano durante l'operazione, il client
mantiene la condizione indeterminata e il chiamante non può liberare il vault
o scartare il journal sulla sola promessa di logout. Il logout applicativo Kinde è **già invocato** dal percorso montato tramite `useKindeAccountSession`: non effettua logout SSO Kinde, revoca globale
o accesso fitness.

### Uscita volontaria dall'account

**MUST (PO 28/12/2026):** «Esci» elimina dal dispositivo archivio, bozze, copie di trasferimento e chiave dell'account che esce. Una sostituzione verificata autorizza soltanto la rimozione della copia di allenamento descritta nel [contratto delle bozze](device-drafts.md#sessione-di-allenamento-dellaccount-anche-senza-rete). Il purge dell’intero archivio richiede il gesto di uscita o l’autorizzazione distinta prevista per revoca e cancellazione.

- **Ordine:** `kindeSignOut.ts` registra la richiesta (`kindeSignOutRequest.ts`: UID e nonce, sotto Web Lock), revoca la sessione sul server, poi esegue il purge owner-scoped. Senza conferma della revoca la copia resta: il cookie permetterebbe ancora di rientrare.
- **Risposta persa, crash, altra scheda:** la richiesta resta sul dispositivo. La verifica di sessione successiva la osserva **prima** di chiedere chi è connesso: se l'account non è più connesso completa il purge; se lo è ancora, l'uscita non è avvenuta e la richiesta si annulla senza eliminare. Un purge già iniziato si completa comunque.
- **Cosa si perderebbe:** prima di uscire `confirmKindeSignOut.ts` controlla seduta sul dispositivo, bozze e salvataggi in attesa. Chiede conferma solo se ce ne sono; una copia illeggibile conta come non salvata. Dopo aver bloccato nuove scritture, il purge confronta il digest della copia con quello approvato. Le modifiche sopraggiunte restano sul dispositivo e si riaprono al successivo accesso dello stesso account. Con un trasferimento ospite→account non concluso si può uscire, ma le copie restano: sono l'unica prova del trasferimento.
- **Restano** soltanto fence, generazione del consenso e revoca in attesa di conferma, senza dati del diario: perciò il purge usa lo scope `health`. Ospite e altri account non sono toccati.

Kinde è responsabile delle email Auth; non sono previsti fornitori transazionali separati nel nuovo percorso. Per **cancellazione account** prima completare e provare revoca e cancellazione D1/chiavi, poi eliminare identità Kinde con ricevuta autorevole, senza dichiarare `complete` su timeout o errore. La revoca del solo consenso sanitario non elimina necessariamente l'identità Kinde.

## Perimetro e contratti collegati

**MUST:** applicare il fresh start definito in `AGENTS.md`. Non è necessario recuperare account o backup pre-lancio e non si introducono nuovi percorsi per importare o migrare chiavi ownerless. Il purge di ogni account deve agire solo sull'archivio owner-scoped e sui marker tecnici/Auth con proprietà verificabile; i vecchi nomi business/IndexedDB globali non sono letti, attribuiti o cancellati. Restano obbligatori Web Locks e fence, verifica del journal, consenso, cancellazione server-complete, recupero da crash e protezione dei dati **della baseline corrente**. Nessun reset automatico di provider o storage di altri account.

Leggere [Consenso salute](health-consent.md) per primo consenso, offline, revoca/riaccettazione, export diritti e cancellazione dei soli dati; [Portabilità](backup-and-portability.md) per backup/import/CSV. Non assimilare questi percorsi alla cancellazione dell'account.

## Purge locale: contratto condiviso

La fine di una sessione non comporta da sola il purge: lo autorizzano l'[uscita volontaria](#uscita-volontaria-dallaccount), con le proprie verifiche, la revoca e la cancellazione. Un altro percorso che autorizza la pulizia dell'archivio deve verificare il journal IndexedDB durevole, non il solo stato in memoria. Sotto Web Lock owner-scoped consolidare le bozze, verificare consenso, pending e integrità del journal, e persistere il fence prima della cancellazione; revisioni malformate, decisioni di consenso pendenti o journal di altra generazione bloccano il purge ordinario. La scelta esplicitamente distruttiva di scartare pending non aggira gli altri gate. Se un'operazione fallisce prima di cancellare, revocare soltanto la propria nuova fence secondo il contratto del chiamante; una cancellazione incompleta conserva il fence per il recovery. Non dichiarare riuscita una pulizia parziale; la ricevuta server si rimuove soltanto dopo tutte le altre rimozioni locali riuscite.

**MUST:** finalizzazione e recovery del purge, anche con fence già presente, ricontrollano sotto lock identità corrente, marker owner e nuova generazione guest prima di rimuovere chiavi condivise; ripetere il guard dopo ogni await pertinente. Un cambio di identità preserva il fence e blocca ulteriori rimozioni. Il server `complete` non sostituisce la barriera locale. Non attribuire, leggere o purgare namespace globali pre-lancio; non toccare altri owner né la cache del Service Worker.

**MUST:** eliminare e verificare envelope IndexedDB, copie device-critical e mirror prima di rimuovere la wrapping key. L'inventario delle chiavi localStorage rileva indici mancanti/duplicati e variazioni degli insiemi fra letture, anche di altri owner; una scansione instabile conserva la chiave e il fence. Web Locks e doppio inventario non sono CAS contro writer non cooperanti. Se manca la chiave ma esiste ciphertext, non rigenerare una chiave per sovrascriverlo: conservare le evidenze e consentire retry/recupero non distruttivo. Un purge receipt-based autorizzato può rimuovere ciphertext senza aprire il vault. La chiave nel profilo browser non implica E2EE.

Il boundary `src/lib/db/ownerLocalPurge.ts` possiede fence e cancellazione fisica; autorizzazione, prova trusted di completamento e guard della sessione appartengono ai chiamanti. Preservare i test di owner/epoch/guest generation, errori parziali e recovery. Per il server usare [CF-06](account-cf06-erasure.md).

## Aggiornamenti PWA

Il contratto completo è in [Storage e sync](storage-and-sync.md): flush, attivazione Service Worker e seconda barriera prima della navigazione. I controlli di questa regola su owner, consenso, logout e purge si applicano anche durante un update.

## Evidenze e fonti

Fonti: `src/main.tsx`, `src/contexts/GuestOnlyAuthProvider.tsx` e `src/contexts/auth/useKindeAccountSession.ts` governano l'ingresso montato; `src/lib/auth/kindeCandidate*` contiene i confini fitness (nome storico). `src/lib/db/ownerLocalPurge.ts` protegge il purge locale; il backend D1 ha contratti distinti negli specialisti CF-05/06.

I test devono attraversare questi boundary secondo [Verification hardening](verification-hardening.md), con il gate [CI](ci-verification.md). Le configurazioni live sono prove separate.


**Errore callback di accesso/registrazione:** lo scambio del code e la lettura del body token condividono una scadenza limitata. Un timeout è distinto dal fallimento di trasporto; i soli codici diagnostici a vocabolario fisso vengono esposti dopo il consumo dello state browser-bound. Mai ripetere lo stesso code, emettere una sessione su errore o inserire parametri OAuth nei contenuti, link, log o risorse della pagina di errore. Un nuovo tentativo riparte dall’ingresso dell’app senza cancellare dati locali. La riautenticazione per cancellazione conserva il contratto distinto.

**Ritorno fallito della richiesta di eliminazione:** anche `/api/auth/kinde/deletion/callback` mostra al browser una pagina leggibile. La richiesta può essere già registrata quando la risposta fallisce: la pagina non dice mai che non è partita e rimanda allo stato dell’eliminazione.

**Uscita a trasferimento ospite→account non concluso:** si riprende con un accesso ordinario (PO 28/12/2026). `transfer/status` riconosce l’account dal legame immutabile `kinde_guest_registration_bindings` (UID e digest dell’intento) con sessione corrente, CSRF ed epoca 1, non dalla riga di sessione: la sessione revocata resta tale. L’import distingue da solo ricevuta già presente (completa senza un secondo invio) e destinazione intatta (chiede «Trasferisci di nuovo»); se nel frattempo l’account ha ricevuto dati da un altro dispositivo si ferma senza unire nulla. Uscendo le copie cifrate restano e il diario ospite si riapre in sola lettura; da lì, con handoff già preparato, si riprende con il login e non con `/register`, che chiederebbe un nuovo codice. Il passaggio di modo accetta un archivio account già presente solo se appartiene a questo trasferimento; se esiste, la registrazione non è più annullabile. Chi tiene già il lock del ciclo ospite apre il vault `guest` con `unlockVaultForOwner`: `createAndMigrateVault('guest')` richiede lo stesso lock e resterebbe in attesa di sé stesso.
