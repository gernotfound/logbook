# Backup, importazione e portabilità — TheLogBook

**Quando leggere:** Backup JSON, share, merge/restore, recupero device e CSV.
**Non inferire:** replica cloud, file JSON/CSV, prove grezze e journal riprodotto sono copie e autorizzazioni differenti.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Ambito:** la tabella e i percorsi journal/replica seguenti descrivono guest e Protocol 3. Per il candidato Protocol 4 usare [account online-first](account-online-sync.md) e `kindeOnlineExport.ts` / `kindeOnlineFitnessReadiness.ts`: backup personale Schema 3/sync 4 ripristinabile solo se coerente con il server; non adottare backup account P3 o alternative causali. Condivisione guest/account corrente invariata; copie non confermate in file di evidenze separato, non importabile come backup. Il recupero esplicito di intenti interrotti non è un rollback storico D1. Restano comuni portabilità, integrità, protezione dei dati e diritti.

**Inventario device:** usare l'elenco condiviso `ACCOUNT_EDITOR_DRAFT_KEYS` per i record account, inclusi misure, sonno e cicli; i testimoni account restano evidenze raw, non nuovi formati ripristinabili. Conservare i guard owner/vault e la doppia scansione stabile.

## Perimetro e fonti

Applicare il fresh start e la protezione dei dati correnti di AGENTS. Fonti: `src/lib/backup.ts`, `src/lib/db/deviceBackupSnapshot.ts`, `src/lib/auth/kindeCandidatePortableBackup.ts`, `src/lib/backupDeviceRecovery.ts`, `src/lib/backupWorkoutRecovery.ts`, `src/lib/streamJsonImport.ts`, `src/lib/csvExport.ts`, hook delle impostazioni e importer.

**MUST (UX):** nessun backup periodico manuale richiesto. Per il guest il salvataggio cifrato resta **solo sul dispositivo**; la replica automatica dei dati business è prevista nel percorso fitness pubblico per account autorizzati; il collaudo effettivo resta distinto. Backup JSON resta una funzione volontaria di portabilità. Non descriverlo come requisito ordinario di protezione, né promettere che sessioni guest, bozze device-only o modifiche mai sincronizzate sopravvivano alla perdita totale del profilo.

## CF-08 — continuità, sicurezza e recuperabilità essenziale

**Decisione PO 06/12/2026 — niente ripristino storico D1.** TheLogBook non supporta rollback storico dell'intero database né recupero storico selettivo per owner. Ritirare dal backlog replay post-bookmark, barriera globale dedicata al rollback e scalabilità del census storico; non implementare nuovamente senza decisione esplicita. Time Travel rimane una capacità/retention del provider, non un'operazione supportata o autorizzata. Restano obbligatori resilienza e disaster recovery essenziale adeguati al rischio, recuperabilità delle chiavi, registro indipendente deny/floor/cutoff e pin, revoca/cancellazione, integrità, guest offline, journal account di recupero delle interruzioni e portabilità volontaria. In caso di perdita o corruzione bloccare accessi/scritture non attestabili, preservare originali ed evidenze, riparare in avanti; non ricreare dati, chiavi, consensi, sessioni o ACK presunti. Per l'accettazione finale definire e verificare misure proporzionate di disponibilità e recupero (art. 32 GDPR, RPO/RTO e rischio residuo); nessuna promessa di recupero non dimostrato. Il rollback di codice compatibile non implica rollback dati. Nessuna cancellazione D1, dismissione Recovery, modifica provider o apertura fitness autorizzata.

Il registro indipendente `RECOVERY_DB` non è una copia dei dati sanitari. Il candidato runtime verifica sessione, owner, consenso, generazione, floor/deny/cutoff sulle primarie, prima degli effetti sensibili e prima del successo. Il deny indipendente precede le transizioni che devono bloccare l'accesso secondo il contratto di erasure. Registro assente, sigillato, incoerente o non disponibile: fail-closed; mantenere il journal ritentabile, senza ACK fittizi. Nessuna riaccettazione automatica da immagini storiche. Il pin esterno e la continuità della generazione non danno atomicità cross-D1.

Un'immagine obsoleta può perdere sessioni, documenti e ricevute di un altro owner o riattivare dati cancellati anche con un census apparentemente coerente: le regressioni sintetiche rimangono prove negative di sicurezza, non una funzionalità da completare. Il candidato ritira census/preflight storico e confronto integrale fra coppie. Il gate statico dei writer D1 resta una protezione di revisione del codice, non una prova di rollback o di sicurezza runtime. Il [runbook CF-08](../../docs/operations/cloudflare-d1-recovery.md) distingue inventario, custodia, recupero chiavi e gestione incidenti. Non utilizzare Time Travel o immagini storiche per riaprire accessi; un eventuale nuovo metodo richiede una decisione distinta del PO e prove di sicurezza. Non eliminare le protezioni runtime o i test di non-resurrection con il solo ritiro del rollback.

## Copertura e limiti dei percorsi

**Ambito della tabella:** backup account e diritti usano i boundary candidati Worker/D1. L'export rights-only è distinto dal backup completo pre-revoca. Sono disponibili nel percorso fitness secondo i guard rispettivi; il guest può ottenere soltanto copie locali. L'export di prove o ricevute non dimostra un backup D1 ripristinabile.

| Percorso | Prova di completezza | Cosa non autorizza |
|---|---|---|
| Backup JSON account Kinde (candidato) | Scansione cifrata D1 completa e verificata, envelope locale riletto, journal pending ricomposto e copertura Schema 3 dichiarata | Non è uno snapshot atomico fra dispositivi né prova di recuperabilità fisica |
| Recupero protetto con UI bloccata | Prove owner-scoped stabili; file marcato **parziale** | Non abilita hydration, upload o reimport automatico |
| Export diritti dopo revoca Kinde (candidato) | Sessione e rights-only Worker, ADK esistente, verifica AEAD e checkpoint dei documenti **ancora disponibili** | Non riattiva fitness o sincronizzazione; non è un backup completo né ripristinabile; l'erasure può già aver rimosso documenti |
| Import/restore business | Validazione lossless e commit con esito `SyncResult` | `local-pending` non è ACK cloud; witness grezzi non sono bozze portabili |
| CSV | Campi esplicitamente mappati e output salvati | Non equivale a un backup JSON recuperabile |

Il percorso rapido `Exporter.exportEmergencyJSON()` richiamato dalla protezione del logout e dal dialogo dei conflitti nutrizionali è **distinto** dal recupero protetto della tabella: esporta il solo `userData` in memoria con copertura `device`, senza scansione cloud, envelope/journal o testimoni `recovery.device`. Non prova che tutte le modifiche e le copie device-only siano incluse e non costituisce conferma del salvataggio effettivo da parte del browser. L'azione «Esporta» nel dialogo di logout interrompe il logout; il file rapido non è una prova che un successivo logout forzato sia privo di rischio. Il download rapido MUST rifiutare un `userData` non più identico allo stato dell'owner/sessione corrente: un dialogo asincrono può conservare un riferimento del precedente account, che non deve essere etichettato come backup del nuovo proprietario. Non attribuire a questo percorso le garanzie del backup completo o del recupero protetto.

**CF-04 candidato, versioni concorrenti di replica ritirata:** il campo
`retiredReplicaConflictCapsule` dell'envelope owner-scoped è una copia
cifrata **locale e storica** delle alternative business, delle rispettive
prove causali, delle baseline dei documenti toccati e del journal originale,
acquisita soltanto con preflight
autenticato e commit IndexedDB fenced. Un export che comprende l'envelope
grezzo deve preservare integralmente anche questa capsula; l'importer
business non deve trasformarla in un winner, trapiantare la vecchia replica
o dichiarare un ACK. Non equivale a una copia indipendente dalla perdita
totale del dispositivo, né al JSON volontario delle evidenze cloud/device,
che resta non ripristinabile. Senza trasferimento e risoluzione esplicita,
SYNC-7D/7E rimangono aperti.

La replica cloud automatica non costituisce un backup indipendente dalla custodia delle chiavi. Perdita del profilo con dati solo offline o della KEK cloud senza copia ripristinabile può rendere irrecuperabili i dati: vedere [Archivio e cifratura](secure-storage.md).

## Backup JSON e importazione

**MUST (CRITICAL, backup di recupero con UI bloccata):** quando il consenso è attivo ma una copia device-local di workout non è attribuibile con certezza alla revisione corrente e impedisce la hydration, l'esportazione esplicita dei dati locali deve rimanere accessibile. Il backup è solo device-only, marcato parziale e deve richiedere conferma informata, senza tentare flush, reimport automatico o abilitazione della replica. Deve includere anche i witness immutabili `workout-intent:<id>` e `history-editor-context` validi per nome nello spazio owner-scoped, come prove originali grezze non automaticamente riproducibili. Nessun backup locale sintetico se mancano sia envelope sia record di recupero; se un record esiste ma scompare durante la lettura, rifiutare la copia vuota. La revoca del consenso conserva il boundary separato di esportazione diritti via backend trusted **solo negli stati in cui il job di cancellazione lo consente**: la revoca trusted accoda automaticamente l'erasure e l'export completo non è garantito dopo la conferma. Il backup facoltativo è quindi proposto prima della revoca, senza impedire di revocare. I file JSON di backup sono in chiaro: l'utente deve custodirli in modo riservato.


`src/lib/backup.ts` usa il formato corrente `logbook-backup` **Backup Schema 3**, con owner, data di esportazione, copertura, `UserData`, versioni data/sync e recovery locale. `src/lib/db/deviceBackupSnapshot.ts` gestisce l'esportazione **device-only**. L'account candidato usa `kindeCandidatePortableBackup.ts` secondo il contratto D1; nessuna richiesta cloud guest né fallback quando manca consenso o grant. Il percorso diritti post-revoca resta separato.

L'esame in sola lettura delle testimonianze `draft:buffered-intent:*` e `draft:dated-intent:*` del dispositivo è disponibile solo su azione esplicita, con consenso e sessione corrente. Mostra le copie ma non recupera valori nel business state, non ripristina bozze da backup, non elimina gli originali e non sostituisce l'esportazione JSON.

Il backup completo rifiuta documenti mancanti o causalmente obsoleti rispetto alla copia locale, o una barriera cloud ancora attiva. Resta disponibile l'esportazione limitata al dispositivo. **MUST:** se il recupero cloud fallisce e non esistono né un envelope locale leggibile né dati validi già presenti nello stato dell'owner corrente, la UI NON deve fabbricare un backup device-only usando valori predefiniti vuoti. Deve segnalare l'assenza di una fonte locale, mantenendo invece possibile l'esportazione rights/cloud riuscita anche in assenza dell'envelope locale.

La lettura di tutti i documenti non costituisce uno snapshot atomico fra dispositivi. Il file registra la propria copertura; con modifiche concorrenti può essere necessario ripetere l'esportazione. Un errore di rete non deve produrre un backup dichiarato completo se la copertura richiesta non è stata acquisita.

**MUST (CRITICAL, coerenza delle prove device in Backup JSON):** l'elenco fisico delle chiavi owner-scoped `workout`, `timer`, `history-editor-context`, `draft:*` e `workout-intent:<id>` va acquisito prima di leggere le copie. Un secondo elenco deve corrispondere all'insieme originale e ogni contenuto decifrato/validato deve risultare invariato a una seconda lettura. Una chiave scomparsa, aggiunta, ambigua o cambiata durante il backup invalida l'intera esportazione e richiede retry, senza generare un file apparentemente completo né modificare le copie.

La verifica preliminare che decide se esiste una fonte di recupero locale deve usare la stessa acquisizione stabile dell'elenco e dei valori: una chiave non rilevata per spostamento degli indici durante la scansione non può autorizzare una conclusione «nessuna copia disponibile». In caso di concorrenza osservabile, bloccare il tentativo e permettere di riprovare conservando gli originali. Questa verifica individua gare osservabili tra schede, **non** è una transazione atomica di `localStorage` e non prova assenza di interleaving invisibili (ABA). Non escludere mai prove indipendenti per mascherare i conflitti.

L'importazione JSON utilizza una lettura semplice fino a 64 MiB e un **parser JSON incrementale** sopra tale soglia: 64 MiB è la soglia di scelta del percorso, **non** un limite alla dimensione recuperabile. Il parser legge blocchi da 256 KiB e non materializza una seconda stringa con l'intero contenuto del file. Mantiene gli stessi controlli di schema, owner e validazione prima della conferma e del salvataggio. I dati decodificati, le normalizzazioni e la preparazione del merge richiedono ancora memoria proporzionale all'archivio: su dispositivi con poca RAM non è garantito il ripristino di qualunque dimensione.

Errori di lettura/parsing o cambio sessione non devono modificare i dati. Non cambia Backup Schema 3 e non tronca il backup. Il CSV è un export analitico, non un backup ripristinabile. La replica cloud non è un backup versionato indipendente: cancellazione account, browser storage cancellato o chiave locale perduta possono rendere irrecuperabili le copie disponibili. Una copia JSON esplicita, protetta e verificata dall'utente può fornire recupero esterno; non è un'attività periodica obbligatoria per usare la PWA.

La baseline clean-cut corrente **non importa Backup Schema V1/V2**: `decodeImport()` li rifiuta tramite `LegacyVersionError`. Anche versioni future sconosciute falliscono chiuso e richiedono aggiornamento. Non esiste più un percorso prodotto che legga, preservi o esporti la vecchia cache locale non attribuita `logbook_cached_user_data`: il compatibility layer fu rimosso nella baseline pre-lancio. La baseline fresh start elimina il supporto di tali formati, non i controlli sulla sicurezza dei nuovi dati.

- **Importa JSON:** opera soltanto su formati supportati e applica l'unione prevista senza mutazioni in place. Un `activeWorkout` non nullo ma invalido nel backup blocca l'importazione con un errore esplicito, senza scartarlo in silenzio; il file sorgente resta invariato. Le collisioni e i ricalcoli seguono il contratto corrente dell'importer.

### Recuperi device separati dall'importazione business

Dopo l'importazione business, un consenso separato permette di recuperare solo bozze device presenti nel backup e ancora assenti sul dispositivo. **MUST (CRITICAL, testimonianze non portabili):** `draft:buffered-intent:*`, `draft:dated-intent:*` e le altre testimonianze tecniche restano nella sezione grezza `recovery.device` del file esportato, ma NON sono bozze portabili: non vengono contate nel limite delle bozze ripristinabili, non sono ripristinate automaticamente o con il consenso generico alle bozze, e la funzione di restore deve rifiutarle anche se invocata direttamente. Mostrare nell'anteprima che tali prove restano soltanto nel file originale, senza promettere replay o conversione di owner/epoch. Il recupero delle bozze vere continua a prevedere: il flush delle bozze correnti precede il controllo strict e le write cifrate owner-scoped, senza sovrascrivere copie locali. Il recupero opzionale ammette fino a 1.024 bozze, ciascuna non oltre 100.000 caratteri e massimo 1.000.000 di caratteri complessivi; il limite non è quello di 64 testimoni concorrenti per singolo campo. Se la sezione opzionale supera tali limiti o contiene bozze malformate, l'anteprima avvisa chiaramente che **nessuna bozza** verrà ripristinata durante l'importazione, ma consente l'importazione separata dei dati business validi; il file originale deve essere conservato per recupero ulteriore. Nessuno scarto silenzioso o replay cross-epoch. Fallimenti parziali delle bozze sono segnalati e il backup originale rimane fonte di recovery.

Un recupero separato e confermato dell'allenamento device-local può eseguire una nuova DomainOperation solo se non esiste una sessione locale, non è già nello storico e non sostituisce un diverso activeWorkout. I vecchi intenti/generazioni e il journal NON vengono trapiantati: il commit locale crea il journal corrente.

Solo dopo quel commit è ammesso ripristinare un timer mancante, convertendo lo stato running in paused all'istante dell'export. Non promettere continuità temporale tra dispositivi e non sovrascrivere alcun record esistente.

### Restore e conferma della specifica importazione

- **Ripristina:** sostituisce i campi presenti nel formato supportato rispetto allo stato locale disponibile; non autorizza a trattare dati cloud mai caricati come assenti.

- L'anteprima/commit deve invalidarsi se cambia sessione o baseline rilevante durante l'operazione.

- La conferma segue la persistenza locale; offline non va presentata come conferma cloud. **MUST:** l'importazione controlla l'esito tipizzato `SyncResult` di `saveUserData`: il solo completamento della Promise non è prova di commit; `failed`/`rejected` arrestano il flusso prima di recuperi device e conferme, mentre `local-pending` può essere dichiarato solo come dato salvato localmente e non cloud-acknowledged. Il messaggio deve usare l'esito della specifica importazione, non uno stato di sync globale che può essere cambiato da altre operazioni.

- **MUST (CRITICAL, import senza perdita):** prima dell'anteprima e prima che collisioni o parsing dell'allenamento attivo nascondano valori originali, verificare che tutti i campi business selezionati del backup corrente sopravvivano al gateway Zod. Ripetere il confronto sul risultato di merge/restore prima dei ricalcoli derivati e del commit. Chiavi scartate, record quarantinati e fallback che sostituiscono valori interrompono l'importazione senza salvataggio o recuperi device successivi; preservare file originale e dati locali. Restano ammesse conversioni scalari reversibili, default per campi assenti, la policy esplicita delle collisioni e il ricalcolo dei totali nutrizionali. Le esclusioni intenzionali share/consenso e le prove grezze opzionali di recovery non sono campi business da importare. Anche il recupero opzionale del workout confronta lo snapshot business originale con quello validato prima della nuova Domain Operation: un fallback lossy blocca quel recupero, preserva il file e non avvia il ripristino del timer. Il formato e le versioni del backup restano invariati.

- I consensi importati non sostituiscono l'accettazione corrente.

- Nel merge ospite → account, il consenso legale ospite non è trasferibile: `legalConsent` resta quello già associato all'account, se presente; per un account nuovo serve una nuova accettazione esplicita.

- Non inventare conversioni V1/V2 per aggirare la baseline clean-cut.

## Esportazione CSV

`buildCsvFiles` in `src/lib/csvExport.ts` genera in modo deterministico dal dataset disponibile in memoria `allenamenti.csv`, `misurazioni.csv` e, quando presenti, `passi.csv` e `cardio.csv`. `Exporter.exportToCSV` orchestra esclusivamente l'avviso per lo storico vuoto e il salvataggio sequenziale, con annullamento che interrompe gli output successivi. `Exporter.downloadFile` aggiunge il BOM UTF-8 al contenuto CSV prima del salvataggio. È un export analitico tabellare: il CSV non ha la completezza del percorso Backup JSON cloud paginato e la UI non deve presentarlo come copia completa o ripristinabile.

- **MUST:** I CSV includono il BOM UTF-8 per compatibilità Excel. Markdown, sorgenti e JSON restano UTF-8 senza BOM.
- **MUST:** Nuove metriche business da esportare devono essere mappate esplicitamente nel contratto tipizzato CSV oppure classificate deliberatamente come escluse.
- **MUST:** Le date business giornaliere usano `YYYY-MM-DD`; gli istanti evento separati usano ISO UTC.
- **MUST:** Un’operazione CSV multi-file termina soltanto dopo che tutti gli output previsti hanno concluso il proprio salvataggio o dopo un annullamento/errore esplicito.

## Condivisione selettiva

Il file di condivisione Schema 3 usa `buildShareExportData` (`src/lib/shareExport.ts`) e `createShareBackup`: contiene esclusivamente libreria, schede e cicli selezionati con le dipendenze necessarie; non include storico personale, nutrizione, biometria, consenso, owner, journal o prove di recupero. Guest e account riusano lo stesso builder e i selettori. L'account prepara il file soltanto dallo snapshot del realm verificato, con witness dello stesso owner e download esplicito; cambio snapshot, selezione o uscita dalla sezione invalidano il file temporaneo. Il file è leggibile: verificare i contenuti di esercizi e schede prima della condivisione. L'importazione incrementale account accetta share Schema 3 o backup del medesimo owner, anche device-only, conserva i valori esistenti in collisione e non adotta recovery, consenso o journal del file. Il restore completo conserva il requisito cloud-and-device e non accetta share. Entrambi usano anteprima sul baseline autenticato, conferma esplicita, rilettura della revisione locale e checkpoint cloud prima del commit bulk fenced; un cambiamento invalida l'anteprima.

## Metadati e recovery del formato corrente

Gli export backup/share/emergency usano la factory e le versioni correnti di `src/lib/schemaEvolution.ts`. Il recovery raw cloud può conservare gli originali con `_schemaVersion`/`_sync`, ma lo snapshot business usa soltanto dati autenticati e normalizzati ed esclude tali metadati dal modello `UserData`.

I consensi importati non autorizzano il cloud o il trattamento account; leggere [Consenso salute](health-consent.md). Provenienza e witness device restano disciplinati da [Bozze e stato device](device-drafts.md); chiavi e ciphertext da [Archivio e cifratura](secure-storage.md). La verifica canonica è in [Verifica CI](ci-verification.md).

## CF-05 — JSON diritti Kinde candidato, non backup di ripristino (19/11/2026)

`src/lib/auth/kindeCandidateRightsExport.ts` compone la scansione rights-only
Kinde/D1 con AEAD e controlli sessione prima di costruire un JSON esplicito
(`thelogbook-cloud-rights-export`, versione 1). Il file conserva business e
metadati causali dei soli documenti cloud **ancora leggibili**; la copertura
`not-proven-after-withdrawal` non attesta l'archivio originale: il job di
cancellazione può già essere in corso. Sono esclusi dati locali, bozze e
journal non consegnati. Non è un `logbook-backup` Schema 3 e non può essere
importato come copia completa. La preparazione fallisce senza file su errori
di autenticazione, CSRF, rete, AEAD, revisione, formato o limite JSON di
64 MiB. La richiesta di download non certifica il salvataggio del browser.
La scansione rights-only applica anche un budget cumulativo di 64 MiB prima
di conservare una pagina successiva; il controllo JSON finale resta necessario
perché dati decifrati e metadati possono espandersi. Il superamento di uno
dei due limiti rifiuta l'export intero, senza troncarlo.

Il percorso è montato nella gestione diritti account; resta distinta l'offerta del backup completo facoltativo prima della revoca. Verificare su browser e provider nel collaudo autorizzato, senza condizionare la revoca al backup.

## CF-05 — evidenze distinte prima della revoca Kinde (candidato 19/11/2026)

`src/lib/auth/kindeCandidatePreWithdrawalExport.ts` offre una preparazione
**esplicita e in sola lettura** quando il consenso Kinde/D1 e' ancora
`active`. Richiede il vault device corrente **gia' sbloccato**, senza
crearlo, inizializzare un envelope, modificare dati o inviare journal.
`inspectKindeCandidateCloudCheckpoint` verifica sessione, CSRF,
consenso e scansione cloud completa alla revisione osservata, con apertura
AEAD di ogni documento. **MUST (sola lettura):** la raccolta comune
`captureKindeCandidatePreWithdrawalSources()` richiede sempre
`recovery-inspect`, che può leggere una ADK già emessa ma **non** crearla.
Nessun export, inclusi il backup portabile e le evidenze di replica ritirata,
deve usare `sync` o provocare issuance, commit, ACK o mutazioni D1;
l'assenza di ADK fa fallire integralmente la preparazione, preservando
i dati originali. Il provisioning appartiene solo al bootstrap/sync trusted.
Il lettore `deviceBackupSnapshot.ts` verifica rigorosamente i record device: l'envelope IndexedDB validato comprende business, baseline,
journal in attesa e intenti D1, mentre localStorage conserva workout,
timer, bozze e testimonianze tecniche raw ancora riconoscibili.

La composizione ripete lettura IndexedDB e inventario/valori di recupero
durante la raccolta **e dopo la serializzazione del JSON, prima di restituire
il file**: cambi rilevabili, corruzione, owner/consenso incoerente o vault
sostituito falliscono senza download. Questo **non**
crea uno snapshot atomico fra D1, IndexedDB e schede. L'export
`thelogbook-prewithdrawal-evidence` versione 1 mantiene sezioni cloud
e device separate, con provenienza e intestazione `restorableBackup:false`.
**Non e' un Backup Schema 3** e non deve essere passato all'importer come
dataset ricostruito; non inventare merge, ACK o ripristino automatico.
La copia può includere dati salute in chiaro nel file scaricato e
va custodita privatamente. La dimensione massima del JSON candidato
in memoria e' 64 MiB; il click di download non prova il salvataggio.
La raccolta cloud degli export pre-revoca, comprese le evidenze di replica
ritirata, impone inoltre un budget cumulativo di 64 MiB sulle pagine.
La replica ordinaria non eredita questo limite di export; il budget della
scansione non sostituisce il controllo finale sulla dimensione del JSON.

Questa e' una fase preparatoria, **non collegata alla PWA pubblica**.
Prima di offrire una funzione di backup/ripristino completo occorrono
composizione causale lossless, gestione di copie orfane/bozze e UI
esplicita prima della revoca, con regressioni browser locali/CI e collaudo
Production autorizzato. Il binding `D1_API` già presente non abilita
automaticamente route, chiavi o consenso sulla sola prova candidata.

## CF-05 — preparazione di un Backup Schema 3 Kinde prima della revoca (candidato 19/11/2026)

Il candidato `src/lib/auth/kindeCandidatePortableBackup.ts` riusa la
raccolta read-only `captureKindeCandidatePreWithdrawalSources()` e il
motore causale di sincronizzazione `applySemanticOperations()`, anziché
creare un secondo algoritmo di merge. Dopo una scansione D1 completa e
AEAD autenticata, valida senza perdita root e shard mensili, metadati
causali e frontiera cloud rispetto agli ACK locali. Include il journal
pendente soltanto quando il risultato conserva integralmente i dati
locali e i documenti coinvolti corrispondono alla proiezione locale.
Una copia mancante, uno shard corrotto, un frontier arretrato, una
transizione `cloudflareDelivery`/`claim`/`retirement` ancora
irrisolta, un fence di integrità o un conflitto impediscono il backup
completo: l'esportazione `thelogbook-prewithdrawal-evidence` resta
separatamente disponibile senza fusione né falso successo.

Il JSON importabile usa l'attuale `logbook-backup` Schema 3; conserva
in `recovery` i documenti cloud originali decifrati, il LocalEnvelope
con journal e intenti e le testimonianze device. L'import business
passa da `decodeImport` e mantiene l'owner; i testimoni tecnici e il
journal grezzo non sono automaticamente trapiantati come ACK o riprodotti
sull'account di destinazione.

Prima di pubblicare un file definito importabile, il candidato esegue
anche `prepareImport(..., 'restore')` **sullo stesso dataset** usando
un account inizialmente vuoto con il consenso corrente indipendente.
L'intero stato `UserData` risultante deve coincidere con i dati del
backup, non soltanto superare la lettura Schema 3: altrimenti si blocca
l'export senza generare un file dichiarato completo. La simulazione è
in memoria, non esegue commit locale, ripristino di bozze o sync D1.
L'importatore Kinde usa journal durevole e conferme distinte. Il controllo in memoria non prova un recupero fisico o cloud: collaudare il percorso di portabilità autorizzato. Le operazioni device e cloud non hanno
un'unica transazione: la doppia lettura iniziale di IndexedDB/localStorage,
seguita da un'ulteriore verifica dopo il caricamento asincrono del catalogo
e la composizione del JSON, rileva corse osservabili senza promettere
atomicità cross-tab o recupero di scritture mai registrate su dispositivo. Il controllo prima di costruire
il file è in sola lettura e non sincronizza né revoca dati.

La separazione di `backupDeviceDraftSelection.ts` ha eliminato la
dipendenza transitiva da `deviceStorage` nel parser
`backup.ts`; il writer di restore conserva i suoi guard. La
preparazione è disponibile nelle Impostazioni account nel percorso fitness, con i propri guard. Non promettere recuperabilità da questa prova.
Un file JSON contiene dati sanitari leggibili: il salvataggio resta
volontario e sotto custodia esplicita dell'utente; la preparazione non
garantisce il click o la disponibilità della copia indipendente.


## CF-05 — restore Kinde business candidato con commit locale (19/11/2026)

L'ingresso restore di `src/lib/auth/kindeCandidateRestore.ts` accetta esclusivamente un
`logbook-backup` Schema 3 completo (`cloud-and-device`), attribuito
all'owner Kinde atteso; non accetta share, copie device-only, owner
sconosciuti o backup di altri account. L'ingresso incrementale distinto condivide il commit bulk ma usa `prepareImport('merge')`; il restore usa `prepareImport('restore')`. Il parser e il preparatore restano quelli dell'importatore corrente: **il consenso del file non
sostituisce quello autorevole dell'account destinatario**.

Prima di una mutazione, l'ingresso candidato richiede il bootstrap trusted,
recupera eventuali consegne D1 precedenti e verifica replica, vault,
consenso, journal vuoto e scansione cloud cifrata completa. Un preflight
riproduce la proiezione semantica del bulk restore: un campo business
non rappresentabile nel journal rifiuta il commit. Il commit reale usa
`commitLocal` con revisione catturata, guard di sessione e update
IndexedDB atomico per business e journal. L'eventuale consegna usa
`deliverKindeCandidateJournal`: solo una ricevuta D1 verificata e la
successiva lettura del journal vuoto consentono `cloud-acknowledged`.
Se la ricevuta copre le operazioni del ripristino ma l'archivio contiene
anche altre modifiche, l'esito è `cloud-acknowledged-with-other-edits`.
`local-pending` conta soltanto le operazioni di quel ripristino ancora
presenti nel journal con il payload originale. Ogni operazione restante
deve risultare coperta dalla frontiera cloud verificata.
Un errore o ACK perso **non** elimina l'intento cifrato e non è successo
cloud. Il riavvio recupera prima il batch originario.

Il ripristino installa soltanto i campi business validati: le bozze
device-only, i witness di recupero, le vecchie chiavi, le replica identity
e i journal sorgente non vengono copiati nel nuovo dispositivo. L'adapter
non abilita fitness; il suo montaggio nel percorso pubblico autorizzato
non prova salvataggio fisico del file, browser Safari reale, KEK indipendente
o runtime D1 Production.

Un ripristino che cambia soltanto `pendingConflicts` restituisce
`local-metadata-restored`: la revisione cifrata locale avanza, ma non
esiste alcuna operazione business D1 da inviare e nessuna ricevuta cloud.
`already-current` rimane riservato all'assenza di modifiche reali.
Il confronto confronta la forma JSON canonica, ignorando soltanto
proprietà `undefined` che la serializzazione IndexedDB elimina;
un campo definito diverso continua a essere una violazione.


### UI di importazione e ripristino Kinde

La vista `KindeCandidateRestorePanel` è montata nelle Impostazioni account
del percorso fitness pubblico, dopo le verifiche di accesso e consenso;
rimane disponibile durante la sospensione del realm necessaria all'operazione. Selezione del file, scelta merge/restore e conferma dell'anteprima verificata sono azioni distinte. Il file JSON resta nel browser, con parser incrementale
sopra 64 MiB; il backend riceve soltanto i documenti cifrati attraverso il
journal, mai il file plaintext. L'adapter rifiuta backup personali altrui o anonimi, consenso non corrente, vault/replica incoerenti e sessioni stale; il restore rifiuta anche backup parziali e share.
La UI distingue ACK cloud verificato, sola variazione locale e journal pending.
Un errore dopo commit locale non autorizza a dichiarare i dati immutati.
Il binding `D1_API` da solo non rende accessibile la feature:
policy, sessione e consenso verificati restano obbligatori. Il montaggio
della vista non attesta il collaudo del ripristino su Production.


### CF-05 — rilascio obbligatorio della DEK durante il ripristino (20/11/2026)

Nel restore JSON candidato Kinde, `unlockVaultForOwner()` restituisce una
capacità segreta anche se una verifica immediatamente successiva
(`requireUnlockedLocalKey()`) fallisce perché un'altra scheda ha cambiato
il controllo della chiave o è intervenuto un purge. **Ogni verifica successiva
all'unlock deve rimanere dentro il relativo `try/finally`**: conservare
ciphertext e journal, non confermare import/ACK e rilasciare sempre la capacità
esatta, senza bloccare un grant nuovo appartenente a un'altra sessione.
La regressione provoca il fallimento immediatamente dopo un bootstrap Kinde
reale con Worker/D1 sintetici, prima di qualsiasi commit business.
