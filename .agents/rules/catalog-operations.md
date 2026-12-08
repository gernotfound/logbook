# Operazioni Catalogo Globale — TheLogBook

**Quando leggere:** cache catalogo, esercizi/alimenti, seeding, versioni manifest e rollback.
**Non inferire:** seed bundled vuoto è intenzionale; dry-run non è pubblicazione e versione catalogo non coincide con release PWA.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

## Struttura Firestore legacy — `global_catalog`

**Perimetro:** questa collezione e le sue Security Rules sono il contratto dell'adapter Firestore legacy (adapter ritirato nel candidato CF-09). Il [bootstrap pubblico](../../src/main.tsx) carica il catalogo soltanto da memoria, IndexedDB o seed tramite `getCachedCatalog()`; **non** avvia `syncStaticCatalog()` né una lettura Firestore. Le regole seguenti restano verificate dai test del vecchio backend, non attestano una fonte remota attiva nella PWA guest/Kinde. La pubblicazione del catalogo Static Assets segue un contratto separato e non è attivata da questo documento.

Il manifest indica i documenti dati della versione pubblicata; `exercises_v1` e `foods_v1` sono anche i riferimenti nominali del seed bundled, non un fallback da imporre a ogni pubblicazione. La forma è:

| Documento | Contenuto |
|---|---|
| `manifest` | Versione, data aggiornamento, `schemaVersion`, `docRefs` (punta ai documenti dati), `itemCounts` |
| valore di `docRefs.exercises` | `{ items: [...] }` — esercizi della versione pubblicata |
| valore di `docRefs.foods` | `{ items: [...] }` — alimenti della versione pubblicata |

### Regole Firestore

`global_catalog` consente al client soltanto `get` pubbliche di singoli documenti della collezione (`manifest` e riferimenti versionati). Query/`list`, accessi a sottocollezioni e scritture sono negati: il catalogo non richiede enumerazione e i documenti storici non devono essere scoperti tramite query. Questa restrizione riduce la superficie di abuso, **non** impedisce richieste ripetute a un documento noto né sostituisce App Check o i limiti di quota.

## Seed locali vuoti — policy "enforce manual input"

I file `src/lib/catalog/seedExercises.json` e `src/lib/catalog/seedFoods.json` sono **intenzionalmente vuoti**. L'app impone l'inserimento manuale o il download dal cloud per ridurre il bundle size.

### Fallback offline

`getCachedCatalog()` legge memoria e IndexedDB e, se non trova una cache valida, usa il seed locale **senza interrogare Firestore**. Nel candidato CF-09 il reader Firestore del manifest è stato ritirato: solo `syncStaticCatalog()` può tentare il refresh remoto, conservando la cache locale se l'asset manca, fallisce la verifica dei digest o scade il timeout. Con seed bundled vuoto e nessuna cache valida, il risultato contiene **array vuoti validi**, non un catalogo popolato. L'app non va in crash e i `customItems` dell'utente continuano a funzionare. Un'eccezione di lettura IndexedDB viene ritentata una volta; se fallisce nuovamente, il seed è soltanto un fallback temporaneo in memoria, senza sovrascrivere la cache esistente su disco. Un accesso successivo può riprovare a leggere la cache.

## Validazione degli input e preparazione del catalogo statico

`scripts/catalog-seed-validation.mjs` conserva la validazione condivisa degli input JSON: array non vuoti,
ID e nomi validi, identità non duplicate, macronutrienti finiti e non negativi e dimensione
massima di 800.000 byte. È usata da `scripts/build-static-catalog.mjs`, che aggiunge
le verifiche specifiche del formato statico immutabile.

Lo script amministrativo `scripts/seed-catalog.mjs`, che scriveva `global_catalog` su
Firestore tramite Firebase Admin, è stato ritirato: non è un percorso del client guest,
né una via alternativa per pubblicare il catalogo Cloudflare.
La pubblicazione del catalogo statico rimane **separata**, non automatica e soggetta
alla verifica di provenienza, formato, manifest e origin descritta più avanti.

**MUST:** conservare i test negativi di validazione (vuoti, duplicati, macronutrienti
invalidi, dimensioni e schema) e il vincolo di manifest scritto per ultimo nel
builder statico. I seed bundled intenzionalmente vuoti non autorizzano una
pubblicazione di catalogo vuoto.

## Freschezza e pubblicazione nel client

Il numero del catalogo/manifest è indipendente dalla release PWA e non va incrementato per un bump di `package.json`. La sola versione non certifica una cache completa: il client confronta anche schema, riferimenti e conteggi. Il seed locale con versione `1.0.0` non impedisce il download di un manifest popolato con la stessa versione. Documenti mancanti, conteggi diversi e ID non validi/duplicati mantengono la cache precedente senza marcarla aggiornata; una successiva sincronizzazione può riprovare. I download concorrenti nello stesso contesto JavaScript condividono un'unica richiesta tramite `syncInFlight`; non è prevista una deduplicazione tra schede o dispositivi distinti.

**Nel percorso account Firebase legacy non montato**, `DB.loadCloudPayload()` avvia in parallelo il refresh del catalogo statico e la lettura del documento root Firestore. Prima di risolvere la libreria e pubblicare lo stato idratato, il caricamento attende l'esito del catalogo: quando sono arrivati nuovi esercizi/alimenti li usa immediatamente, evitando uno stato UI costruito da una cache precedente.
Offline, in caso di timeout o errore remoto, usa il catalogo locale/seed; non scrive alcuna modifica di catalogo nel journal dell'utente. La modalità guest continua a utilizzare la cache locale senza avviare da sola letture Firestore, come previsto dalla policy di accesso ospite. I client già aperti verificano la freschezza durante le normali hydration (incluso il ritorno in foreground), senza listener realtime.
`persisted: false` indica che l'aggiornamento remoto è disponibile in memoria ma il salvataggio IndexedDB è fallito; `updated: true` da solo non attesta durata dopo il riavvio. Gli omonimi con ID distinti restano visibili; su collisione di ID il custom locale ha precedenza. I test `guest_bootstrap_lifecycle` e `training_exercises_library_ui` verificano i percorsi guest e di ripristino esercizi con una cache persistita e memoria inizialmente vuota; non certificano invece il comportamento su dispositivi reali o tutte le gare multi-scheda.

## Boundary catalogo locale e adapter statico (candidato CF-09, 08/12/2026)

`src/lib/catalog/catalogService.ts` resta limitato a memoria, IndexedDB, seed e validazione: non inizializza Firebase o il network. Il loader account Firebase storico `tests/fixtures/firebaseReplica/cloudPayloadLegacy.ts` ora usa `src/lib/catalog/staticCatalogAdapter.ts` al posto del reader Firestore ritirato. Il refresh statico verifica provenienza same-origin, digest sui byte, tipo di risposta, dimensioni, conteggi, ID e macro; mantiene timeout totale e coalescing. Una cache locale non viene sostituita da un asset incompleto, da un errore o da un risultato dopo timeout. La lettura account root/mesi rimane per ora Firestore e non è il nuovo backend Kinde/D1.

**MUST:** i test del loader devono intercettare il vero modulo `staticCatalogAdapter`, non simulare un'esportazione su `catalogService`. Le regressioni dell'adapter statico verificano anche il no-op e il fallback offline; quelle del loader conservano il controllo di lettura coerente prima della pubblicazione della libreria. La PWA pubblica continua a leggere soltanto il catalogo locale/seed. Asset reali non vuoti e contenuti con licenze approvate non sono attestati come distribuiti: non attivare il refresh nella UI pubblica senza le verifiche di pubblicazione seguenti.

## Candidato Static Assets Cloudflare — CF-04 (26/11/2026)

`scripts/build-static-catalog.mjs` prepara, **senza pubblicare**, un
pacchetto statico da due file JSON espliciti e non vuoti. Il comando
`npm run catalog:static:prepare -- --dry-run --version=candidate-1
--updated-at=2026-11-26T10:00:00.000Z --exercises=... --foods=...`
valida gli input e mostra manifest e riferimenti senza scrivere file.
Per produrre un pacchetto **in una nuova directory di staging** occorrono
anche `--out-dir=...` e `--confirm-version=candidate-1`; una directory
esistente viene rifiutata. Le due risorse immutabili vengono scritte
prima di `manifest.json`. Un output parziale dopo un errore I/O **non**
è pubblicabile e deve essere scartato/ripreparato, mai recuperato
interpretando un file incompleto come manifest valido.

Il manifest JSON mantiene `schemaVersion=1`, `docRefs` e `itemCounts` e
aggiunge `digests` SHA-256. I riferimenti sono nomi di file
`<tipo>_<versione>_<sha256>.json`; ciascun file contiene `{ "items": [...] }`.
L'impronta rileva incoerenze fra manifest e file, **non** autentica
crittograficamente chi ha pubblicato il manifest: il confine di fiducia
resta la distribuzione della stessa origin sottoposta a review.
Il formato non trasforma versioni di release PWA in versioni catalogo.
L'adapter `src/lib/catalog/staticCatalogAdapter.ts` è richiamato dal solo loader account Firebase legacy **non montato nella PWA pubblica**: legge `/catalog/manifest.json` senza cache HTTP e i documenti
versionati dalla stessa origin senza credenziali, controlla nomi,
impronte sui byte esatti, tipo di risposta, dimensioni, conteggi,
identità e macronutrienti prima di aggiornare IndexedDB. Errori,
offline, timeout o contenuti HTML restituiti al posto di JSON conservano
il catalogo locale completo. `persisted: false` mantiene il significato
di aggiornamento disponibile in memoria ma non durevole.

**MUST prima dell'attivazione:** verificare provenienza, licenze e
contenuto del catalogo reale non vuoto; predisporre e revisionare
gli asset immutabili in `public/catalog/` conservando quelli ancora
referenziati; pubblicare il manifest solo dopo i file; verificare su
origin Cloudflare risposte JSON, cache header, digest e fallback PWA;
infine sostituire il solo chiamante compatibile e provare guest,
account Kinde e offline/Safari. Il candidato non introduce dati nel
deploy corrente, non modifica Firestore e non fornisce ancora un
catalogo pubblico. Un rollback ripunta il manifest a file storici
effettivamente presenti: non sovrascrivere file immutabili per lo stesso
nome né cancellare versioni ancora referenziate.
