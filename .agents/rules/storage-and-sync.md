# Storage e sincronizzazione — TheLogBook

**Quando leggere:** IndexedDB, journal, versioni, hydration, replica, bootstrap e PWA update/reload.

**Non inferire:** stato memoria, durabilità locale, ACK cloud e recupero completo sono prove distinte.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Stato:** le integrazioni Cloudflare fitness sono parte della baseline aperta dal 12/12; il selettore e il readback del rilascio sono distinti. Lo stato di rilascio documentato è nella [guida operativa](../../docs/operations/current-guide.md); le prove datate non certificano il provider corrente.

## Percorsi Cloudflare e replica candidata

Le integrazioni Kinde/Workers/D1 (claim/retirement, receipt, cloud key, recovery e prove di consenso) sono nel [contratto di replica candidata](storage-cloudflare-candidate.md). Consultarlo quando il task attraversa il confine remoto; la sua implementazione non prova che il fitness account sia pubblico. Gli invarianti locali e causali restano qui.

## Contratti collegati

- [Archivio e cifratura](secure-storage.md): vault device, ADK cloud, ciphertext e provisioning.
- [Bozze e stato device](device-drafts.md): workout, timer, testimoni, concorrenza editor e background.
- [Ciclo account](account-lifecycle.md) e [Consenso salute](health-consent.md): identità, guest, revisioni, logout e cancellazioni.
- [Portabilità](backup-and-portability.md): backup/import/export; [Privacy tecnica](telemetry-and-privacy.md): nessun invio automatico di errori.
- [Crash consistency](crash-consistency.md), [Causal GC](causal-gc.md), [Domain Operations](domain-operations.md): specifiche di commit/ACK e protocollo.

## Stati di durabilità e relative prove

| Stato | Prova disponibile | Cosa non dimostra |
|---|---|---|
| Valore soltanto in React/Zustand | Render o edit UI | Durabilità dopo crash/reload |
| Envelope e journal in IndexedDB | Commit locale atomico autenticato | Commit remoto o ACK cloud |
| `local-pending` | Per errori di consegna/trasporto serve la prova del batch durevole e riproducibile secondo [Crash consistency](crash-consistency.md); un blocco preliminare del consenso può invece restituire lo stesso status prima di leggere l'envelope | Lo status da solo non prova l'esistenza di pending né l'assenza di una write cloud: il timeout può seguire un commit |
| Batch cloud confermato e ACK valido | Writer remoto e `acknowledgeThrough()` attestati per quel batch | Integrità di mesi non compresi nella scansione |
| `replica-fenced` / `update-required` | Integrità o versione non provata | Permesso di reinizializzare o cancellare archivi |

**MUST:** non avanzare fra questi stati sulla base di tempo trascorso, segnali UI o sola rete. La prova di commit/ACK e i failure path restano nel contratto specialistico [Crash consistency](crash-consistency.md).

## Architettura di storage

**Modello:** i livelli e i namespace locali sono distinti dalla replica Workers/D1, candidata nel [contratto dedicato](storage-cloudflare-candidate.md). La tabella non attesta il fitness pubblico.

L'architettura distingue quattro livelli di storage con ruoli diversi:

| Livello | Tecnologia | Ruolo | Dati principali |
|---|---|---|---|
| **Stato operativo** | Zustand (`useAppStore`) | Stato in memoria, single source of truth per i componenti React | Tutto `UserData`, `localWorkout`, `syncing`, `saveError`, `compatibilityStatus` |
| **Persistenza locale principale** | IndexedDB (`idb-keyval`) | Copia locale transazionale asincrona dell'envelope dati V5 | Chiave `logbook:v2:${owner}`; `v2` è namespace storage storico e NON è la versione dell'envelope |
| **Persistenza sincrona** | `localStorage` | Dati che richiedono salvataggio sincrono, preferenze e code boundary-specific | Namespace owner-scoped `logbook:v2:${owner}:*`, flag auth/guest, workout/timer e bozze |
| **Replica remota** | Workers/D1 (candidato) | Sincronizzazione cloud e condivisione cross-device | Root e shard mensili cifrati |

**MUST:** il guest si avvia e opera offline da IndexedDB e dai record device pertinenti. L'account apre e modifica il diario solo online dopo readiness trusted; la disconnessione invalida l'accesso e i testimoni di modifica, non la durabilità dei dati già sigillati.

**MUST:** la durabilità dei dati utente durante un'interruzione appartiene all'envelope IndexedDB owner-scoped. Non introdurre seconde copie persistenti non gestite dal lifecycle di logout/cancellazione.

## Browser storage boundary

`src/lib/sync/browserStorage.ts` centralizza gli errori di accesso allo storage dei boundary applicativi:

- `readBrowserValueStrict()` fallisce con `BrowserStorageError` se `localStorage` non è disponibile/leggibile;
- write/remove strict propagano l'errore.

**MUST:** gate CRITICAL (ownership, lifecycle, logout, account deletion, reload/persistenza) non devono trasformare uno storage illeggibile in “chiave assente” se questa distinzione può cambiare una decisione distruttiva o di sicurezza.

**MUST (CRITICAL, device senza vault):** in assenza di un controllo vault `active`, `readDeviceValueStrict` e `writeDeviceValue` non forniscono fallback plaintext e non possono creare, cancellare o sostituire alcuna copia: le letture rigorose del namespace vecchio e `sealed:` identificano errori di storage e byte orfani senza modificarli. Anche la mancanza di entrambi i record è un errore di vault, non un permesso a salvare in chiaro. Un errore di lettura del browser non autorizza una conclusione «assenza di dati». Le letture best-effort restano riservate a preferenze e suggerimenti non distruttivi.

**MUST (CRITICAL, guest con archivio mancante):** un marker di integrità owner-scoped valido indica che esisteva una copia guest salvata. Se la chiave envelope IndexedDB è assente, `main.tsx` deve bloccare il cold boot e `initializeLocal('guest')` deve rifiutare il nuovo seed dentro il commit transazionale, preservando vault, marker e copie superstiti. Un marker non leggibile fallisce chiuso; non è autorizzazione a considerare il guest al primo avvio. Una copia presente e valida mantiene invece il bootstrap idempotente. L'account autenticato usa il distinto percorso di recupero cloud verificato.

**MAY:** soltanto preferenze e hint non critici possono restare best-effort quando il loro contratto non influenza l'integrità dei dati business. Non sono più presenti code diagnostiche di errore; timer/workout e code specializzate conservano i rispettivi gateway strict.

## Versioni indipendenti e Schema Evolution

`src/lib/schemaEvolution.ts` è l'unica fonte eseguibile per le versioni persistite:

`CURRENT_DATA_SCHEMA`, `CURRENT_SYNC_PROTOCOL`, `CURRENT_LOCAL_ENVELOPE` e `CURRENT_BACKUP_SCHEMA` definiscono i valori e le baseline accettate. Leggerli dal file corrente prima di cambiare un formato; i namespace storage non ne rappresentano la versione.

Le quattro dimensioni NON devono essere riutilizzate come una sola versione, né incrementate per il semplice bump della versione PWA in `package.json`:

- `data schema`: shape business persistita nei documenti cifrati;
- `sync protocol`: shape e semantica di `_sync` / Vector Clock;
- `local envelope`: shape IndexedDB del journal locale;
- `backup schema`: formato file JSON esportato/importato.

Pipeline obbligatoria per dati persistiti/versionati:

```text
RAW STORAGE
→ leggi versione
→ applica solo le evoluzioni supportate in memoria
→ valida versione corrente
→ valida business schema
→ proietta / semantic merge
→ eventuale write corrente
```

**MUST:** migrazione/normalizzazione avviene PRIMA di `UserDataSchema`, `documentProjection` e semantic merge.

**MUST (archivio IndexedDB corrente):** dopo la verifica delle versioni, il parsing Zod di `data`, `baseline` e delle copie `archivedConsentJournals` non può scartare o sostituire valori business originariamente autenticati dal vault. Il confronto lossless, condiviso col boundary cloud, ammette solo le conversioni scalari reversibili comprovate. In caso contrario la lettura e ogni commit successivo falliscono senza riscrivere il ciphertext originale; un fallback Zod non dimostra l’assenza di dati.

**MUST:** i documenti mensili vengono normalizzati individualmente prima di essere composti nel `UserData`; mixed-version shards non possono essere fusi alla cieca.

**MUST:** data business e `_sync` fanno parte dello stesso stato di migrazione logico. Una futura rinomina di campo deve poter rinominare anche la causal path corrispondente.

**MUST:** le dimensioni `data schema` e `sync protocol` possono avanzare senza obbligare il bump di `local envelope` o `backup schema`. Il runtime attuale non contiene registry vuoti o trasformazioni speculative: accetta esclusivamente la baseline corrente, mantenendo distinta la validazione di ciascuna dimensione. Quando dati di una release realmente utilizzata richiederanno una migrazione, introdurre allora gli step necessari per ogni scope coinvolto (`cloud`, `local-envelope`, `backup`), senza modificare artificialmente la versione dei container non cambiati.

**MUST:** versioni future sconosciute causano fail-closed / `update-required`; è vietato fare downgrade distruttivo o riscrivere il documento come se fosse corrente.

**MUST:** `update-required` è uno stato applicativo persistente per la sessione corrente, non un semplice toast. Quando viene rilevato da un boundary cloud/local, nuove mutazioni e nuovi replay/sync vengono bloccati, i job ancora in debounce vengono chiusi senza partire e l'UI espone una barriera read-only/recoverable fino a reload/aggiornamento.

### Formati supportati e future evoluzioni

Applicare il fresh start di AGENTS. **La replica D1 non deve leggere, tradurre o backfillare dati pre-lancio né adottare vecchi UID, sessioni, KEK/ADK, revisioni di consenso o journal come dati iniziali.** Le fixture di regressione non sono sorgenti dati. Tutti i nuovi writer usano namespace owner-scoped e formati correnti; chiavi globali pre-lancio non sono sorgenti di recupero né target di purge. Non importare backup V1/V2 o migrare Protocol 1/2 ed Envelope 4: il rifiuto conserva gli originali. Recovery dopo crash, consenso e concorrenza della baseline corrente restano obbligatori.

Un documento remoto presente senza marker data/sync correnti è incompatibile; non inventare causalità. Ogni documento effettivamente toccato da semantic write porta i marker correnti, senza una scansione dedicata al solo aggiornamento dei marker.

**MUST:** introdurre una migrazione soltanto quando esiste un formato già rilasciato e supportato da preservare. Gli eventuali step N→N+1 devono essere puri, deterministici e privi di side effect, eseguiti in sequenza senza salti, e devono coprire esplicitamente tutti gli scope persistiti pertinenti. Fino ad allora versioni diverse da quelle correnti sono rifiutate senza riscrittura.

### Guest→Kinde: marker preparatorio cifrato, non ancora transazione cross-owner (CF-03)

L'Envelope V5 ora ammette l'opzionale `guestKindeHandoff` **solo**
nell'owner `guest`, con parser strict `guestKindeHandoffRecord.ts`.
Questa è un'osservazione owner-neutral dell'account di destinazione
registrata **nel solo vault guest AEAD**, non un trasferimento
di dati, una prova di consenso cloud o un batch ACK.
La revisione dell'envelope aumenta anche per la preparazione e
la lettura verifica il digest dell'intero envelope originale, inclusi i metadati di recupero, senza
interpretare revisioni uguali come prova di assenza di modifiche.
Dopo la persistenza di `guestKindeHandoff`, il gateway IndexedDB
`updateArchiveRecord('guest')` rifiuta transazionalmente modifiche
business e metadati da tutte le schede che usano il gateway corrente.
Il controllo confronta una copia originale pre-callback (non alterabile dal
writer) e permette di ritirare il marker solo al percorso di annullamento
esplicito con lo stesso intent ID e payload restante invariato. Un semplice
snapshot modificato in memoria non è un permesso di ritiro.
Dalla prenotazione, `deviceStorage` blocca anche i nuovi salvataggi
sincroni delle bozze e `dispatchDomainOperation`/`saveUserData`/`setUserData`
rifiutano gli avanzamenti ottimistici guest prima di alterare Zustand; copie device preesistenti impediscono di considerare
completa la sorgente. Questo blocco non copre le vecchie versioni della
PWA né rende `localStorage` un confronto atomico tra schede:
un'alterazione osservata invalida il digest e sospende l'import,
preservando le copie.

L'annullamento esplicito del tentativo è recuperabile nell'ordine
escrow account (se presente) → marker guest → prenotazione. Un escrow
presente richiede sessione e consenso Kinde indipendenti; se non è
ancora stato creato, il marker può essere ritirato senza inventare
un consenso account, ma la sua assenza viene ricontrollata sotto Web
Lock prima del commit. Un import già registrato nel journal account
vieta il falso rollback. Nessuna di queste operazioni autorizza purge.

La nuova barriera `assertNoPendingKindeGuestTransferForLifecycle`
rifiuta il normale **Esci** guest prima della conferma e dopo
la conferma sotto `thelogbook:guest-lifecycle`; rifiuta anche
una nuova attivazione guest sotto lo stesso lock. Il percorso
`purgeGuestLocalData` ripete il controllo nelle fasi preflight,
after-fence e assertStillSafe (incluso recupero di purge iniziato):
nessun errore può essere trasformato in revoca prima della prova.
Prima della revoca, nuova generazione o cancellazione,
`assertNoOrphanedGuestKindeHandoff` cerca anche l'envelope guest
cifrato: con sessione attiva lo apre tramite la DEK locale e
rifiuta un `guestKindeHandoff` sopravvissuto alla prenotazione;
senza guest attivo ma con ciphertext **non revocato** vieta di
generare una nuova sessione a partire dal presunto vuoto. I dati
corrotti/il vault non disponibile falliscono chiusi.
Questa protezione vale per i chiamanti e la PWA aggiornati; non
impedisce a una vecchia versione già aperta di scrivere fuori dai
nuovi boundary e non concede un cutover.

Il candidato prepara ora anche un secondo ciphertext separato,
`guestKindeAccountEscrowStorageKey(owner)`, sigillato con la DEK
dell'account dopo OAuth e consenso account trusted. Il record è
create-only, con retry idempotente e parser strict; dopo il cambio
di modalità l'account può leggerlo con verifica indipendente.
La cancellazione owner-scoped deve eliminare **anche** l'escrow
prima delle credenziali device; il provisioning non deve mintare una
nuova DEK sopra un escrow orfano non riconciliato.

Non assumere che la presenza del marker o dell'escrow basti per
trasferire business o passare automaticamente il guest a
`logbook_is_guest=false`: il vault guest non è apribile dopo il
cambio di modalità. Il candidato dispone già di escrow account, commit atomico
business+journal+testimone e orchestratore D1 con ACK e readback
integrale, e dispone anche del flusso candidato di consenso Kinde indipendente
seguito dalla preparazione esplicita guest→escrow. Il trasferimento pubblico in modalità fitness usa
`selectKindeGuestAccountModeCandidate`: attesta
di nuovo sessione, consenso, intent, envelope guest, escrow owner e RAM
sotto Web Lock, blocca account locali già presenti, preserva ciphertext
e generazione originali e scrive unicamente `logbook_is_guest=false`.
Il risultato esige reload; non monta UI account e non compie invio D1.
`reopenOriginalKindeGuestViewCandidate` riattiva solo il vecchio
guest dopo verifica AEAD, anche offline, senza inventare una nuova
generazione e senza eliminare la barriera di scrittura. Al fallimento
ripristina il flag mode; al successo serve reload prima di mostrare
business da IndexedDB. I due boundary sono collegati alla UI del trasferimento e del recupero account:
il dialogo guest richiede un'ulteriore scelta esplicita e ricarica
dopo il pivot; il recupero account propone il ritorno offline alla
copia originale soltanto fuori dal flusso D1 attivo e impone reload.
Il gate di import account ora tratta anche ciphertext guest orfani
senza prenotazione come recupero irrisolto: nessun editor account
può interpretarli come assenza di dati. Non è stato collaudato
il flusso integrato fra UI/Worker reali, né sono protette
atomicamente le vecchie schede PWA.
`inspectKindeGuestOwnerSwitchPreflight`
confronta in sola lettura il business guest AEAD **esatto** con
escrow account AEAD, snapshot RAM e relativa base pulita, oltre a
consenso Kinde indipendente, witness, digest e prenotazione, prima
e dopo le richieste server; una copia AEAD autentica con business
divergente non passa e il testimone RAM mancante fallisce chiuso,
non può essere considerata verificata. Il risultato **non** è un token di commit, non prova l'assenza
di writer obsoleti e non cambia `logbook_is_guest`.
La schermata account preserva l'escrow e blocca il fitness fino al marker di finalizzazione durevole verificato; il solo readback completo non autorizza l'apertura degli editor né il purge guest.

## Pipeline di salvataggio transazionale (Journaling e Semantic Merge)

La pipeline V4 mantiene debounce e protocollo causale delle milestone precedenti, ma M8 rende esplicito l'intento business:

1. Le normali azioni UI/hook invocano `dispatchDomainOperation()` con una `DomainOperation` tipizzata.

2. Il reducer puro calcola il nuovo `UserData`; `commitDomainOperations()` compila soltanto lo scope dichiarato in `SemanticOperation` e persiste business state + journal nello stesso update IndexedDB.

3. `documentProjection.ts` proietta `UserData` in root + shard mensili; `semanticProjection.ts` è la fonte di merge policy, Vector Clock, tombstone, `$order` e active-workout guard.

4. Il motore di merge condiviso valida documenti e `_sync`, confronta `FieldStamp` remoto e operation locale; l'adapter D1 prepara il batch cifrato senza inventare causalità.

5. Il candidato D1 consegna il journal Envelope V5 in gruppi causali completi e bounded con intento durevole, receipt verificata e ACK locale; in assenza di rete o esito ambiguo le operation restano durevoli secondo il contratto di ripresa.

6. `hydrateLocal()` assorbe il causal context remoto senza modificare gli stamp delle pending già esistenti e riproduce il journal localmente.

**MUST:** un batch sync può toccare al massimo 8 documenti business, con guardrail per-documento da 950.000 byte; controllo/receipt sono nel boundary D1. Rispettare anche i limiti del payload del trasporto e le quote effettive.

**MUST:** il limite non si applica facendo slice arbitrari delle operation. Tutte le operation dello stesso documento restano nello stesso gruppo; se una mutazione bulk tocca più di 8 documenti, `commitLocal` / `commitDomainOperations` assegnano sequence causali successive. Il writer può coalescere più sequence complete nella stessa transazione finché l’unione resta entro 8 documenti, poi acknowledge fino all’ultima sequence effettivamente consegnata.

**MUST:** un journal nel formato supportato con una singola sequence oltre il limite viene resequenziato atomicamente in IndexedDB prima della prima consegna; questo guard protegge il batching corrente, non importa un protocollo pre-lancio. Una sequence non può essere consegnata parzialmente con lo stesso numero causale. Il candidato D1 applica `ensureBoundedPendingSequences()` sul journal senza intento pendente prima di leggere il controllo remoto o sigillare il batch; una preflight di rete fallita non annulla la normalizzazione già durevole, né autorizza ACK.


### Sync Protocol 3 — causal core e replica fencing

`FieldStamp.clock` è il timestamp causale immutabile dell'evento vincitore del field. `SyncMeta.clock` è invece il frontier cumulativo degli eventi osservati nel documento.

**MUST:** un contender perdente, una retry o una operation respinta da lifecycle guard può avanzare `SyncMeta.clock`, ma non può modificare retroattivamente `FieldStamp.clock` del winner.

**MUST:** l'arbitraggio dei `FieldStamp` usa un ordine totale compatibile con happens-before (attualmente `compareStamps()` in `semanticProjection/metadata.ts`): causal dominance; peso monotono del vector clock (somma delle coordinate); delete bias solo a parità di peso; actor/seq; vector order canonico. Questa relazione deve restare transitiva.

**MUST:** prima dell'arbitraggio del singolo field, un descendant deve coprire causalmente lo stamp ancestor e la sua eventuale barriera delete. Una write ancestor rivaluta i descendant visibili e i candidate nascosti: soltanto quelli che coprono tale contesto e soddisfano la guard possono essere riapplicati. L'ordine totale sceglie il winner fra i contender ammissibili dello stesso field; superare un ancestor nel tie-break non dimostra copertura causale. Un contender bloccato avanza solo il frontier documentale, senza riscrivere lo stamp ancestor.

Il primo account reale nasce direttamente su Sync Protocol 3. Metadata cloud/local/backup con Protocol 1 o 2 sono fuori baseline e vengono rifiutati senza riscrittura; da questo punto in poi eventuali nuove migrazioni sync devono essere introdotte solo per versioni realmente persistite dopo il lancio. Client futuri restano fail-closed secondo le regole di schema evolution.

I boundary bulk — bootstrap/initialize, hydration, guest→account merge, import/restore e recovery — possono continuare a usare il percorso snapshot `saveUserData/commitLocal`. Non costituiscono il percorso normativo per una normale mutazione utente. L'allowlist canonica e il boundary checker sono documentati in `.agents/rules/domain-operations.md`.

**MUST:** nuovi consumer business ordinari non possono introdurre bypass snapshot fuori dall'allowlist verificata dal gate M8.

**MUST:** le quattro versioni e le baseline accettate restano quelle di `schemaEvolution.ts`; cambiarne una richiede l'evoluzione supportata e le verifiche pertinenti. Il journal persiste l'identità replica; un envelope fuori supporto viene rifiutato senza conversione.

**MUST:** nessuna ottimizzazione del debounce cloud può posticipare la persistenza IndexedDB immediata.

**MUST:** ogni owner ha un unico writer cloud autorizzato; nessun percorso alternativo scrive documenti business privi di `_schemaVersion` e `_sync` Protocol 3. Gli esempi `transactionWriter`/`replicateJournal` nelle suite isolate attestano il contratto condiviso, non la consegna D1.

### Replica checkpoint, lease e stable frontier

**MUST (CRITICAL, sessione durante manutenzione del vault):** il risequenziamento del journal per i batch remoti e le scritture locali di barriera cloud o checkpoint replica devono ricontrollare la sessione/Auth/consenso corrente nella callback sincrona della transazione IndexedDB. Un'operazione di manutenzione iniziata da una sessione obsoleta non può alterare un journal, un ciphertext o una replica adottati dalla sessione subentrata. Il controllo prima/dopo un `await` nel chiamante non sostituisce questo fence atomico.

**MUST (annullamento esplicito SYNC-7 candidato):** `replica/cancel` riusa il body strict originale claim/retirement e il gate session/CSRF/consenso/epoch. Se la primaria vede receipt assente e la revisione originale ancora corrente, una singola UPDATE CAS su `sync_state` ricontrolla assenza ledger, sessione e chiave scrivibile nella stessa statement; avanza solo la revisione, senza modificare repliche, clock, receipt o documenti. L'esito del write (incluso zero row) non è prova: una nuova lettura primaria congiunta deve attestare `not-committed` e revisione strettamente maggiore. Se la richiesta originale vince la race, `committed` è stato storico e impone recovery, non autorizza rimozione locale. `cancelCloudflareReplicaMutation` salva prima della rete `cloudflareReplicaCancellation` con la mutationId originale, in un update cifrato; il parser rifiuta marker non vincolati all'unico intento. Replay, rebase e adozione normali sono sospesi e ricontrollano il marker dentro l'update IndexedDB. Dopo prova e control owner-bound con consenso/epoch e revisione non precedente, rimuove il marker e l'intento solo se non-committed; in caso committed rimuove solo il marker, conserva l'intento e richiede recovery normale. Verificare sessione/intent/replica nella callback IndexedDB; journal, baseline e dati restano immutati. Se risposta persa riprendere il cancel esatto, mai il claim/retirement normale. Mai invocarlo come retry automatico dopo 409/timeout. L'avanzamento invalida altri CAS alla stessa revisione: misurare abuso/quote con #1054 prima di GO; nessuna nuova tabella, nessuna attivazione pubblica.

Protocol 3 mantiene 16 coordinate causali `s00`…`s15` (registro candidato D1 `sync_replicas`). La policy D1 candidata SYNC-7 ammette al massimo cinque incarnazioni con stato `active` e lease ancora valido incluso il margine di skew. La 0018 impone il cap nelle scritture SQL di nuova membership, anche quando una selezione Worker è obsoleta. Un rinnovo della stessa incarnazione valida non consuma una posizione; nessuna espulsione, troncamento del clock o eliminazione di ricevute. `409 replica-capacity` è un rifiuto tipizzato, mai prova di non-commit: preservare intento e journal, senza rebase automatico su questo esito. Il ritiro esplicito candidato 0019 usa lo stesso ledger, modalità separata con CAS e conferma immutabile, senza rendere ritirabili anticipatamente i lease nel percorso automatico; il dispositivo corrente non è ritirabile dal proprio staging locale. Il candidato di annullamento consente di liberare un intento non-committato, anche a cap raggiunto, senza alterare il journal. Il bridge di sola lettura può osservare il registro senza vault, ADK o claim, ma richiede prima/dopo consenso trusted, identità esatta e due control D1 owner-bound identici; la UI candidata non interpreta slot come dispositivi fisici o stato online. Il ritiro esplicito candidato usa il testimone esatto scelto dopo conferma del rischio offline e lo riverifica su due control stabili **dopo** aver sbloccato/creato il vault owner-scoped, idratando con scansione AEAD completa solo quando manca la baseline locale; un device numero sei non deve reclamare uno slot prima di liberarne uno. Staging e ripresa del ritiro richiedono sempre UID del control uguale all'owner, anche con lease scaduto, e journal intatto; un HTTP perso richiede recupero esplicito dell'intento già cifrato, non un nuovo staging. I pulsanti restano confinati al candidato, mai nel pubblico `identityOnly`. Restano annullamento esplicito nella UX, rientro del device ritirato e prove live. Ogni incarnazione di un device ha `replicaId` e `generation`; il riuso dello slot incrementa la generation e continua la sequence monotona.

- **MUST:** una replica assente, con checkpoint oltre 30 giorni o prossima alla fine lease esegue `loadCloudPayload({ allMonths: true })` e hydration `all` prima di ottenere/rinnovare lo slot.
- **MUST:** `adoptReplicaCheckpoint()` ribasa eventuali pending locali sul nuovo slot senza perderle.
- **MUST:** `replicateJournal()` rifiuta journal appartenenti a slot/generation precedenti.
- **MUST:** il commit remoto aggiorna atomicamente documenti business, avanzamento `last_seq` della replica e ricevuta D1; preservare `_sync.writer` con slot/replicaId/generation/seq. I test del trasporto isolato conservano la propria transazione business/control secondo i [controlli residui](residual-provider-checks.md#invarianti-delle-fixture-di-replica-cifrata).
- **MUST:** la stable frontier usata per terminal GC è il minimo componente-per-componente dei checkpoint delle sole repliche active.
- **MUST:** la lease/retirement usa il wall clock solo per membership/fencing; non costituisce mai prova causale per rimuovere una tombstone.
- **MUST:** dopo il cutover Protocol 3 i client non eliminano fisicamente i documenti sync root/mensili; un documento causalmente vuoto resta come empty shell fenced con `_schemaVersion` e `_sync.writer`.

Nel candidato D1 membership, generation e lease sono verificate dal Worker e dai vincoli SQL pertinenti. La completezza del checkpoint deriva dal full scan obbligatorio del client: non è attestata dalla sola autorizzazione server.

## Acknowledge causale e race remote commit → local edit → acknowledge

`acknowledgeThrough(owner, expectedSeq, remote, months, syncMeta, delivery, guard?)` è un boundary CRITICAL. Il `delivery` è obbligatorio: senza prefisso effettivamente consegnato e identità della replica, il journal non può essere acknowledged o riconciliato tramite snapshot.

Dopo che il backend ha accettato un batch, una nuova modifica locale può essere committata prima che arrivi l'ack locale. In quel caso lo snapshot remoto appena confermato è causalmente più nuovo per il batch inviato ma più vecchio rispetto alla nuova modifica locale.

**MUST:** l'ack:

1. rimuove soltanto le pending con `seq <= expectedSeq`;
2. mantiene le pending con `seq > expectedSeq`;
3. assorbe il clock/sync metadata restituito dal remoto;
4. prende lo snapshot remoto confermato come nuova baseline;
5. rigioca semanticamente sopra tale snapshot soltanto le operation ancora pending;
6. preserva `pendingConflicts` local-only;
7. **MUST:** aggiorna `syncMetaByDocument` esclusivamente con le prove `_sync` ricevute dal server o già verificate e conservate fuori scope: i metadati derivati dal replay delle operazioni ancora `pending` non sono una conferma remota e non possono diventare un falso storico di documenti cloud esistenti. Per ogni documento con frontier durevole locale, i metadati dell'ACK devono coprirlo causalmente; un frontier precedente **o incomparabile** fa rifiutare l'intero ACK senza toccare il journal. Mantiene separati stato business in memoria/IDB e metadati di delivery effettiva.

**MUST:** non usare `current.data` tal quale come sostituto del replay e non sostituire `data` con lo snapshot remoto quando `actorSeq`/pending sono avanzati: entrambi gli approcci possono perdere rispettivamente modifiche remote o modifiche locali.

La regressione è coperta anche attraverso il path transazionale delle suite isolate: remote commit → edit locale concorrente → acknowledge → secondo flush → convergenza finale.

## Lost acknowledgement

**MUST:** timeout o rejection del chiamante non dimostrano l'assenza di commit remoto. Prima di classificare `local-pending`, rileggere l'envelope persistito e provare che l'intero batch consegnato è ancora presente e riproducibile con payload causale completo identico. Se la prova manca, restituire un failure senza dichiarare recupero sicuro. La specifica su identità del batch, `value`/`clock`/`guard`, epoch e race è in [Crash consistency](crash-consistency.md).

## Hydration cloud

**MUST:** distinguere tre condizioni: (1) uno snapshot cloud con documenti confermati mancanti o causalmente obsoleti è una violazione di integrità; (2) un cambio della revisione/control autorevole durante la scansione è una lettura concorrente da ripetere con budget limitato; (3) errori di trasporto, capienza replica e checkpoint non costituiscono prova di dati cloud scomparsi. Solo la violazione di integrità impone la barriera owner-scoped che blocca anche il purge/logout. Il rilevamento della violazione e la registrazione del fence avvengono **nello stesso commit IndexedDB**, senza modificare dati business o journal. Lo sblocco richiede una nuova lettura completa dal server e un checkpoint replica verificato; un cambiamento concorrente invalida la prova.

Esistono due coperture distinte e non intercambiabili:

- `window`: normale startup/foreground, root + finestra mensile caricata. I mesi locali non letti dal cloud devono essere preservati.
- `all`: scansione esaustiva usata per guest→account/operazioni complete. I mesi locali assenti dallo snapshot remoto sono considerati assenti autorevolmente; le pending locali vengono rigiocate sopra lo snapshot completo.

**MUST:** una scansione `all` non deve essere trattata come una semplice finestra parziale.

**MUST:** il confronto per un no-op usa la stessa rappresentazione JSON dell'archivio: una proprietà opzionale assente e una proprietà oggetto con valore `undefined` non sono una modifica business. Una hydration identica deve conservare revisione e ciphertext, così le anteprime di recovery restano valide; cambi effettivi a dati, baseline, copertura o frontiera causale devono invece invalidarle.

**MUST:** se hydration o checkpoint non forniscono una base cloud validata per la sessione, il caricatore autenticato deve segnalare l'esito bloccato al chiamante e non avviare il replay automatico del journal. Il fallimento non elimina alcuna pending locale; il recovery riprova soltanto dopo una nuova base validata.

**MUST (CRITICAL):** se una lettura cloud fallisce e non esiste un envelope locale owner-scoped, l'assenza della copia sul dispositivo NON prova che l'account remoto sia vuoto. Il bootstrap autenticato non deve costruire e salvare uno snapshot business predefinito come fallback, né generare un journal causale su una base remota non verificata; espone un errore recuperabile e riprova dopo una lettura cloud riuscita. In presenza di envelope valido, resta accessibile la copia locale senza attribuire un ACK remoto.

**MUST:** la hydration usa snapshot trusted, non cache come prova di assenza o freschezza. Verificare coerenza di owner, epoch, consenso e revisione del controllo prima e dopo la lettura di root e shard, incluse tutte le pagine dello scope. Un cambio impone restart bounded o errore fail-closed secondo il contratto D1; timeout/offline non autorizzano snapshot parziali. Le mutazioni account richiedono anche connessione e nuova prova trusted dopo una disconnessione; il vault IndexedDB conserva il journal e non concede da solo nuove operazioni.

**MUST (CRITICAL, baseline pre-lancio ritirata):** durante hydration nessun metadato già presente in `syncMetaByDocument` può essere scartato perché privo di `_sync.writer`, `clock` o `FieldStamp`. Il percorso di autoriparazione di placeholder prodotti da release pre-lancio non è supportato. Per la versione corrente ogni voce della mappa rappresenta un documento confermato dal server, anche se causalmente vuoto. Se il documento manca nello scope autorevole, installare il fence di integrità e conservare dati, baseline e journal senza cancellazione automatica.

**MUST (CRITICAL):** se `cloudDocuments` è disponibile e la copia locale possiede già metadati causali durevoli per un documento compreso nello scope autorevole della hydration, lo snapshot remoto deve includere il documento con `_sync`. Il clock remoto deve inoltre coprire causalmente quello durevole locale: una versione più vecchia o incomparabile non è una prova valida. Per `all` lo scope include tutti i documenti già osservati; per `window` solo root e mesi richiesti. Se la prova manca o è obsoleta, sospendere la hydration con `replica-fenced`, conservare dati business e journal senza modifiche, registrare atomicamente il fence di integrità nell'envelope IndexedDB e non avanzare al checkpoint della replica. I documenti di sync Protocol 3 non vengono eliminati fisicamente; un mese mai osservato localmente può invece risultare legittimamente assente nel cloud.

## Esiti della sincronizzazione

La classificazione seguente appartiene al contratto comune e alle sue suite isolate; per gli esiti D1 esatti leggere il contratto di trasporto candidato:

| Status | Significato |
|---|---|
| `synced` | Tentativo concluso senza pending da consegnare; per un batch account consegnato include conferma remota e ACK locale |
| `rejected` | `permission-denied`: write rifiutata (autorizzazione, sessione, policy del backend); il client registra il rigetto |
| `local-pending` | Salvataggio online interrotto o esito ambiguo con operazione completa provata durevole nel journal; oppure blocco preliminare del consenso, senza attestazione implicita di pending. Non concede nuove scritture offline. |
| `failed` | Errore critico/non sicuro o stato locale incompatibile con un retry affidabile |

La classificazione ispeziona solo proprietà proprie degli errori e una catena `cause` limitata. Se restano cause non ispezionate, un codice di rete esterno non basta a classificare l'esito come `local-pending`: serve la prova indipendente del batch ancora durevole, altrimenti l'esito è `failed`. Un `permission-denied` già osservato resta `rejected`, salvo il recupero di un ACK perso con prova indipendente; un rigetto diretto resta sempre `rejected`.

`synced` viene restituito anche per il guest e per un journal già vuoto: da solo non prova una nuova scrittura remota della specifica operazione.

`update-required` è intenzionalmente separato da questi status di trasporto: rappresenta incompatibilità di versione e porta l'intera sessione in fail-closed.

**MUST:** una write rifiutata (`rejected`) non deve mai essere esposta all'utente come confermata.

**MUST:** un journal account con dati business non può replicarsi prima di un consenso account valido (`needsLegalUpdate` falso). La sospensione della replica è `local-pending` con motivo `legal-consent-required`, distinto dalla mancanza di rete; eventuali pending già committate restano durevoli; la riapertura segue la riconciliazione trusted e, per pending di una revisione precedente, il recupero separato esplicito previsto da [Consenso salute](health-consent.md). Il consenso della sessione ospite non costituisce consenso dell'account. L'enforcement trusted Worker/D1/Recovery e la revoca server-autorevole richiedono un gate separato e non si considerano risolte da questo controllo client.

**MUST:** le funzioni di salvataggio devono rigettare se l'accodamento della transazione locale fallisce in maniera critica. Vietato risolvere silenziosamente nel catch.

## Pre-render bootstrap e ownership

`initApp` in `src/main.tsx` inizializza aspetto, catalogo e stato storage prima del render, ma non carica un archivio account a partire dal solo hint UID.

- Guest: verificare marker/generazione, preparare il vault owner-scoped e leggere l'envelope prima di pubblicare dati e workout nello store Zustand.
- Account nell'ingresso pubblico: `bootstrapOwner` resta nullo nel pre-render; `GuestOnlyAuthProvider` non crea un principal fitness account e `KindeAccountSessionProvider` in modalità `identity` verifica solo la sessione Kinde. In modalità `fitness` l'ingresso pubblico richiede automaticamente l'apertura del realm dopo i guard di sessione, consenso e trasferimento ospite, con readiness completa prima di mostrare i dati. Il retry dopo errore e la chiusura volontaria seguono il contratto account; nessun avvio ripetuto a fronte di un rifiuto. Non apre l'archivio fitness dell'account sulla base del solo hint UID o di un login identity-only. Il percorso fitness Kinde ha un gate vault/realm separato.
- Cache, business e copie device attraversano gateway di versione, AEAD, Zod e integrità. Byte incompatibili o non leggibili restano preservati; una versione futura porta a `update-required` prima dell'editing.
- Nessun default sintetico può diventare baseline cloud dopo un caricamento fallito.

## Concorrenza bootstrap e revoca guest cross-tab

**MUST:** logout guest e login guest esplicito (incluso recovery di purge incompleto) condividono un Web Lock esclusivo per origine che copre l'intero purge e il passaggio alla nuova generazione. Dopo una conferma asincrona, la vecchia sessione va rivalidata all'interno del lock prima della revoca. Senza lock disponibile la transizione distruttiva fallisce chiusa senza avviare la cancellazione. Una nuova generazione non deve ereditare lo snapshot in memoria della sessione revocata.

**MUST:** `initializeLocal()` crea un envelope soltanto se assente nella transazione IndexedDB; un archivio già comparso, anche guest con journal vuoto o account già acknowledged, non viene sovrascritto da un seed obsoleto.

**MUST:** tutti gli snapshot-save asincroni da store ricevono un guard di sessione verificato all'interno del commit IndexedDB, non solo dopo la persistenza. Logout e reset invalidano la sessione prima del purge.

**MUST:** il logout guest scrive il tombstone `logbook_guest_revoked_v1` prima del purge. Gli altri realm devono invalidare UI, draft e workout e non possono ricreare dati eliminati. `logbook_guest_session_id_v1` lega una generazione alla singola sessione/realm: una nuova entrata guest esplicita non riabilita le schede vecchie. Un purge incompleto mantiene la revoca fino a nuova entrata esplicita che ripulisce il residuo. `localPurgeRecovery` riprende soltanto fence incompleti con i guard di owner; per guest usa lo stesso Web Lock e i guard handoff. Un fence `purge-complete` non avvia altra cancellazione: il provisioning lo riconcilia localmente.

**MUST:** i salvataggi device-critical (workout, bozze e flush in background) rispettano la revoca guest anche quando non passano da IndexedDB. Storage non leggibile non conferisce autorizzazione alla scrittura.

## Background

Il salvataggio sincrono e i confronti sul workout osservato prima del flush sono in [Bozze e stato device](device-drafts.md). Il journal IndexedDB resta la fonte di durabilità e il background non modifica i gate Auth/consenso.

## PWA Update Barrier

**MUST:** la rilevazione della release pubblicata usa `/version.json` (versione e SHA effettivi del build, rete senza cache o credenziali), mai il precache. Un risultato sconosciuto/offline non certifica che il client sia aggiornato. Il rilevamento nativo di una sostituzione richiede un Worker già attivo: la transitoria attesa durante la prima installazione non è una release nuova. Il confronto non conferisce permessi di reload: se la release differisce, la navigazione controllata richiede il riscontro della stessa identità dal marcatore di build dell'effettivo `index.html` nell'archivio precache del Worker attivo, non da un file separato né dalla risposta HTTP di rete. Una release nota va riconfermata all'azione dell'utente quando la rete risponde; un Worker waiting non corrispondente non viene attivato. In assenza totale di registrazione/controller è ammesso il normale reload online protetto, senza asserire l'installazione di un Worker. Una sostituzione del Worker o un'identità non verificata blocca il reload e conserva l'avviso recuperabile. L'osservazione della release non attiva da sola un Worker né autorizza una navigazione; restano entrambe le barriere owner-scoped. I timer/eventi di foreground non promettono esecuzione a PWA sospesa. L'attesa esplicita del browser ha una scadenza complessiva (60 s quando la pagina esegue i timer); alla scadenza annullare l'osservazione, non il salvataggio, e impedire navigazioni tardive. La verifica della release deve terminare anche se il browser non conclude fetch/body dopo abort, e un osservatore annullato non deve ricevere né pubblicare risultati tardivi. Prima di richiedere update() ricontrollare i riferimenti waiting/active cambiati durante le prove asincrone dell’identità: una release appena installata e verificata non deve diventare la baseline di una ricerca di un ulteriore Worker. Non duplicare update() ancora pendenti né trattenere osservatori annullati; osservare anche i cambiamenti effettivi della registrazione se update() non termina e lo stato del Worker se gli eventi arrivano in ritardo; smettere di osservare un installer scollegato dalla registrazione senza assumere che sia attivo; ripetere al massimo una volta SKIP_WAITING solo sul medesimo Worker waiting già selezionato e usare waitUntil nel suo handler. Una nuova prova esplicita può adottare un Worker già attivo solo con la stessa attestazione e le barriere owner-scoped. Nessuna cancellazione cache o storage.

Il componente di ricarica della PWA (`src/lib/sync/reloadBarrier.ts`) regola gli aggiornamenti del Service Worker per prevenire perdita/corruzione dati.

**MUST:** se `state.userData` esiste in memoria ma l'envelope persistito è assente, incompatibile o corrotto, l'app deve bloccare il reload tramite un errore della barriera `prepareForReload()`, senza confondere memoria e copia durevole.

**MUST:** dalla schermata di accesso, senza account né generazione guest attiva e senza dati business o salvataggi in memoria, l'aggiornamento PWA può procedere senza creare una sessione guest o leggere/azzerare archivi owner-scoped persistiti. Se esiste stato in memoria non attribuibile, la barriera resta fail-closed.

**MUST (candidato Kinde, CRITICAL):** un realm fitness Kinde aperto ha un archivio cifrato indipendente dal trasporto remoto e non trasforma la pagina in un login privo di dati. Prima del fast path di `prepareForReload()` verificare l'owner vault e l'envelope IndexedDB con una capability device temporanea, poi rilasciarla. Un'operazione in corso, una sessione/consenso cambiati, un errore di lettura o la chiusura/sostituzione del realm durante la verifica bloccano l'aggiornamento. Il controllo finale prima della navigazione deve attestare anche l'epoch di quel realm. La scorciatoia sincrona dell'aggiornamento obbligatorio non può presumere la durabilità dell'archivio Kinde. Non integrare questa protezione come un nuovo grant fitness nel percorso pubblico `identityOnly`.

**MUST:** una differenza tra Zustand e IndexedDB non prova che IndexedDB sia indietro. La tab mantiene in memoria la provenienza causale del proprio snapshot: solo modifiche marcate dirty rispetto a una base osservata possono essere rigiocate, e il replay applica il delta base→desired sopra l'envelope durevole corrente. Una tab clean ma stale si riallinea a IndexedDB senza generare delete/tombstone.

**MUST:** i boundary snapshot bulk (`commitLocal`, import/restore e recovery compatibili) calcolano l'intento rispetto alla base osservata dal chiamante e lo applicano all'envelope corrente. Entità o campi creati concorrentemente e assenti dalla base del chiamante non possono essere interpretati come cancellazioni.

Gli aggiornamenti PWA sono differibili. Prima del reload: flush delle bozze, attesa dei salvataggi, confronto fra store e copia IndexedDB e snapshot sincrono del workout. Errori locali bloccano il reload. Un errore di caricamento chunk apre lo stesso prompt; non scatena più un reload automatico che può ripetersi.

**MUST (versione futura):** il reload `update-required` non può interpretare un envelope IndexedDB di versione sconosciuta, ma deve comunque rifiutare la navigazione se `localPersistenceBlocked` è attivo. Dopo qualsiasi attesa del Service Worker, ricontrollare sessione e persistenza e rinnovare lo snapshot sincrono owner-scoped del workout prima del reload: un errore emerso nell'attesa non può diventare perdita silenziosa di modifiche.

**MUST (aggiornamento obbligatorio offline):** se non è online e non è stata verificata l'attivazione di un Service Worker sostitutivo già installato, non ricaricare la stessa shell incompatibile. Conservare snapshot e journal, mostrare l'errore nel gate di aggiornamento e permettere un nuovo tentativo dopo il ritorno della rete. Un worker soltanto `waiting` non è prova di attivazione.

**MUST (CRITICAL, controllo del reload PWA):** il callback `onNeedReload` di Workbox non deve avviare autonomamente una navigazione quando il nuovo service worker prende il controllo. Soltanto il percorso esplicito dell'utente può ricaricare, dopo attivazione verificata e seconda barriera di persistenza immediatamente prima della navigazione. Un'attivazione lenta non equivale a fallimento; chiudere l'avviso durante l'attesa deve annullare il reload differito, anche se il worker si attiva successivamente. La presa di controllo in altre schede non autorizza a ricaricarle senza i rispettivi controlli di durabilità.

## Merge deterministico (Guest → Cloud)

Il candidato **guest→Kinde/D1** richiede escrow, importazione account atomica, staging cifrato, receipt D1, ACK locale e readback/completion verificati; nessuna scorciatoia di merge locale autorizza il completamento o il fitness pubblico. Fonti: [Storage Cloudflare candidato](storage-cloudflare-candidate.md), `src/lib/auth/kindeCandidateGuestTransferD1Orchestrator.ts` e `src/lib/auth/kindeCandidateGuestTransferCompletion.ts`.

La policy business di `mergeUserData()` conserva l'unione deduplicata degli array con ID con priorità guest in collisione, il merge per data/ID dei record giornalieri e i valori scalari guest valorizzati. **Eccezione di sicurezza:** `legalConsent` resta quello dell'account; il guest non autorizza il trattamento account. “Guest wins” non dimostra maggiore recenza: verificare implementazione e test prima di cambiarlo. La pianificazione nutrizionale mantiene il proprio conflitto e le regole di origine in [Modello dati](data-model-and-zod.md).

`pendingConflicts.nutritionPlanning` resta un conflitto di prodotto separato dal generic causal merge e non è cloud-root. Il merge guest adotta questi metadati locali attraverso l'opzione esplicita di `commitLocal`, con la revisione dell'envelope osservato e il guard di sessione verificati nello stesso update IndexedDB. Anche un merge dei soli metadati deve diventare durevole e avanzare la revisione locale, senza inventare sequence, clock o operation cloud. Uno snapshot ordinario conserva invece i conflitti della copia durevole corrente: non può cancellare un'alternativa concorrente o ripristinarne una già risolta.

## Offline e riconnessione

**Decisione PO 14/12/2026 — comportamento richiesto, non attestazione del rilascio.** Sostituisce le precedenti regole di operatività offline del diario account. Verificare #1063 e HEAD/provider per sapere se è candidato, integrato, distribuito o collaudato. Non riaprire un writer account offline per conformarsi a vecchie istruzioni, test o testi pubblici.

- **Guest:** operatività locale offline completa, owner/generazione e consenso locale indipendenti. Nessuna nuova dipendenza da account o rete.
- **Account:** connessione e readiness trusted per aprire il diario e creare nuove modifiche, anche bozze ed import/restore. Disconnessione osservata sospende vista/editor e invalida il permesso di editing; riconnessione richiede nuova prova sessione/consenso/owner e archivio. `navigator.onLine` falso è un rifiuto, vero non prova accessibilità del backend, validità di sessione o ACK. Non promettere rilevazione istantanea di guasti di rete non osservati. Se un salvataggio ammesso online non raggiunge il backend, classificare l'esito con le prove del journal/receipt e sospendere nuovi intenti fino a nuova readiness. Non usare il segnale di rete come prova di assenza di commit.
- **Durabilità e recovery:** business state e journal cifrato nello stesso commit IndexedDB prima della rete; controllare connessione e fence dentro il commit dei nuovi intenti. Una caduta dopo commit preserva l'intento, le bozze già sigillate, batch immutabile e ricevute. La riconciliazione può essere eseguita solo sotto nuova autorizzazione trusted, usando l'intento esatto; nessuna ripetizione dell'azione utente, ACK fittizio, purge o riscrittura su errore. Restano recuperabili i journal già persistiti dalla baseline precedente, anche quelli creati allora offline. Un eventuale status non-plaintext di salvataggio non concede editing. Revoca locale pending, diritti, erasure, guest handoff e verifica read-only per reload/recovery non sono nuovi intenti fitness.
- **Sessione e repliche:** una sola sessione applicativa per account è la decisione Auth (vedi [ciclo account](account-lifecycle.md)); più schede con lo stesso cookie restano ammesse. Le cinque membership attive e le sedici coordinate del Protocol 3 rimangono il contratto di storage finché una modifica separata non ne dimostra un sostituto. Una sessione revocata non elimina, ritira o trasferisce automaticamente repliche, journal, chiavi o epoch. Una replica non è una sessione né una presenza online. Nessuna riduzione del cap, reset clock, GC forzato o cambio formato implicito.
- **Caso A→B→A:** A perde rete: nessuna nuova registrazione account (neppure allenamento o bozza), restano i byte già sigillati. B completa il login: A perde il diritto di scrittura cloud. Al ritorno della rete, A non trasferisce dati a B né riprende la sessione revocata; torna al login quando osserva il diniego trusted. Solo dopo un nuovo login dello stesso owner su A (che sostituisce B) e i gate correnti si riconciliano gli intenti già durevoli: consenso, replica e ricevute devono ancora essere validi o passare dal recovery previsto. Una bozza device non è automaticamente un allenamento completato; un'operazione non salvata prima del distacco non è un journal recuperabile. Nessun replay di dati sanitari revocati.
- **Evoluzione successiva:** prima stabilizzare e collaudare sessione unica e account online. Misurare richieste/letture/CPU e latenza nei flussi ordinari; privilegiare eliminazione di verifiche ridondanti con equivalenza provata. Una semplificazione del protocollo è uno studio separato, non ancora una decisione di implementazione: inventario client/build e dati post-cutover, compatibilità envelope/journal/backup/receipt, CAS, idempotenza, tombstone/causalità, multi-tab, session handoff, Recovery e quote. Confrontare alternative e scartare qualsiasi perdita di semantica; una nuova versione richiede gate di [evoluzione contratto](../../docs/architecture/cloudflare-contract-evolution.md), prove a due revisioni reali, rollback compatibile e GO specifici per migration/provider. Non usare il fresh start per sacrificare dati post-cutover.

## Gate di regressione

`verify:m0`, `verify:m2`, `verify:m3`, `verify:m4` e `verify:m5` restano subgate/storici delle milestone che li hanno introdotti. Il gate repository umbrella corrente è:

```bash
npm run verify:m8
```

`verify:m8` include transitivamente M7 → M6 → M5 e i gate/suite precedenti. Un conteggio parziale di test verdi o il superamento del solo `verify:m0` non equivale alla validazione canonica corrente. Vedi `.agents/rules/ci-verification.md`.

## Documentazione complementare

- [Protezione automatica dell'archivio locale](../../docs/architecture/secure-local-archive-design.md): specifica approvata e modello di minaccia; verificare sempre il codice corrente.
- [Indice documentazione](../../docs/README.md): ulteriori riferimenti con stato distinto dai presenti contratti normativi.

