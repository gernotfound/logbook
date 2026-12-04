# Cloudflare/Kinde — guida operativa

[La #1063](https://github.com/gernotfound/logbook/issues/1063) raccoglie lavori attivi, blocchi, criteri di accettazione e decisioni del product owner. [AGENTS.md](../../AGENTS.md) e i contratti specialistici governano il processo e gli invarianti.

**C4 — preparazione autorizzazione account pilota (candidato):** AuthGate dispone di un controllo privato separato che conferma soltanto un UID Kinde proveniente dalla sessione D1, tramite pin esterno e Recovery indipendente aperta alla generazione verificata. Non restituisce dati identificativi ed è irraggiungibile dal browser. I permessi sensibili sono gestiti solo nel provider dopo uno specifico GO, mai come parametro URL o flag JS. Il frontend continua a rispondere 404 per tutte le route fitness: mancano il collegamento ingress e i gate C0–C6, perciò l'esistenza di questo controllo non autorizza il collaudo sanitario.

**Finalizzazione durevole guest→account (candidato non pubblico, 04/12/2026):** dopo l'ACK D1 e una lettura AEAD integrale il pannello effettua **una nuova prova completa** sotto sessione Kinde e consenso account correnti. Soltanto `finalizeKindeGuestImportCandidate` può registrare un `guestKindeCompletion` nel vault cifrato dell'account con singolo commit IndexedDB, verificando l'escrow immutabile, la ricevuta, l'assenza di pending, il digest ciphertext guest e la stabilità del documento account. Dopo un crash il pannello rilegge la stessa prova con owner/sessione Kinde, escrow e fingerprint guest verificati; i dati account diventano accessibili **solo nel percorso fitness candidato**. Una verifica fallita resta bloccata. La copia guest e l'escrow sono conservati, senza cancellazione automatica; l'eliminazione dei dati guest e l'abilitazione del fitness pubblico necessitano ancora di procedure e autorizzazioni distinte. La prova locale attestava il readback D1 alla data del commit, non sostituisce le verifiche di consenso/sync attuali.

**Continuità del journal dopo la finalizzazione (candidato, non pubblico):** il marker storico `guestKindeImport` deve bloccare ogni nuovo journal/account edit fino alla prova `guestKindeCompletion`. Una volta finalizzato, le modifiche successive devono usare il normale percorso con ricevuta D1 autonoma, conservando invariati l'ACK originale dell'import e la copia guest; i vincoli sui prefissi incompleti non diventano vincoli perpetui sulle repliche future. Le regressioni comprendono sia la replica sintetica sia la sequenza guest→escrow→batch D1 cifrati→readback integrale→completion→primo journal account con receipt perduta e poi recuperata. Il bootstrap ordinario e il writer di hydration verificano l'import non finalizzato anche senza un drain richiesto; la transazione IndexedDB respinge una scansione che arriva dopo il marker. La UI non assume che un account sia pulito quando escrow e guest mancano, se nel vault locale resta il marker di un import già iniziato. La disponibilità di questi boundary nel codice e l'eventuale distribuzione Static Assets non costituiscono un'attivazione del fitness né attestano un trasferimento riuscito su browser e D1 reali: per il collaudo sanitario rimangono obbligatori i gate C0–C6 della #1063 e il GO distinto del proprietario.

## Come riprendere un lavoro

1. Individuare nella #1063 il risultato da ottenere, la PR o il referente, la prova mancante e l'operazione che ne dipende. Leggere su GitHub l'HEAD di `main`, la PR per numero e la run per ID. Confrontare il delta con l'ultima prova citata. Una ricerca vuota richiede una verifica diretta prima di concludere che una PR o una run manchi.
2. Seguire i chiamanti e i test della funzione interessata. Per l'ingresso pubblico partire da `src/main.tsx`, `src/contexts/auth/KindeAccountSessionProvider.tsx`, `src/App.tsx` e `cloudflare/auth-proxy.mjs`. Registrare quale proprietà copre una prova, su quale SHA e in quale ambiente. Un nuovo candidato richiede la CI prescritta sul suo SHA.
3. Per un fatto live consultare il provider competente e le sole risorse interessate. Il preflight completo prima del collaudo comprende i quattro Worker, D1 applicativa e Recovery, versioni, ledger/schema, binding, segreti per nome e tipo, route, cron, IAM, quote e configurazione Kinde/email/Google. Completare i controlli non interattivi disponibili prima di chiedere un intervento al proprietario.

## Ordine vincolante per schema D1 e Worker Auth

Il ledger remoto, non la presenza di migrazioni nel repository, certifica
lo schema disponibile prima di un deploy. Per nuovi contratti verificare
sempre il preflight e il postflight D1 applicativa e Recovery separata,
i binding e il lease exact-main, senza rieseguire migrazioni già applicate.

**Schema 0023 applicato e distribuzione #1668 verificata (04/12/2026):**
[workflow SQL #47307825335](https://github.com/gernotfound/logbook/actions/runs/47307825335)
**success** sul `main 3e31bdd4` (preflight applicativa 22/Recovery 5,
postflight applicativa 23/Recovery 5). Il readback indipendente Cloudflare
conferma la tabella `kinde_guest_registration_bindings` e i relativi
quattro trigger sulla sola D1 applicativa. La D1 Recovery rimane
`sealed/generation=1`; **non rieseguire la migrazione 0023**.

[PR #1668](https://github.com/gernotfound/logbook/pull/1668)
integrata su [`main bd3669e3`](https://github.com/gernotfound/logbook/commit/bd3669e3fb5e6b058fb9a0fd72e8275c50606ebd),
v2.909.0: CI candidata e CI main (Main Release Gate e CodeQL) superate.
Deployment automatici [API/AuthGate #47308680831](https://github.com/gernotfound/logbook/actions/runs/47308680831),
[Kinde #47308827123](https://github.com/gernotfound/logbook/actions/runs/47308827123)
e [Static Assets/smoke #47308972373](https://github.com/gernotfound/logbook/actions/runs/47308972373)
tutti riusciti, con readback delle versioni Worker attive al 100%.
L'identità e la sessione possono così recuperare un'interruzione secondo
il nuovo protocollo server-bound; **non** è un collaudo browser reale
di registrazione interrotta o cookie persi, non apre il trasferimento
fitness né autorizza cancellazioni del guest.

**Checkpoint concluso 03/12/2026:** [migrazione Production `0022` #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724)
`success`; readback D1 applicativa `22/22` con indice e colonne del
witness, Recovery `5/5 sealed/generation 1`. [PR #1655](https://github.com/gernotfound/logbook/pull/1655)
integrata in `main 1e59bbfb` (v2.897.0);
[CI main #47072131341](https://github.com/gernotfound/logbook/actions/runs/47072131341),
[API/AuthGate #47072600979](https://github.com/gernotfound/logbook/actions/runs/47072600979),
[Kinde #47072795577](https://github.com/gernotfound/logbook/actions/runs/47072795577)
e [Static Assets/smoke #47072960003](https://github.com/gernotfound/logbook/actions/runs/47072960003)
`success`. Il login **ordinario** post-schema era stato verificato
dal proprietario prima del rollout; lo smoke HTTP non costituisce un
collaudo reale del witness guest→Kinde.

**Codice integrato con PR #1660, pannello UI isolato e pubblico ancora bloccato:**
`kindeCandidateGuestTransferStart.ts` prepara la navigazione OAuth
esplicita della scheda guest con `POST` same-origin e header di intento,
verifica la risposta JSON, l'issuer HTTPS atteso e il callback dell'app,
poi ricontrolla la sorgente guest prima della navigazione. Il
recupero in `kindeCandidateGuestTransferPreflight.ts` ricostruisce
l'archivio dopo sblocco del vault guest e verifica una ricevuta
locale della scheda. Questa ricevuta può essere copiata dal browser:
non prova una scheda unica né autorizza il trasferimento;
verifica la sessione Kinde e il witness server anche prima del consenso
account e ricontrolla identità e archivio prima di restituire la sola
osservazione. Fallimenti, cambio scheda o sorgente non autorizzano
trasferimento, purge o retry automatici. La prenotazione resta per recupero/annullamento esplicito.
La UI candidata `KindeCandidateGuestTransitionGate` distingue
tentativo originale, di altra scheda e scaduto; avvio, verifica e
annullamento sono azioni esplicite. Il chiamante pubblico non passa
`candidateIssuerOrigin`, quindi `GuestKindeTransitionGate` mantiene
il blocco guest→account e non carica questo pannello.
**Step successivo solo candidato (v2.900.0):**
`kindeCandidateGuestTransferCollision.ts` rifiuta l'importazione
automatica quando l'account contiene dati business o recuperi pendenti,
senza applicare la precedenza guest del merge legacy. Il caso account
apparentemente vuoto è soltanto una constatazione in memoria, non
un consenso, un commit o una ricevuta D1. La scelta e la conservazione
di ogni eventuale conflitto richiedono ancora la transazione futura.
**Codice integrato con [PR #1665](https://github.com/gernotfound/logbook/pull/1665) (v2.903.0, main `882c948a`):** il trasferimento guest→account dispone di escrow cifrato indipendente dal guest, commit account+journal+marker atomico, preflight D1 pristine, staging durevole AEAD, sender receipt-first e ACK D1 scritto nella stessa transazione che ritira il prefisso locale. La sorgente guest e l'escrow sono conservati anche dopo la ricevuta. Questa è una capacità **candidata non montata nella UI**, non un'importazione Production osservata, né autorizza il cutover o il purge.

**Incremento CF-03 in [PR #1666](https://github.com/gernotfound/logbook/pull/1666) (v2.904.0):** aggiunge il readback D1 ADK completo dopo ACK e la prova indipendente del prefisso parziale, ricostruita dall'escrow AEAD e dal journal originale. La verifica confronta documenti business, metadati causali per writer, revisione, inventario D1, baseline e continuità del suffisso; distingue una sorgente guest modificata da una copia account già autenticata.

**Trasferimento multi-batch, disponibile solo nell'interfaccia candidata isolata, non nel pubblico:** il preflight e lo staging standard restano fail-closed con `multi-batch-required` oltre otto documenti; solo un chiamante candidato esplicito può richiedere lo staging del primo prefisso dopo il controllo completo D1 pristine. Dopo ciascun ACK hash-bound, `stageNextKindeGuestImportD1Batch` ricontrolla l'intero prefisso ADK, revisione/consenso/replica D1, escrow e journal; il sender riusa il ciphertext originario ed esegue receipt-first prima di un nuovo commit. `acknowledgeThrough` aggiorna il testimone `revision/lastSeq` monotono nella stessa transazione IndexedDB che ritira il journal, senza riorganizzare gli allenamenti quando il business è equivalente. La revoca salute guest è una barriera indipendente dal consenso account anche a ciphertext invariato.

**Orchestrazione riavviabile candidata:** `runKindeGuestImportD1Candidate` autentica Kinde e consenso *prima* dell'apertura del vault, poi riprende lo stato persistito senza duplicare journal, nonce o batchId. Le invocazioni sono limitate a 1–16 batch, possono fermarsi a un prefisso autenticato e riprendere esplicitamente dall'intento originale. Errori ambigui e ricevute perse terminano l'invocazione conservando byte e journal; solo un nuovo readback dell'intero inventario D1 può attestare il completamento account. La [Milestone Verification #47149409836](https://github.com/gernotfound/logbook/actions/runs/47149409836) è **PASS sul candidato `aef57351`**, inclusi Canonical, CodeQL e 68 test guest→Kinde. L'esito riguarda il codice su quel commit: il merge, la CI di main, il deploy e il runtime richiedono prove separate.

**Limiti:** l'orchestratore non è montato nell'interfaccia pubblica identity-only; non congela ancora gli editor guest concorrenti con un fence durevole cross-owner, non risolve account preesistenti/conflitti e non autorizza cutover o cancellazione guest. Non esiste prova del trasferimento su D1 Production né del recupero reale multi-device/Safari/iOS. Stato integrato e distribuito: consultare la [#1063](https://github.com/gernotfound/logbook/issues/1063) e verificare main, CI e provider, senza dedurli dalla sola PR.

**Nuovo account TheLogBook — controllo server candidato PR #1667:** la prova di trasferimento della sessione cambia dominio hash a `new-principal-guest:v2`, impedendo di considerare valido un vecchio login guest-bound `guest-transfer:v1`; il controllo dell'intento sul Worker usa esclusivamente il nuovo dominio condiviso. Il Worker accetta un intento guest soltanto sull'avvio `/api/auth/kinde/register`; dopo verifica token OIDC/email, il callback può emettere una sessione legata all'intento soltanto se `INSERT ... ON CONFLICT DO NOTHING` del principal D1 restituisce esattamente **una nuova riga** sul database primario. Un account TheLogBook già presente rifiuta l'import, anche se la pagina hosted era `prompt=create` o si tenta una registrazione concorrente; il login ordinario resta distinto. Questo dimostra una nuova ammissione **TheLogBook** (non necessariamente un'identità Kinde appena creata), e non prova D1 fitness pristine, consenso o completezza del trasferimento. La prima importazione richiede ancora tutti i gate indipendenti: la presenza o integrazione del codice non dimostra l'attivazione del trasferimento pubblico. Per sapere quale Worker è effettivamente distribuito verificare la versione attiva su Cloudflare, separatamente dalla CI e dallo SHA GitHub.

**Decisioni di prodotto del 03/12/2026 — candidato in sviluppo:** il passaggio dalla modalità ospite offre esclusivamente **«Crea un account»**. Il componente UI candidato avvia solo `register`, e le preparazioni cifrate guest→account rifiutano una prenotazione `login`; questo NON certifica ancora che Kinde abbia creato un'identità nuova: `prompt=create` mostra la registrazione hosted ma può terminare autenticando un utente già presente. L'attestazione server di nuova ammissione TheLogBook è distribuita con #1668, ma non collaudata su una registrazione Kinde reale: restano obbligatorie verifica di account D1 e archivio locale senza business né storia causale, consenso account distinto, e fence guest con copertura completa. L'accesso a account preesistenti fuori dal passaggio guest rimane invariato. Un risultato ambiguo blocca l'import senza perdita del guest.

**Fase di blocco IndexedDB candidata (PR #1667):** quando `guestKindeHandoff` è già nell'envelope cifrato, il gateway unico `updateArchiveRecord('guest')` rifiuta transazionalmente modifiche business e metadati da qualunque scheda che utilizzi quel gateway. Una scrittura concorrente precedente al marker invalida invece la prova dell'escrow; il ritiro esplicito del marker, dopo l'assenza dell'escrow account, riabilita le modifiche guest. La revoca del consenso guest resta indipendente. **Integrazione con le bozze nel candidato:** la prenotazione condivisa, conservata prima dell'OAuth, nega anche le nuove scritture/cancellazioni `deviceStorage` dell'ospite; il controllo stretto della sorgente e del digest rifiuta copie device-only già presenti, senza adottarle o eliminarle. Annullare la prenotazione non riapre gli editor se l'handoff cifrato non è stato prima ritirato. **Limite:** il marker `localStorage` è deny-only e non ha CAS atomico né protegge una vecchia scheda; UI/RAM e validazione del cutover restano incomplete. Non autorizza cutover/purge e non si deve mostrare come trasferimento completo.

**Ordine del recupero guest:** (1) bloccare nuovi invii e salvaguardare ciphertext e journal; (2) se esiste un escrow account, ritirarlo soltanto esplicitamente con prova del relativo owner e readback; (3) ritirare il marker cifrato guest verificando che i dati business siano invariati; (4) annullare la prenotazione condivisa, ripristinando i salvataggi sincroni. Se una fase è ambigua, preservare tutte le copie e offrire diagnostica, non forzare un clear `localStorage`. Le bozze preesistenti (timer, workout, editor, draft) devono essere consolidate o recuperate prima di aprire un nuovo import: l'app non può affermare che siano state copiate da un semplice snapshot UserData.

**Annullamento esplicito candidato (#1667, 03/12):** `cancelKindeGuestTransferSafely()` legge il marker guest autenticato e, quando già preparato, controlla prima la presenza del ciphertext escrow account. Se è **assente**, può ritirare il marker guest e la prenotazione senza inventare un consenso account non ancora raccolto; il ritiro del marker ricontrolla l'assenza dell'escrow sotto Web Lock. Se il ciphertext è **presente**, occorrono sessione e consenso account trusted per ritirarlo, prima del marker IndexedDB e della prenotazione. Errori o copie non verificabili bloccano senza scartare dati. Dopo un'interruzione è possibile riprendere dall'ultimo stadio durevole; se il business account è già stato importato localmente, l'annullamento è vietato e rimangono entrambe le copie. Il commit del business account ora riconvalida l'escrow sotto lo stesso Web Lock usato per il suo ritiro, impedendo una cancellazione concorrente prima della scrittura del testimone causale. Il dialogo **ospite candidato e non pubblico** propone solo la nuova registrazione, verifica il ritorno OAuth, raccoglie tre consensi account espliciti e indipendenti (età, Termini e salute) con il medesimo form dell'account e prepara l'escrow cifrato senza cambio owner. `prepareKindeGuestAccountEscrowCandidate` riusa il marker guest esistente dopo crash, rifiuta prenotazioni scadute/altre schede e ricontrolla il witness con Kinde prima dell'escrow. Non trasferisce business su D1 né elimina il guest; nessuna delle due UI è montata nel percorso pubblico. Separatamente, nel percorso **account fitness candidato**, `KindeCandidateGuestImportProgressGate` riconosce il ciphertext escrow, impedisce di aprire gli editor e offre una ripresa esplicita: bootstrap D1 solo se non esiste ancora `guestKindeImport`, commit locale business+journal e `runKindeGuestImportD1Candidate`. I messaggi di avanzamento distinguono batch preparati, ricevute ACK, prefissi riletti e readback **integrale**; quando la lettura conferma un prefisso D1 integro, la schermata candidata prosegue automaticamente fino a un massimo di **otto invocazioni** per clic, verificando che revisione e batch residui progrediscano. Il limite evita loop illimitati e lascia disponibile la ripresa esplicita, mentre sessioni cambiate, fonte divergente e risposte ambigue fermano immediatamente la catena. Una risposta parziale o ambigua non è completamento. Nemmeno il readback completo sblocca il fitness o elimina il guest. Una vecchia scheda e le bozze RAM non sono ancora coperte da un freeze atomico generale. Non eseguire un annullamento forzato se account, consenso o ciphertext non sono verificabili.

**Schermate preparatorie guest e account presenti soltanto nel candidato non pubblico; cutover ancora aperto:** il dialogo guest può preparare una copia cifrata owner-scoped dopo consenso indipendente, ma manca ancora il passaggio di owner riavviabile dopo crash e la continuità UX tra le sessioni. La schermata account copre oggi soltanto l'escrow già predisposto sotto l'owner account; disabilita gli editor e non confonde avanzamento UI con conferme D1. L'overlay da solo non blocca un'altra scheda: la UI dovrà dipendere da un fence guest durevole nel boundary di scrittura, sopravvivere a crash/offline e distinguere *in corso*, *recupero necessario* e *completato dopo D1 ACK + readback completo*. Mai dichiarare trasferimento concluso prima del controllo dei dati né eliminare automaticamente l'ospite. L'owner eseguirà i collaudi guidati su PC/Chrome con console dopo i gate C0–C5 e il GO C6 necessario per la prima prova sanitaria reale.

**Verifiche aggiunte nel candidato #1667 (solo branch, non pubblico):** il normale logout ospite controlla la prenotazione prima della conferma e di nuovo sotto il Web Lock prima della revoca, mentre una nuova attivazione guest non sostituisce la generazione prenotata. Anche il purge guest diretto o ripreso rifiuta prenotazioni presenti nelle fasi preflight/fence. `inspectKindeGuestOwnerSwitchPreflight` ricontrolla sessione/consenso trusted, witness OAuth, marker e copia account AEAD, digest guest, stato RAM del tab e prenotazione in un secondo passaggio; richiede una prova positiva di snapshot locale pulito, non considera lo snapshot mancante equivalente a una scheda senza modifiche; il pulsante candidato **Verifica le due copie cifrate** riferisce soltanto l'osservazione temporanea, non modifica owner, flag guest o D1. Il vecchio codice in altre schede, le modifiche RAM non osservabili e la continuità UX fra owner restano rischi da risolvere prima del cutover. Il nuovo guard `assertNoOrphanedGuestKindeHandoff` verifica anche il marker cifrato nell'archivio guest quando la prenotazione non segreta è stata rimossa: i percorsi logout/nuova sessione/purge non assumono che l'assenza del solo intento significhi archivio vuoto. Se l'owner guest non è più attivo, la presenza di ciphertext non revocato sospende l'eventuale nuova attivazione. Nessun permesso di purge deriva dall'esito.

**Incremento candidato con UI isolata, non disponibile nel pubblico (#1667, 03/12):** `inspectKindeGuestOwnerSwitchPreflight` confronta ora anche i **dati business precisi** della sorgente guest AEAD con l'escrow account AEAD e il testimone RAM pulito prima/dopo le richieste Kinde: una copia cifrata valida ma divergente non è trasferibile. `selectKindeGuestAccountModeCandidate` può selezionare la modalità account solamente dopo ulteriore attestazione del server e riprova escrow/intento/digest/assenza di account locale sotto lo stesso lock del guest. La sola operazione di cambio è `logbook_is_guest=false`, senza purge, revoca, nuova identità, scritture D1 o attribuzione di consenso. Il risultato dichiara `reloadRequired:true`; nessuna schermata pubblica lo invoca. `reopenOriginalKindeGuestViewCandidate` (ripresa dall'account, persino offline) riattiva esclusivamente la **generazione ospite originale** dopo verifica cifrata; mantiene l'intento e il marker per bloccare edit e copie device. Una ripresa fallita ripristina il flag precedente, senza eliminare dati. Il risultato indica **reload necessario** per reidratare lo stato UI. Test sintetici coprono collisione account, ciphertext divergente, modifiche RAM, cambio dopo Kinde, crash e ritorno offline, prenotazione assente e guest corrotto. **Non è ancora un trasferimento pubblico completo**: la schermata candidata ospite consente ora, solo dopo scelta esplicita, il passaggio account verificato e il reload obbligatorio; il componente candidato account mostra un recupero offline della stessa copia guest se Kinde non è disponibile, senza nuove scritture guest. La schermata D1 candidata blocca gli editor anche se restano ciphertext guest orfani senza intento. La continuità integrata fra tutti i provider e la prova D1 Production, Safari fisico e writer di vecchie schede non sono ancora dimostrate. Nessun recupero autorizza modifiche al guest ancora congelato.

**Audit del candidato #1667 (04/12/2026, solo codice non pubblico):** le tre schermate candidate invalidano verifiche e invii in corso ai cambi di scheda, focus, visibility e ripristino pagina. Il freeze IndexedDB opera soltanto per schede con codice aggiornato; una vecchia PWA ancora in memoria può scrivere e invalidare il digest originale. Il confronto del ciphertext prima/dopo l'invio è un controllo di coerenza, **non** una barriera universale contro vecchi writer. Serve una prova negativa multitab/versioni miste al boundary di salvataggio, con eventuale blocco durevole della generazione prima del cutover.

**PR #1668 integrata — registrazione Kinde interrompibile (04/12, runtime privato distribuito):** la migration D1 applicativa `0023_guest_registration_recovery.sql` aggiunge una prova persistente e immutabile `uid ↔ digest intento guest`. In un unico `D1DatabaseSession.batch` il Worker inserisce prima la prova se il principal non esiste, poi il nuovo principal con FK differita, imponendo un commit o rollback comune. Una successiva autenticazione OIDC *fresca* riprende la stessa registrazione esclusivamente se UID, digest, stato attivo ed epoch originale coincidono; account preesistenti o altri intenti restano esclusi. La vecchia 0022 rimane immutabile e il controllo del nuovo schema è pin-nato con verifica del ledger D1 22→23 e Recovery invariata. Il digest associato all'account non è eliminabile durante una revoca o una disabilitazione; viene cancellato automaticamente quando il principal raggiunge lo stato terminale `deleted`.

**Gate D1 0023 — COMPLETATO:** la migration SQL è stata applicata con
preflight 22/5 e postflight 23/5 verificati dal workflow manuale #47307825335.
Il codice Worker #1668 è integrato in `main bd3669e3` e distribuito al 100%
con la pipeline CI/Cloudflare verificata. Il retry dopo principal creato ma
prima della sessione e la rotazione dopo cookie persi sono coperti da
regressioni sintetiche; non sono stati collaudati con un'autenticazione
Kinde realmente interrotta. Una build Worker non applica SQL e il ledger
resta un contratto verificato separatamente. La UI pubblica resta
identity-only: nessuna prova fitness Production e nessun GO per i dati salute.

**Cookie/sessione persi dopo emissione:** il codice distribuito con #1668 sostituisce in modo atomico un'unica sessione guest ancora attiva solo dopo un nuovo callback OIDC Kinde e la stessa prova immutabile UID+digest registrata in D1. Il precedente cookie viene invalidato dalla rotazione di token e CSRF; nessun nuovo collegamento ad account diversi, nessuna sessione revocata/scaduta viene riaperta. La perdita dei cookie non è ancora collaudata su Cloudflare Production; fixture sintetiche testano recupero, sessione precedente invalidata, revoca e scadenza. La UI pubblica resta disabilitata.

**Gate successivo:** completare il recupero end-to-end con UI pubblica ancora disabilitata, le protezioni contro writer delle vecchie schede e i casi non osservabili, la verifica dei conflitti D1/account e un readback Cloudflare reale solo dopo C0–C5 e GO C6 per il collaudo sanitario. Nessun cleanup guest, attivazione fitness o scrittura sanitaria Production è implicito nel completamento del codice. Lo stato e la priorità operativa sono nella #1063.

## Entrare nel collaudo

Preparare e testare in A/B il candidato con il percorso sanitario pubblico chiuso, compresa l'ammissione trusted, revocabile e limitata all'owner autorizzato. Il trasferimento dei dati guest richiede scelta esplicita, consenso dell'account e conferma durevole. Guest locale, isolamento fra owner e journal restano protetti durante retry e arresto.

La #1063 definisce C0–C5 e le prove necessarie prima della prima scrittura sanitaria. Dopo il loro PASS, C6 è la decisione del PO sul solo collaudo ristretto. In C si raccolgono le prove sul percorso reale e sui dispositivi. Per la revoca usare lo scenario GO-2 del [registro di accettazione](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7353479258). Apertura pubblica, cancellazioni, modifiche a Recovery/chiavi, DNS, cron, billing e dismissioni seguono i rispettivi permessi. Entrambe le D1 sono Production. Stress, reset e restore di prova si esercitano in locale/CI con fixture sintetiche.

## Dove conservare le prove

La PR conserva diff, SHA, CI e prove del singolo intervento. Una chat coordina gli aggiornamenti della #1063 quando cambia un risultato, un blocco o una decisione. Le altre chat collegano le prove dalle proprie PR. Prima di salvare, il coordinatore rilegge la versione corrente e conserva gli aggiornamenti concorrenti. Guide e contratti cambiano quando cambia la procedura o un invariante.

| Attività | Fonte |
|---|---|
| Rilascio, readback e rollback | [Verifica CI](../../.agents/rules/ci-verification.md) e [runbook Cloudflare](cloudflare-workers-migration.md) |
| Kinde e posta | [Setup Kinde](kinde-auth-setup.md) |
| Recovery e cancellazione | [Recovery D1](cloudflare-d1-recovery.md), [rollout sui Worker](cf03-recovery-identity-rollout.md) e [CF-06](../../.agents/rules/account-cf06-erasure.md) |
| Quote e capacità | [Fattibilità Free](cf00-free-capacity.md) |
| Provenienza di una prova datata | [Checkpoint Cloudflare](cloudflare-current-state.md) e [registro servizi](external-services-register.md) |
