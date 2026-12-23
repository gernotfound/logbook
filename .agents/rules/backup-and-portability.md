# Backup, importazione e portabilità — TheLogBook

**Quando leggere:** Backup JSON, condivisione di esercizi/schede/cicli, recupero device e CSV.
**Non inferire:** replica cloud, file JSON/CSV, prove grezze e journal riprodotto sono copie e autorizzazioni differenti.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Nessun ripristino da file (PO 23/12/2026):** il backup JSON del diario è una copia da consultare, per ospite e account. Nessun percorso può ricaricarlo, neppure in parte o dallo stesso owner; non reintrodurre restore, merge di backup o recupero di bozze/allenamenti da file. L'unico file importabile è la condivisione (`type: share`). Resta distinto il [ripristino d’emergenza D1](../../docs/operations/cloudflare-d1-recovery.md#ripristino-demergenza-della-d1-applicativa).

**Account pubblici:** [P4](account-online-sync.md), backup Schema 3/sync 4. Verificare contro il server; copie non confermate in un file di recupero separato. Il recupero di intenti non è rollback D1. I percorsi di replica sotto sono legacy; portabilità, integrità e diritti restano comuni.

**Inventario device:** usare l'elenco condiviso `ACCOUNT_EDITOR_DRAFT_KEYS` per i record account, inclusi misure, sonno e cicli; i testimoni account restano evidenze raw, non formati importabili. Conservare i guard owner/vault e la doppia scansione stabile.

## Perimetro e fonti

Applicare il fresh start e la protezione dei dati correnti di AGENTS. Fonti: `src/lib/backup.ts`, `src/lib/db/deviceBackupSnapshot.ts`, `src/lib/auth/kindeCandidatePortableBackup.ts`, `src/lib/csvExport.ts`, hook delle impostazioni e importer.

**MUST (UX):** nessun backup periodico manuale richiesto. Per il guest il salvataggio cifrato resta **solo sul dispositivo**; il salvataggio dei dati account avviene sul server tramite P4; il collaudo effettivo resta distinto. Backup JSON resta una funzione volontaria di portabilità. Non descriverlo come requisito ordinario di protezione, né promettere che sessioni guest, bozze device-only o modifiche mai sincronizzate sopravvivano alla perdita totale del profilo.

## CF-08 — continuità, sicurezza e recuperabilità essenziale

**Decisione PO 06/12/2026 — niente ripristino storico D1.** TheLogBook non supporta rollback storico dell'intero database né recupero storico selettivo per owner. Ritirare dal backlog replay post-bookmark, barriera globale dedicata al rollback e scalabilità del census storico; non implementare nuovamente senza decisione esplicita. **Eccezione PO 23/12/2026:** Time Travel della sola D1 applicativa, in emergenza, con GO specifico e [riconciliazione obbligatoria](../../docs/operations/cloudflare-d1-recovery.md#ripristino-demergenza-della-d1-applicativa); mai della Recovery. Restano obbligatori resilienza e disaster recovery essenziale adeguati al rischio, recuperabilità delle chiavi, registro indipendente deny/floor/cutoff e pin, revoca/cancellazione, integrità, guest offline, journal account di recupero delle interruzioni e portabilità volontaria. In caso di perdita o corruzione bloccare accessi/scritture non attestabili, preservare originali ed evidenze, riparare in avanti; non ricreare dati, chiavi, consensi, sessioni o ACK presunti. Per l'accettazione finale definire e verificare misure proporzionate di disponibilità e recupero (art. 32 GDPR, RPO/RTO e rischio residuo); nessuna promessa di recupero non dimostrato. Il rollback di codice compatibile non implica rollback dati. Nessuna cancellazione D1, dismissione Recovery, modifica provider o apertura fitness autorizzata.

Il registro indipendente `RECOVERY_DB` non è una copia dei dati sanitari. Il candidato runtime verifica sessione, owner, consenso, generazione, floor/deny/cutoff sulle primarie, prima degli effetti sensibili e prima del successo. Il deny indipendente precede le transizioni che devono bloccare l'accesso secondo il contratto di erasure. Registro assente, sigillato, incoerente o non disponibile: fail-closed; mantenere il journal ritentabile, senza ACK fittizi. Nessuna riaccettazione automatica da immagini storiche. Il pin esterno e la continuità della generazione non danno atomicità cross-D1.

Un'immagine obsoleta può perdere sessioni, documenti e ricevute di un altro owner o riattivare dati cancellati anche con un census apparentemente coerente: le regressioni sintetiche rimangono prove negative di sicurezza, non una funzionalità da completare. Il candidato ritira census/preflight storico e confronto integrale fra coppie. Il gate statico dei writer D1 resta una protezione di revisione del codice, non una prova di rollback o di sicurezza runtime. Il [runbook CF-08](../../docs/operations/cloudflare-d1-recovery.md) distingue inventario, custodia, recupero chiavi e gestione incidenti. Non riaprire accessi su un’immagine storica prima della riconciliazione d’emergenza. Non eliminare le protezioni runtime o i test di non-resurrection con il solo ritiro del rollback.

## Copertura e limiti dei percorsi

**Ambito della tabella:** distinguere backup, export diritti e prove di recupero. Per i formati e i gate account correnti prevale il [contratto P4](account-online-sync.md); le copie guest restano locali.

| Percorso | Prova di completezza | Cosa non autorizza |
|---|---|---|
| Backup JSON account P4 | Scansione D1 completa con verifica AEAD, revisione e generazione Recovery attestate, rilettura stabile delle copie locali, Schema 3/sync 4 | Gli intenti irrisolti appartengono al recupero separato |
| Recupero protetto con UI bloccata | Prove owner-scoped stabili; file marcato **parziale** | Non abilita hydration, upload o reimport |
| Export diritti dopo revoca Kinde (candidato) | Sessione e rights-only Worker, ADK esistente, verifica AEAD e checkpoint dei documenti **ancora disponibili** | Non riattiva fitness o sincronizzazione; non è un backup completo; l'erasure può già aver rimosso documenti |
| Import di una condivisione | Validazione lossless e commit con esito `SyncResult` | `local-pending` non è ACK cloud; i backup del diario sono rifiutati |
| CSV | Campi esplicitamente mappati e output salvati | Non equivale a un backup JSON completo |

Il percorso rapido `Exporter.exportEmergencyJSON()` richiamato dalla protezione del logout e dal dialogo dei conflitti nutrizionali è **distinto** dal recupero protetto della tabella: esporta il solo `userData` in memoria con copertura `device`, senza scansione cloud, envelope/journal o testimoni `recovery.device`. Non prova che tutte le modifiche e le copie device-only siano incluse e non costituisce conferma del salvataggio effettivo da parte del browser. L'azione «Esporta» nel dialogo di logout interrompe il logout; il file rapido non è una prova che un successivo logout forzato sia privo di rischio. Il download rapido MUST rifiutare un `userData` non più identico allo stato dell'owner/sessione corrente: un dialogo asincrono può conservare un riferimento del precedente account, che non deve essere etichettato come backup del nuovo proprietario. Non attribuire a questo percorso le garanzie del backup completo o del recupero protetto.

**Fixture storica P3, versioni concorrenti di replica ritirata:** il campo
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

## Backup JSON

**MUST (CRITICAL, backup di recupero con UI bloccata):** quando il consenso è attivo ma una copia device-local di workout non è attribuibile con certezza alla revisione corrente e impedisce la hydration, l'esportazione esplicita dei dati locali deve rimanere accessibile. Il backup è solo device-only, marcato parziale e deve richiedere conferma informata, senza tentare flush, reimport o abilitazione della replica. Deve includere anche i witness immutabili `workout-intent:<id>` e `history-editor-context` validi per nome nello spazio owner-scoped, come prove originali grezze non automaticamente riproducibili. Nessun backup locale sintetico se mancano sia envelope sia record di recupero; se un record esiste ma scompare durante la lettura, rifiutare la copia vuota. La revoca del consenso conserva il boundary separato di esportazione diritti via backend trusted **solo negli stati in cui il job di cancellazione lo consente**: la revoca trusted accoda automaticamente l'erasure e l'export completo non è garantito dopo la conferma. Il backup facoltativo è quindi proposto prima della revoca, senza impedire di revocare. I file JSON di backup sono in chiaro: l'utente deve custodirli in modo riservato.


`src/lib/backup.ts` usa il formato corrente `logbook-backup` **Backup Schema 3**, con owner, data di esportazione, copertura, `UserData`, versioni data/sync e recovery locale. `src/lib/db/deviceBackupSnapshot.ts` gestisce l'esportazione **device-only**. Per gli account pubblici, backup ed esportazione seguono il [contratto P4](account-online-sync.md). L’esportazione dopo la revoca è separata e non è un backup completo. Nessuna richiesta cloud per l’ospite né fallback in assenza di consenso o autorizzazione.

L'esame in sola lettura delle testimonianze `draft:buffered-intent:*` e `draft:dated-intent:*` del dispositivo è disponibile solo su azione esplicita, con consenso e sessione corrente. Mostra le copie ma non recupera valori nel business state, non ripristina bozze da backup, non elimina gli originali e non sostituisce l'esportazione JSON.

Il backup completo rifiuta documenti mancanti o causalmente obsoleti rispetto alla copia locale, o una barriera cloud ancora attiva. Resta disponibile l'esportazione limitata al dispositivo. **MUST:** se il recupero cloud fallisce e non esistono né un envelope locale leggibile né dati validi già presenti nello stato dell'owner corrente, la UI NON deve fabbricare un backup device-only usando valori predefiniti vuoti. Deve segnalare l'assenza di una fonte locale, mantenendo invece possibile l'esportazione rights/cloud riuscita anche in assenza dell'envelope locale.

La lettura di tutti i documenti non costituisce uno snapshot atomico fra dispositivi. Il file registra la propria copertura; con modifiche concorrenti può essere necessario ripetere l'esportazione. Un errore di rete non deve produrre un backup dichiarato completo se la copertura richiesta non è stata acquisita.

**MUST (CRITICAL, coerenza delle prove device in Backup JSON):** l'elenco fisico delle chiavi owner-scoped `workout`, `timer`, `history-editor-context`, `draft:*` e `workout-intent:<id>` va acquisito prima di leggere le copie. Un secondo elenco deve corrispondere all'insieme originale e ogni contenuto decifrato/validato deve risultare invariato a una seconda lettura. Una chiave scomparsa, aggiunta, ambigua o cambiata durante il backup invalida l'intera esportazione e richiede retry, senza generare un file apparentemente completo né modificare le copie.

La verifica preliminare che decide se esiste una fonte di recupero locale deve usare la stessa acquisizione stabile dell'elenco e dei valori: una chiave non rilevata per spostamento degli indici durante la scansione non può autorizzare una conclusione «nessuna copia disponibile». In caso di concorrenza osservabile, bloccare il tentativo e permettere di riprovare conservando gli originali. Questa verifica individua gare osservabili tra schede, **non** è una transazione atomica di `localStorage` e non prova assenza di interleaving invisibili (ABA). Non escludere mai prove indipendenti per mascherare i conflitti.

Una copia JSON esplicita non è un'attività periodica obbligatoria e non può essere ricaricata: non presentarla come mezzo di ripristino. Prima di consegnare un backup account, `verifyBackupBusiness` prova in memoria che ogni valore business sopravviva al gateway Zod e che i totali siano rappresentabili.

## Importazione di una condivisione

`decodeShareImport` accetta solo il contenitore corrente con `type: share`; rifiuta backup di qualunque owner, protocollo o copertura, formati V1/V2 (`LegacyVersionError`) e versioni future (`FutureVersionError`). Seleziona soltanto `library`, `routines` e `trainingCycles`; `prepareShareImport` aggiunge gli elementi mancanti, conserva quelli esistenti in collisione e non modifica gli altri dati né gli input. File oltre 64 MiB rifiutati prima della lettura.

- **MUST (CRITICAL, senza perdita):** verificare che i campi selezionati sopravvivano al gateway Zod prima che le collisioni nascondano i valori originali, e di nuovo sul risultato. In caso di perdita interrompere senza salvare.
- L'anteprima/commit deve invalidarsi se cambia sessione o baseline rilevante durante l'operazione.
- **MUST:** l'importazione controlla l'esito tipizzato `SyncResult` di `saveUserData`: il solo completamento della Promise non è prova di commit; `failed`/`rejected` arrestano il flusso, `local-pending` si dichiara solo come salvato localmente. Usare l'esito della specifica importazione, non uno stato di sync globale.
- **Account P4:** `importKindeOnlineShare`; anteprima e conferma con grant rilasciati, poi nuova verifica di sessione, revisione, Recovery e business prima di un singolo intento. Il file resta nel browser.
- Nel merge ospite → account il consenso legale ospite non è trasferibile: `legalConsent` resta quello già associato all'account; per un account nuovo serve una nuova accettazione esplicita.

## Esportazione CSV

`buildCsvFiles` in `src/lib/csvExport.ts` genera in modo deterministico dal dataset disponibile in memoria `allenamenti.csv`, `misurazioni.csv` e, quando presenti, `passi.csv` e `cardio.csv`. `Exporter.exportToCSV` orchestra esclusivamente l'avviso per lo storico vuoto e il salvataggio sequenziale, con annullamento che interrompe gli output successivi. `Exporter.downloadFile` aggiunge il BOM UTF-8 al contenuto CSV prima del salvataggio. È un export analitico tabellare: il CSV non ha la completezza del percorso Backup JSON cloud paginato e la UI non deve presentarlo come copia completa.

- **MUST:** I CSV includono il BOM UTF-8 per compatibilità Excel. Markdown, sorgenti e JSON restano UTF-8 senza BOM.
- **MUST:** Nuove metriche business da esportare devono essere mappate esplicitamente nel contratto tipizzato CSV oppure classificate deliberatamente come escluse.
- **MUST:** Le date business giornaliere usano `YYYY-MM-DD`; gli istanti evento separati usano ISO UTC.
- **MUST:** Un’operazione CSV multi-file termina soltanto dopo che tutti gli output previsti hanno concluso il proprio salvataggio o dopo un annullamento/errore esplicito.

## Condivisione selettiva

Il file di condivisione Schema 3 usa `buildShareExportData` (`src/lib/shareExport.ts`) e `createShareBackup`: contiene esclusivamente libreria, schede e cicli selezionati con le dipendenze necessarie; non include storico personale, nutrizione, biometria, consenso, owner, journal o prove di recupero. Guest e account riusano lo stesso builder e i selettori. L'account prepara il file soltanto dallo snapshot del realm verificato, con witness dello stesso owner e download esplicito; cambio snapshot, selezione o uscita dalla sezione invalidano il file temporaneo. Il file è leggibile: verificare i contenuti di esercizi e schede prima della condivisione. L'importazione segue la [sezione dedicata](#importazione-di-una-condivisione).

## Metadati e recovery del formato corrente

Gli export backup/share/emergency usano la factory e le versioni correnti di `src/lib/schemaEvolution.ts`. Il recovery raw cloud può conservare gli originali con `_schemaVersion`/`_sync`, ma lo snapshot business usa soltanto dati autenticati e normalizzati ed esclude tali metadati dal modello `UserData`.

I consensi importati non autorizzano il cloud o il trattamento account; leggere [Consenso salute](health-consent.md). Provenienza e witness device restano disciplinati da [Bozze e stato device](device-drafts.md); chiavi e ciphertext da [Archivio e cifratura](secure-storage.md). La verifica canonica è in [Verifica CI](ci-verification.md).

## CF-05 — JSON diritti Kinde candidato, non backup di ripristino (19/11/2026)

Dopo la revoca, `kindeCandidateRightsExport.ts` esporta solo i documenti cloud ancora leggibili, dopo verifica di sessione, CSRF, revisione e AEAD. Il JSON `thelogbook-cloud-rights-export` non attesta completezza, esclude bozze e journal locali e non è ripristinabile. I limiti cumulativo di scansione e finale del file (64 MiB ciascuno) bloccano senza troncare; il download non prova il salvataggio. La revoca non dipende dal backup.

## CF-05 — evidenze distinte prima della revoca Kinde (candidato 19/11/2026)

L’export esplicito P4 pre-revoca è di sola lettura e non ripristinabile. Entrambi i percorsi richiedono connessione, sessione e consenso validi e vault locale già sbloccato. **Solo dispositivo:** serve almeno una fonte locale reale; nessuna lettura dei documenti cloud o chiave ADK. **Cloud + dispositivo:** usare solo ADK `recovery-inspect` già emessa e conservare le fonti separate, senza fusione né atomicità tra loro. Riverificare l’accesso e la stabilità delle fonti dopo la serializzazione. Niente provisioning, commit, ACK o replay. Limite JSON 64 MiB senza troncare; lo stesso limite si applica alla scansione quando si legge dal cloud. Il file può contenere dati salute leggibili.

## CF-05 — preparazione di un Backup Schema 3 Kinde prima della revoca (candidato 19/11/2026)

Il backup `logbook-backup` Schema 3 richiede dati business verificati, scansione AEAD completa e copia locale coerente. P4 usa metadata sync 4; per i dettagli e i divieti P3 seguire il [contratto P4](account-online-sync.md). Intenti irrisolti, conflitti, dati corrotti o mancanti bloccano il backup, non giustificano una fusione delle evidenze. Il download non attesta disponibilità della copia.
