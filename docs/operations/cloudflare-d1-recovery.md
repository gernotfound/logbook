# CF-08 — Continuità, sicurezza e recuperabilità essenziale

**Perimetro corrente (PO 06/12/2026, aggiornato 23/12/2026):** il rollback storico D1 ordinario o selettivo è ritirato; unica eccezione il [ripristino d’emergenza](#ripristino-demergenza-della-d1-applicativa) della sola D1 applicativa. Per il resto le diagnostiche rimaste nel codice non costituiscono un piano di implementazione. Il registro Recovery resta una risorsa di sicurezza, non un database di backup. Continuità essenziale, custodia chiavi e valutazione del rischio rimangono obbligatorie.

**Stato: guida operativa di sicurezza.** Il [rollout del guard identità](cf03-recovery-identity-rollout.md) è completato in fase armed; usare i gate e il readback del provider corrente. Il cutover fitness v2 è stato autorizzato e distribuito il 12/12. Le prove a freddo qui sotto riguardano fixture sintetiche, non una nuova apertura da eseguire. Continuità delle decisioni irreversibili e recuperabilità essenziale restano da attestare per l'accettazione funzionale completa e per eventuali nuove operazioni protette.
Perimetro: backend Workers/D1, registro di revoca indipendente e
chiavi cloud. Fonte degli invarianti: `AGENTS.md`,
`.agents/rules/backup-and-portability.md`,
`.agents/rules/secure-storage.md` e [Recovery: lavori aperti](current-guide.md#lavori-ancora-aperti).

**Programma Production (30/11/2026):** la D1 applicativa e la D1 Recovery
indipendente sono entrambe Production, non ambienti di prova. Le esercitazioni
di perdita, restore, crash e owner concorrenti avvengono in SQLite/Worker
locali o CI con dati sintetici. Su Cloudflare sono consentiti soltanto
inventari e verifiche non distruttive; nessuna nuova D1 test/staging.
Le prove locali di immagini obsolete mostrano perché un ripristino grezzo non basta; la sola procedura ammessa è quella [d’emergenza](#ripristino-demergenza-della-d1-applicativa).

## Preflight corrente — registro armed, non baseline sigillata

Verificare il ledger/schema della coppia Production con il gate release corrente e il registro/Worker con il controllo combinato armed qui sotto. Non usare bookmark, conteggi aggregati o assenza di eventi Audit Logs come prova di recuperabilità o continuità.

## Controllo combinato D1 + Worker

Il controllo `npm run verify:cloudflare:identity-recovery -- <fase>` (fase corrente `armed`, non `inert`)
richiede credenziali di sola lettura **separate** per Worker
(`CLOUDFLARE_API_TOKEN`) e D1 (`CLOUDFLARE_D1_READ_TOKEN`).
Per le fasi `pinned`, `auth-gate-only`, `armed`, impostare anche
`LOGBOOK_EXPECTED_RECOVERY_GENERATION` tratto da una fonte
autenticata indipendente. Il CLI **non** accetta più il solo valore
d'ambiente per le fasi aperte: prima di ogni richiesta provider verifica
un documento Ed25519 firmato dal custode esterno con
`LOGBOOK_RECOVERY_PIN_ATTESTATION_FILE`, usando la chiave pubblica
DER/SPKI base64 custodita indipendentemente
(`LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI`) e un minimo monotono esterno
(`LOGBOOK_RECOVERY_MINIMUM_GENERATION`). Il file JSON contiene solo
`format`, `databaseId`, `generation` e `signatureBase64`, con
`format=thelogbook-cf08-recovery-pin-v1` e il database Recovery Production
canonico. Il messaggio firmato, UTF-8 byte per byte, è costituito da
`TheLogBook:CF08:recovery-pin:v1`, newline LF, UUID Recovery, LF,
generazione decimale canonica (almeno 2), LF finale. Il verificatore non
produce firme e non legge chiavi private.
Una firma valida **non dimostra** che la chiave pubblica sia quella del
custode, che il minimo sia stato conservato contro i rollback, che la
custodia/backup siano recuperabili o che un successivo restore sia sicuro.
Il custode deve attestare questi vincoli separatamente; non archiviare
materiale privato nel repository, nei runner o in Cloudflare.
La fase `inert` non richiede questa attestazione.

**Rilascio API/Kinde/frontend dopo l'attivazione:** anche
`scripts/check-cloudflare-release-recovery.mjs`, invocato dai workflow
privati, richiede ora `LOGBOOK_RECOVERY_MINIMUM_GENERATION` **separato**
da `LOGBOOK_RECOVERY_RELEASE_GENERATION`, oltre alla firma e alla chiave
pubblica autenticata. Il minimo è una copia operativa di un registro monotono
custodito indipendentemente: non inferirlo dal documento firmato, dalla D1
o dalla generazione attesa. Una firma valida su una generazione precedente
non può superare il controllo se il minimo originale è avanzato.
La semplice presenza della variabile GitHub non prova la custodia
anti-rollback del registro originale; il gate di rollout resta distinto.
Input parziali/malformati bloccano prima di leggere o modificare provider;
la fase sigillata `inert` resta senza input di pin. Nessuna nuova prova della
KEK è richiesta o autorizzata da questo intervento.

Il controllo usa esclusivamente `SELECT` sulla D1
Recovery Production canonica, con due letture che racchiudono la verifica
delle versioni attive di AuthGate e Kinde (inclusi pin e flag).
Il testimone aggregato include owner, somma `change_seq`, cutoff, cutoff
finalizzati e deny account, così un cambiamento osservabile delle decisioni
tra le letture blocca il readback anche con `mode/generation` invariati.
Le due credenziali devono essere distinte, con scope effettivi controllati
dall'operatore; questo non prova autenticità del pin o della storia esterna.
L'aggregazione richiede la lettura delle revisioni owner e può consumare
budget D1 proporzionale alla numerosità; errore/quota comporta STOP.
Non modifica la D1, i binding, i secret o il percorso fitness.

Il risultato di coerenza è marcato `operationalReadiness=not-attested`.
Controlla monotonia della generazione attesa e rifiuta pin assente,
replay di una generazione precedente, registry sigillato con guard armato,
cambiamento dello stato tra le due letture e indisponibilità del provider.
**Non** garantisce un snapshot atomico cross-D1, che i dati non cambino
tra due letture identiche (ABA), un backup indipendente completo o un
restore senza perdita di dati per altri owner. Non tornare alla baseline sigillata per ottenere un esito positivo.

## REST-1 — ritiro degli strumenti di rollback storico

Le diagnostiche di census/preflight storico e confronto integrale di due coppie SQLite erano destinate a un protocollo di rollback mai attivato e sono ritirate dal candidato #1707. Il controllo statico dei writer e dei moduli D1 rimane un gate di revisione delle mutazioni: non è una barriera di rollback, non attesta quiescenza, e conserva la verifica obbligatoria di `verify:m8` senza eccezioni. Rimossi dal suo inventario esclusivamente il census e i relativi riferimenti. Le prove storiche nelle PR #1700/#1702 mostrano perché un rollback può perdere scritture confermate e decisioni indipendenti; mantenere i test negativi sui guard effettivi. Le verifiche di schema/ledger, integrità delle singole copie, inventario delle tabelle di erasure e guard runtime non dipendono da quei diagnostici.

## REST-1/4 — integrità e custodia di eventuali copie per incidenti (non rollback)

**Nessun export Production eseguito o autorizzato.** Le verifiche qui mantenute sono diagnostiche di integrità, utili soltanto se la strategia di continuità essenziale approvata richiederà copie indipendenti. Non prescrivono un ciclo di export, snapshot storici, replay, doppio writer o ripristino. L'export SQL D1 è un'operazione provider con possibili interruzioni delle query: se necessario, valutare separatamente impatto, permessi, provenienza e consistenza dei dati, senza trasformarlo in un lavoro di rollback.

Per eventuali copie autorizzate: custodia cifrata e autenticata, credenziali minime, retention e distruzione controllata, recuperabilità delle chiavi indipendente dal provider. Non duplicare la KEK nel pacchetto di backup; nessun segreto, dump o dato utente in GitHub, CI, chat o log. Se si usa il formato firmato esistente, il minimo `checkpointSequence` e la chiave pubblica trusted devono provenire da una fonte indipendente; non dedurli dagli archivi. Firma e hash non attestano completezza, coerenza cross-D1, disponibilità delle chiavi o recuperabilità operativa.

`node scripts/verify-cloudflare-recovery-archive-integrity.mjs
<attestazione.json> <app-archivio-cifrato> <recovery-archivio-cifrato>`
usa solo file **già forniti dall'operatore**, localmente e senza rete, e
richiede:
- `LOGBOOK_RECOVERY_ARCHIVE_TRUSTED_SPKI`: chiave pubblica Ed25519 SPKI
  DER/base64 autenticata fuori da GitHub/Cloudflare;
- `LOGBOOK_RECOVERY_ARCHIVE_MINIMUM_SEQUENCE`: checkpoint minimo
  anti-rollback custodito indipendentemente;
- `LOGBOOK_EXPECTED_RECOVERY_GENERATION`: generazione esterna
  attesa del registro (la baseline sigillata è `1`).

L'attestazione JSON firmata contiene **esattamente**: `format`
(`thelogbook-cf08-archive-integrity-v1`), `appDatabaseId`,
`recoveryDatabaseId`, `recoveryGeneration` (decimale canonico),
`checkpointSequence` (decimale canonico), `app` e `recovery`
(ciascuno con `sha256` esadecimale lowercase e `bytes` intero positivo),
e `signatureBase64`. Il messaggio firmato, UTF-8 con LF, è la sequenza:
`TheLogBook:CF08:archive-integrity:v1`, UUID app, UUID Recovery,
generazione, checkpoint, SHA app, byte app, SHA Recovery, byte Recovery,
ognuno seguito da LF. La firma è Ed25519 sul messaggio, non su JSON
serializzato. I digest sono quelli dei **file cifrati** (non della D1
originale in chiaro). Questo schema evita di impegnare path locali,
ma non prova il metodo di cifratura o la disponibilità delle chiavi.
Un checkpoint firmato non è un pin di accesso per i Worker: il verificatore
di pin `verify-cloudflare-recovery-pin-attestation.mjs` ha scopo e dominio
di firma differenti.

L'esito positivo è soltanto `signed-archive-bytes-match-only` con
`operationalReadiness=not-attested`: il verificatore tiene aperti entrambi
i file fino al termine, richiede file regolari senza hardlink (`nlink=1`),
identità fisiche distinte, contenuti differenti e digest/stato stabili
durante la lettura. Il controllo verifica inoltre che il **percorso**
continui a individuare l'inode aperto: una sostituzione con `rename`
può lasciare invariato il descrittore mentre il nome punta ad altri
byte. I test esercitano questa sostituzione con un descrittore reale.
Il confronto dei due stati rimane puntuale: **non sostituisce la
quiescenza del filesystem né blocca rinomine concorrenti** fra controlli.
Questo blocca il riuso accidentale dello stesso archivio
sotto due nomi, **ma non certifica** che i due file provengano davvero dalle
rispettive D1 o siano copie indipendenti custodite fuori dal provider.
Firma e hash non provano completezza, decrittabilità, consistenza cross-D1 o custodia esterna. Non costituiscono un percorso di rollback.
La prova con copie **sintetiche** in
`cf08-recovery-archive-integrity.node.mjs` attraversa schema SQLite
corrente, apertura a freddo, checksum e replay, senza toccare Production.

**Gate per riaprire accesso dopo un guasto:** verificare identità e integrità del dato corrente, chiavi, sessioni/owner, consenso e decisioni irreversibili, disponibilità e limiti del provider. Non usare un archivio storico per riaprire accessi. Se non è possibile attestare il dato corrente, bloccare e preservare le evidenze; valutare il recupero sicuro con il responsabile e il PO. Nessuna firma o confronto di snapshot autorizza un Time Travel. La recuperabilità essenziale e gli obiettivi RPO/RTO devono essere valutati prima del GO, senza inferire recuperabilità da questi strumenti.

## REST-4 — verifica fisica e dello schema della coppia SQLite a freddo

Il verificatore `scripts/check-cloudflare-recovery-sqlite-snapshot.mjs`
opera **solo su due file SQLite locali gia' ricostruiti, in chiaro e
sotto controllo del custode**, non sui dump SQL remoti, ne' sui pacchetti
7z cifrati. Non esegue export, decrypt, import o upload e non accede
ai segreti. Usarlo esclusivamente nell'ambiente locale isolato del
custode, senza inviare i file a CI, chat, GitHub o provider esterni.

Comando in quell'ambiente:

```sh
LOGBOOK_EXPECTED_RECOVERY_GENERATION=3 node scripts/check-cloudflare-recovery-sqlite-snapshot.mjs /percorso/app.sqlite /percorso/recovery.sqlite
```

La generazione **deve provenire dall'autorita' esterna**, non essere
letta e accettata automaticamente dalla stessa copia sotto verifica.
**Usare solo due file SQLite checkpointed e chiusi**, senza writer attivi
o file ausiliari `-wal`, `-shm`, `-journal`: un lettore SQLite
`readOnly` può vedere modifiche committate presenti nel WAL anche se il
file principale non cambia. Il verificatore rifiuta questi sidecar prima
dell'apertura e durante il controllo finale di entrambi gli archivi;
non può però certificare l'assenza di una modifica transitoria fra le
due osservazioni, né la provenienza completa del file. I custodi devono
garantire la quiescenza nella procedura di copia.
Lo script apre entrambe le immagini in modalita' read-only, esclude
link simbolici e file identici, verifica `integrity_check` SQLite,
vincoli FK e schema completo contro tutte le migrazioni locali
applicativa/Recovery. Il readback Production mostra inoltre due tabelle
create dal provider, `_cf_KV` e `d1_migrations`: non si ignorano
indiscriminatamente. Il loro SQL deve corrispondere al DDL del provider
attualmente verificato. Per ciascun database, le righe ordinate di
`d1_migrations` (ID e nome) devono corrispondere senza lacune al manifest
locale completo delle migrazioni. Un dump che omette i metadati D1 fallisce chiuso: non
ricostruire artificialmente un registro di migrazioni per farlo passare.
Il formato interno del provider potrebbe cambiare e richiedere una
nuova verifica esplicita, senza allentare automaticamente il gate.
Richiede `recovery_control.mode='sealed'`
con generazione esatta; un registro aperto non prova quiescenza.
Per evitare falsi 'verdi' rifiuta schema mancante, extra, alterato,
D1 scambiate, copia danneggiata, generazione errata o file cambiato
durante la lettura. Non stampa dati degli utenti, chiavi o percorsi.

L'esito e' **sempre**
`offline-sqlite-physical-and-schema-integrity-only` con
`operationalReadiness=not-attested`; serve in aggiunta alla firma
degli archivi cifrati, non la sostituisce. Il test CI
`cf08-sqlite-cold-snapshot.node.mjs` dimostra sullo schema corrente
che una coppia SQLite **integra** puo' comunque avere perso un nuovo
principal identity-only creato dopo il bookmark, senza che
`integrity_check` o schema lo rivelino. Restano necessari:
provenienza e integrità del dato corrente, custodia e recupero chiavi,
consistenza cross-D1, revoche e sessioni, RPO/RTO e autorizzazione distinta.
Il replay delle scritture post-snapshot non è un requisito attivo.
Il file SQLite ricostruito e' in chiaro: non conservarlo come backup
definitivo; proteggere lo spazio di lavoro e la sua cancellazione
secondo il piano del custode ancora da approvare.

## Decisione tecnica sul tipo di recupero

| Caso | Capacità attuale | Condizione di sicurezza |
| --- | --- | --- |
| Rollback D1 completo con Time Travel | Cloudflare sovrascrive **in place** tutto il database e interrompe le query in corso; non è un restore selettivo | **SOLO EMERGENZA** (PO 23/12/2026), con la [procedura dedicata](#ripristino-demergenza-della-d1-applicativa); mai per annullare un rilascio o un errore del singolo utente |
| Ripristino del solo owner A lasciando B intatto | Non è una funzione di Time Travel; non esiste una pipeline infrastrutturale approvata nel repository | **NON SUPPORTATO** come recupero storico server-side. Nemmeno l'utente può ricaricare un backup da file |
| Import di backup volontario sul dispositivo | Ritirato (PO 23/12/2026): il backup JSON è solo consultabile | **NON SUPPORTATO** |
| Perdita del binding KEK | La D1 conserva soltanto ADK *wrappate*; il nome del secret non ne prova il valore | Soltanto copia indipendente verificata della **stessa** KEK può recuperare le ADK ancora valide; secret assente/diverso: bloccare, non rigenerare |

## SEC-1 — Registro custodia e recuperabilità KEK (senza ripetere prove già accettate)

Questa sezione prepara una verifica, **non autorizza ad accedere, copiare,
esportare, sostituire o ruotare `CLOUD_ACCOUNT_KEK_V1`**. I test sintetici `tests/cloudflare/cf05-cloud-key-http.node.mjs` usano soltanto
una KEK fittizia e copie SQLite effimere della D1 applicativa e del registro
Recovery indipendente. Dopo la chiusura delle sorgenti, il Worker candidato
recupera l'ADK esistente, i documenti root e shard cifrati e la ricevuta
esatta: i ciphertext vengono verificati AEAD anche contro owner e path errati,
corruzione e cross-account. Il replay deve lasciare una sola ricevuta senza
creare una nuova issuance; con KEK assente, diversa o corrotta rifiuta ogni
rilascio e mantiene byte/ledger. Non prova una copia custodita fuori da
Cloudflare né l'identità della KEK Production.

### Esercitazione riproducibile con sole fixture

Il comando `node --test --test-name-pattern='REST-4/SEC-1' tests/cloudflare/cf05-cloud-key-http.node.mjs` genera chiavi casuali e dati fittizi locali. Non richiede credenziali. Il test usa il codice dei Worker con SQLite, un limiter simulato e sessioni emesse localmente. Il secondo processo riceve due archivi cifrati, le chiavi sintetiche necessarie e testimoni di confronto. Non riceve l'ADK di origine, sessioni in chiaro o chiavi di firma.

1. Verifica firma della coppia, sequenza minima, autenticità degli archivi, DDL, ledger e registro sigillato alla generazione 3. La chiave degli archivi è distinta dalla KEK.
2. Verifica la firma indipendente del pin 4. **Solo sulle copie sintetiche temporanee** la fixture invalida le credenziali precedenti, crea sessioni nuove e simula la riapertura. Registro sigillato, pin superato, altro owner e KEK errata devono impedire le rispettive operazioni.
3. Il gateway v2, AuthGate e l'API rileggono la chiave esistente e i byte effettivi di root, storico e nutrizione. Il test verifica AEAD e ricevuta contro i testimoni, richiude l'ammissione e confronta righe di chiavi, emissioni, documenti e ricevute. La directory temporanea viene rimossa a fine test.

### Primo campione e custodia

**Registro delle evidenze SEC-1 (05/12/2026, aggiornato dopo la conferma del custode; fonte operativa canonica per C3):**

| Prova | Stato e fonte | Condizione per riaprirla |
| --- | --- | --- |
| **SEC-1A — recupero software** | **PASS su dati sintetici**, con KEK fittizia, due D1 SQLite isolate, ADK, documenti, ricevute, fallimenti e riapertura a freddo. [PR #1592](https://github.com/gernotfound/logbook/pull/1592), [CI exact-SHA #46490007490](https://github.com/gernotfound/logbook/actions/runs/46490007490); il test `REST-4/SEC-1` documenta il percorso esteso. Non è una prova sul secret live. | Solo per modifiche pertinenti a contratto crittografico, schema, recovery o codice che invalidino questi test; non a ogni PR o deploy. |
| **SEC-1B — disponibilità della copia esterna** | **CONFERMATA DAL PROPRIETARIO il 05/12/2026**: copia accessibile riservatamente fuori da Cloudflare, senza comunicare posizione o valore. È una dichiarazione del custode, non prova di custodia futura continua. | Solo se la copia diventa indisponibile, cambia custode/procedura o emergono evidenze contrarie; non richiedere nuove conferme di routine. |
| **SEC-1C — identità della KEK Production** | **VERIFICATA PERSONALMENTE E DICHIARATA DAL CUSTODE/PO** (05/12/2026): il proprietario comunica di aver già controllato più volte che la copia KEK è quella corretta e **non autorizza altre ripetizioni per routine**. **Limite della fonte:** gli agenti non hanno osservato una prova crittografica live SEC-1C né ricevuto evidenza verificabile indipendente; il binding `secret_text` conferma solo nome e tipo. La dichiarazione viene accettata operativamente senza trasformarla in un test tecnico PASS. | **NON ripetere** per passaggio di chat, nuova PR, aggiornamento `main` o C3 ancora parziale. Solo cambio/rotazione della KEK, copia persa o compromessa, nuova evidenza contraria o specifica richiesta successiva del PO possono riaprire la valutazione, senza automatismi. |
| **SEC-1D — ripristino documentale Production** | **NON COLLAUDATO**: la prova sintetica non dimostra il recupero dei dati Production. | Un solo collaudo circoscritto su campione autorizzato quando esiste davvero, senza creare dati sanitari per far passare il preflight. |

**Regola anti-duplicazione (decisione PO più recente del 05/12/2026):** non ripetere **A**, **B** né il confronto **C** dichiarato dal custode. **Non chiedere nuovi token Cloudflare, accesso remoto, copie della KEK o una cerimonia SEC-1C** per sanare un'assenza di log dell'agente. La distinzione tra attestazione del custode e prova live indipendente rimane documentata per audit; non basta a dichiarare il ripristino D1 o il GO fitness. SEC-1D (recuperabilità documentale), pin indipendente, sicurezza Recovery e gli altri gate C3 restano distinti. La storia post-bookmark non è più un requisito di implementazione. Qualsiasi nuova azione su chiavi, Worker, D1 o Recovery richiede necessità tecnica reale e relativo mandato.

### SEC-1C — confronto già attestato dal custode

Non ripetere la cerimonia, attivare bundle/entrypoint alternativi o richiedere token, password o chiavi per routine. Il Worker ordinario non espone SEC-1C. Rivalutare SEC-1C solo in presenza di fatti invalidanti e mandato specifico, sul codice e provider correnti. Una prova di corrispondenza della copia non dimostra recuperabilità documentale o continuità; nessun valore segreto in chat, CI o Git.

**Precondizioni per un eventuale collaudo autorizzato di recuperabilità documentale (SEC-1D, distinto da SEC-1C):**

1. Identificare tramite readback autorizzato, senza valori segreti, Worker API
   Production, secret binding `secret_text`, D1 app, D1 Recovery, ledger,
   generazione del registro, versioni Worker e stato delle route pubbliche.
   Il solo nome/tipo del binding attesta presenza, non integrità o recupero.
2. Riutilizzare la dichiarazione del custode del 05/12/2026 sulla disponibilità
   di una copia fuori da Cloudflare, senza richiederla nuovamente in assenza
   di fatti che la invalidino. Prima dell'operazione occorre **comunque**
   accertare custodia cifrata, autenticità della copia e disponibilità anche
   in caso di indisponibilità Cloudflare; la dichiarazione da sola non prova
   tali proprietà né la corrispondenza con il secret Production.
   Non incollare mai materiale, password, fingerprint della chiave o
   screenshot sensibili in issue, chat, runner CI o file Git. Una copia della
   D1 non è una copia della KEK.
3. Definire un owner di prova e una ADK **già emessa**, con documenti
   sintetici autenticati (root e shard) e prova della loro provenienza
   dalla medesima generazione. Il collaudo che scrive dati fittizi su
   Production rientra nei [lavori ancora aperti](current-guide.md#lavori-ancora-aperti) e necessita del suo GO
   operativo. Se mancano ciphertext/ADK preesistenti, la prova della copia
   riguarda soltanto i nuovi campioni e non attesta recuperabilità storica.
4. Approvare esplicitamente operatore, perimetro dei record sintetici,
   trasferimento protetto verso un ambiente effimero isolato, nessun accesso
   di rete dall'ambiente di prova, politica di audit senza byte segreti,
   distruzione controllata delle copie di lavoro e criterio STOP.

**Esecuzione proposta, solo dopo GO:** usare una copia *già custodita* e
autenticata della KEK in un ambiente di verifica isolato, senza esporla
all'agente, al repository, a GitHub Actions o ai log. Usare una copia
controllata dei soli envelope e ciphertext sintetici autorizzati, lasciando
inalterati Worker e D1 Production. Il verificatore deve attestare, senza
pubblicare chiavi o salute in chiaro: (a) identità della ADK recuperata
rispetto al testimone acquisito prima della simulazione di perdita;
(b) autenticazione AEAD di root e shard con owner/path/versioni corretti;
(c) diniego con copia errata/corrotta e secret assente, senza nuove chiavi,
INSERT, ACK o alterazione dei dati; (d) controllo del ledger di issuance e
del registro Recovery; (e) durata e SHA del verificatore. La corrispondenza
è una **prova crittografica di recupero per quegli envelope**, distinta
dall'attestazione amministrativa della custodia esterna e dal recupero
generale di dati non sincronizzati o già cancellati.

**STOP immediato:** copia indipendente assente/non autenticata, provenienza
incerta, versioni/ledger divergenti, sessione o revoca incoerenti, permessi
eccessivi, accesso inatteso a dati reali, errore AEAD, output sensibile,
impossibilità di distinguere errore da risposta persa o qualunque rischio
per i record Production. Non ritentare creando un'altra ADK, modificando
il secret live o facendo rollback Time Travel. Preservare l'originale,
mantenere bloccati i percorsi non attestabili, annotare soltanto esito tipizzato e
metadati non sensibili, tornare al PO per un nuovo GO. In mancanza della
stessa copia originaria, **il codice non può ricostruire la KEK**.

**SEC-4 — Rotation futura, separata:** l'envelope e la D1 correnti
accettano soltanto `keyVersion=1` e vietano UPDATE. Un'eventuale V2
richiede prima progettazione e autorizzazione: decoder multi-versione
fail-closed; KEK v1 e v2 custodite indipendentemente; nuovo formato e
migration additiva; rewrap per owner con CAS, checkpoint riprendibile e
verifica AEAD della stessa ADK dopo ogni write; test locali di crash fra
read/rewrap/commit/ACK, concorrenza, revoca ed erasure; inventario completo
dei key version prima del retirement. Non dismettere v1 prima della prova
che **nessun** envelope ancora recuperabile ne dipende. Nessuna di queste
operazioni è implementata o autorizzata dalla presente sezione.

Il test `an obsolete database image loses a second owner session despite unchanged independent health floors` dimostra su SQLite e sessioni reali del boundary trusted che una copia obsoleta può perdere la sessione dell'owner B senza alterare i floor sanitari. Il censimento storico è stato ritirato; la regressione negativa conserva l'evidenza del rischio.

## REST-2 — prove negative da conservare (rollback storico non supportato)

Le fixture `cf08-independent-owner-fence.node.mjs` e `cf08-restore-preflight.node.mjs` hanno mostrato che il rollback fisico della sola D1 app può nascondere identità/sessioni o ACK successivi, oppure riabilitare un CAS annullato senza cambiare il floor indipendente. Queste prove motivano il ritiro del rollback storico: non sono un invito a costruire un replay. Conservare le regressioni pertinenti a fail-closed, revoca/erasure, isolamento, lease, lost ACK e dati corrotti; non eliminare i test di sicurezza insieme a un percorso operativo ritirato.

## Regole di blocco prima di qualsiasi prova provider

- Identificare target e permessi; app D1 e Recovery sono entrambe Production, non ambienti di prova. Nessun reset, restore storico, nuova risorsa, unseal, modifica IAM/KEK o cancellazione deriva da questa guida.
- In un incidente: chiudere gli ingressi sensibili e sospendere nuovi job quando le prove non sono disponibili; non confondere pausa/fail-closed con annullamento di effetti in volo. Preservare dati ed evidenze, riconciliare decisioni durevoli e riparare in avanti con il pin e i floor correnti. Nessuna riattivazione di account, consenso o ADK eliminati; nessun ACK o complete inventato.
- Verificare schema/ledger, integrità, isolamento, disponibilità delle chiavi, diritti, versioni e quote. Guasto, drift, perdita di prova o dati incoerenti bloccano riapertura, non autorizzano inizializzazione vuota.
- Definire con il PO obiettivi di disponibilità e recuperabilità adeguati al rischio, capacità effettiva del provider, escalation e procedura di incidente; validare con fixture locali/CI e verifiche non distruttive autorizzate. Time Travel non è un rollback software: è ammesso solo con la [procedura d’emergenza](#ripristino-demergenza-della-d1-applicativa) e GO puntuale.

## Continuità essenziale e accettazione finale

**Limite già dimostrato, non nuova regressione:** `CF-08 limitation: an intact older Recovery image can match the pin but lack a later irreversible denial` in `tests/cloudflare/cf08-independent-owner-fence.node.mjs` prova che una copia integra con la stessa generazione può perdere un deny successivo e superare il controllo del pin. Un pin firmato, i conteggi stabili e un readback riuscito non sono una prova di conservazione delle future decisioni. Non eliminare la regressione negativa né riaprire il rollback storico per aggirarla.

**Protezione complementare, non backup:** le decisioni già accettate nel D1 applicativo corrente conservano il blocco del consenso o del principal anche se il solo registro Recovery perde le righe successive nella stessa generazione. La regressione sintetica `current application D1 denies accepted erasure decisions after isolated Recovery record loss` esercita i Worker privati HTTP e AuthGate reali in modalità v2 (fixture SQLite), due decisioni (revoca sanitaria e richiesta cancellazione account accettata), una Recovery SQLite integra ma precedente alle decisioni, rifiuto di chiavi/sync/scritture e sessione account, più un owner estraneo che ottiene chiave, controllo e commit con lo stesso payload valido. Non esercita il gateway pubblico in questa regressione; le suite hosted dedicate coprono quel confine. Non è un'operazione Production né una funzione di ripristino. Il caso con decisione incompleta cross-D1 o perdita di tutte le testimonianze resta distinto: nessuna prova di RPO 0, nessuna autorizzazione automatica C3/C5 o C6. Conservare il controesempio precedente.

**Decisione interrotta con Recovery corrente:** la regressione sintetica `fitness v2 preserves an independent erasure block and can reconcile a rejected application commit` forza in SQLite il rifiuto del job applicativo dopo il blocco indipendente. Il gateway v2 rifiuta ADK, controllo sync e commit agli owner interessati, mentre un owner estraneo può effettuare il commit. A fitness sospeso, lo stesso owner può ripetere la revoca sanitaria e lo stesso intento durevole può proseguire all’accettazione account. Le prove si fermano ai job applicativi registrati, senza cancellazione terminale.

**Blocco applicativo prima dell'accodamento:** con app `0026_stage_health_withdrawal.sql` il percorso sanitario registra `withdrawn` sulla revisione dispari corrente prima di scrivere il deny indipendente. L'assenza del job indica una richiesta interrotta che blocca l'accesso e resta fuori dalla coda. La regressione esercita la perdita isolata della testimonianza Recovery dopo questo blocco e verifica il rifiuto di chiave, letture e nuovi commit. Lo stato di revoca confermata richiede ancora il job e il deny. La cancellazione account accettata può prendere in carico il blocco e le relative operazioni. Il confronto in sola lettura include anche il blocco senza job. Se entrambe le testimonianze vengono perse, la decisione può restare indimostrabile.

**Transizione app 0026 completata il 12/12/2026 (checkpoint, non procedura da rieseguire):** su mandato specifico PO è stata applicata solo `0026_stage_health_withdrawal.sql`, che sostituisce due trigger e mantiene il percorso di accodamento dal precedente Worker. Schema/ledger attestati 25/6 → 26/6 e conteggi invariati, Recovery open/2. [Prova e integrazione #1806](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7640299444). Il comando `node scripts/verify-sec3-d1-migration.mjs before-withdrawal` riguarda la baseline storica 25/6; `release` verificava 26/6 su quella baseline. Il gate pin/binding resta distinto; future migrazioni richiedono un nuovo mandato specifico e i relativi pin e preflight.

**Minimo privilegio (decisione PO 14/12, sostituisce la rimozione dell'11/12):** token dedicato `thelogbook-d1-migrations`, D1 Write sul solo account pertinente, senza scadenza, secret `CLOUDFLARE_D1_API_TOKEN` dell’ambiente GitHub `cloudflare-production`. Riutilizzare per migrazioni espressamente autorizzate e conservare dopo readback; nessuna rotazione per routine. Non usare per scritture Recovery o altre risorse senza mandato specifico. Il permesso account non isola per singola D1. Conservare separatamente i token Worker e D1 Read; ruotare/revocare in caso di esposizione, compromissione o decisione autorizzata. I token utente non sono leggibili dal connettore. Creazione confermata dal PO e uso attestato dalla [migration 0027 attempt 2](https://github.com/gernotfound/logbook/actions/runs/49317320848) con il valore precedente. Secret reinserito dal PO il 28/12/2026 e non ancora usato: la prima migrazione autorizzata ne è la prova ([configurazione e rinnovo](external-services-register.md#piani-e-configurazioni-durevoli)). Audit mirato prima delle transizioni critiche e in caso di incidente. La riduzione del privilegio non elimina il rischio di perdita silenziosa lato provider.

**Schema corrente:** versioni e ledger verificati sono solo nella [guida operativa](current-guide.md#sec-3--ciclo-consenso-rinnovato-integrato-e-distribuito). Le fasi `before-inactivity-origin`, `before-online-session`, `before-operator-erasure`, `before-invite-codes` e `before-legal-renewals` sono storiche: non ripeterle. Rilascio Worker, pin e binding richiedono prove distinte. Prima di scritture future: mandato specifico e verifica live. La 0031 (codici invito) e la 0032 (rinnovo dei testi legali) sono solo applicative; `release` richiede il ledger corrente.

**Confronto delle decisioni correnti durante il triage:** con il pin indipendente e le credenziali di sola lettura già previste per la fase armed, eseguire `node scripts/check-cloudflare-recovery-phase-d1.mjs armed --review-decisions`. Usarlo prima della ripresa in avanti, quando i writer sono fermi o la loro quiescenza è già attestata. Il controllo confronta fino a 64 decisioni per D1 e ripete le letture. Per la salute confronta owner, revisione, epoca, fase e cutoff, compresi quelli finalizzati delle generazioni precedenti: una riaccettazione avanza il floor corrente senza eliminare le testimonianze delle revoche precedenti. Un cutoff non finalizzato senza il floor corrispondente resta incerto. Il confronto non costituisce una prova di un grant né di integrità storica completa. Per gli account distingue intento, richiesta accettata e presenza del deny dello stesso owner. La verifica del digest esatto resta al percorso di riconciliazione CF-06. L’output contiene solo conteggi, limite ed esito del confronto.

Un solo registro con testimonianza, un cutoff non confermato o una differenza di fase richiedono rilettura e classificazione tramite le prove correnti del runbook. Un intento o un blocco senza richiesta accettata può essere una transizione ancora da riconciliare. Se le letture cambiano o eccedono il limite, il confronto non produce un risultato utilizzabile e il report richiede una lettura mirata. Un inventario vuoto va registrato come assenza di campioni. Anche due letture coerenti lasciano `operationalReadiness=not-attested`, perché la perdita silenziosa della stessa decisione in entrambi i registri resta indistinguibile da una decisione mai registrata. Il controllo usa le due D1 esistenti, tramite credenziali di sola lettura, e non modifica il normale gate di rilascio.

**Pausa e ripresa (procedura di incidente, non autorizzazione a modificare Production):**

1. Per fermare nuovi job scheduled usare `CF06_ERASURE_RUN_ENABLED=disabled` sul runner; per fermare l'ammissione fitness usare `CF07_PUBLIC_FITNESS_ACCESS=disabled` su API e AuthGate, non rimuovere i flag per ricadere nella configurazione inerte. Per fermare i marker usare `CF06_FOREGROUND_ACTIVITY_ENABLED=disabled` su API. I diritti e la revoca restano distinti dal fitness quando la Recovery è attestabile.
2. Se non è attestabile il registro, non concedere neppure nuove autorizzazioni identità: il valore esplicito `CF08_IDENTITY_RECOVERY_FENCE=disabled` su AuthGate e Kinde HTTP fallisce chiuso; sospendere anche il percorso di cancellazione manuale con `CF06_MANUAL_DELETION_ENABLED=disabled`. Conservare i pin e le prove. Il webhook registra soltanto ricevute firmate del provider: preservare le ricevute degli effetti già iniziati quando la D1 applicativa è affidabile, senza interpretarle come prova di cancellazione completa. Se anche quella D1 è incerta, sospendere le scritture e preservare le evidenze secondo l'incidente.
3. I flag riguardano nuove esecuzioni e non certificano la quiescenza. Un'eventuale transizione del registro a sealed per invalidare anche prove già emesse richiede autorizzazione specifica, incremento monotono della generazione, custodia indipendente del pin e readback; nessun restore, reset o ricostruzione automatica. Verificare tutte le versioni attive e i confini coinvolti, non aggirare il gate di rilascio strict durante una configurazione parziale. Preservare journal, ricevute, decisioni irrevocabili e prove dei provider, anche per operazioni già in volo.
4. Riprendere soltanto dopo aver provato la continuità del dato corrente, riconciliato gli esiti incerti e, se necessario, attestato un nuovo pin monotono indipendente prima di riaprire i percorsi. Nessun semplice reset dei flag costituisce questa prova. I test sintetici dei guard e della propagazione della generazione coprono il comportamento applicativo; non attestano un arresto atomico tra servizi né la continuità contro perdita silenziosa nella stessa generazione. Nessuna prova distruttiva in Production.

**Obiettivi (strategia scelta dal PO il 23/12/2026):** nessuna perdita tollerata delle decisioni irreversibili (obiettivo, non attestazione). Per i dati fitness confermati, un guasto scoperto entro 7 giorni si recupera a un minuto precedente il danno: si perde tutto ciò che è stato salvato dopo. Oltre i 7 giorni non c’è recupero. Tempo di ripristino: obiettivo 48 ore dalla scoperta del guasto (PO 23/12/2026), senza garanzia. [Procedura d’emergenza](#ripristino-demergenza-della-d1-applicativa).

## Ripristino d’emergenza della D1 applicativa

**Decisione PO 23/12/2026.** Time Travel (7 giorni sul piano Free, senza costi) è ammesso soltanto se la D1 applicativa è persa o corrotta e non riparabile in avanti. Ogni ripristino richiede un GO specifico del PO: sovrascrive il database. **Provato solo con dati sintetici**, su SQLite (`tests/cloudflare/cf08-emergency-restore.node.mjs`) e, per il solo file SQL, sulla D1 locale di Wrangler; mai su Cloudflare.

**Non si ripristina mai la D1 Recovery:** è l’unica a ricordare revoche e cancellazioni successive al punto scelto. Se è danneggiata anche Recovery, STOP: le cancellazioni non sono dimostrabili e il servizio resta chiuso.

1. **Fermare** nuovi accessi, scritture e job con i flag di [Pausa e ripresa](#continuità-essenziale-e-accettazione-finale) e attendere la fine di richieste e istanze dei Workflow in corso.
2. **Annotare prima di sovrascrivere:** bookmark attuale (serve per tornare indietro), ora del danno e, se leggibili, gli ordini di cancellazione in attesa (`thelogbook-elimina-account`, azione `registro`). Aprire il [registro incidente](../compliance/incident-breach-runbook.md).
3. **Scegliere** l’ultimo minuto sano e ripristinare la sola D1 applicativa: `npm run wrangler:install`, poi `tools/wrangler/node_modules/.bin/wrangler d1 time-travel info <database> --timestamp=<RFC3339>`, poi `tools/wrangler/node_modules/.bin/wrangler d1 time-travel restore <database> --bookmark=<bookmark>`.
4. **Schema:** se il punto precede una migrazione, riapplicarla prima di proseguire; il ledger deve tornare quello corrente.
5. **Confrontare i due registri:** `node scripts/plan-d1-emergency-restore.mjs queries` stampa le due letture. Salvarne le righe, solo in locale, come `{"app":[…],"recovery":[…]}` ed eseguire `node scripts/plan-d1-emergency-restore.mjs plan <file> > riconciliazione.sql`. Il file contiene ID pseudonimi: non va in Git, chat o CI e si elimina a fine incidente.
6. **Applicare** l’SQL alla sola D1 applicativa con `tools/wrangler/node_modules/.bin/wrangler d1 execute <database> --remote --file riconciliazione.sql`. Chiude tutte le sessioni, porta avanti il numero di revisione dei diari (senza questo passo un dispositivo con dati più recenti del ripristino non riaprirebbe l’account), revoca i codici invito non usati e ricancella chi ha revocato il consenso o eliminato l’account dopo il punto scelto, anche se la cancellazione era a metà. I trigger di protezione sono tolti e ricreati nello stesso file; se l’esecuzione fallisce, Wrangler dichiara che il database torna allo stato precedente. Rileggere e ripetere il passo 5: `purge` deve essere 0.
7. **Kinde:** gli owner `purge` e `unknown` (registrati dopo il punto scelto) restano bloccati da Recovery. Per ogni utente Kinde usare l’azione `controlla`: con `non-trovato` eliminare l’identità dalla dashboard; chi vuole tornare si registra di nuovo con un nuovo codice. Gli owner `resume` (decisione presa ma non ancora registrata in Recovery) li completa il normale runner.
8. **Prima di riattivare i job:** confrontare `registro` con le note del passo 2: reinserire gli ordini in attesa scomparsi e ripetere `annulla` per quelli che erano stati annullati, altrimenti l’account resta bloccato. Verificare che nessun account raggiunga la scadenza di inattività nei 7 giorni successivi, perché i marker ripristinati possono essere vecchi.
9. **Riaprire** dopo verifica di schema, pin e binding, poi entrare con l’account del PO e controllare che il diario si apra. Avvisare gli utenti di ciò che è andato perso. Chi aveva creato l’account poco prima del punto scelto e non lo aveva ancora aperto può trovare un dispositivo che rifiuta il diario: va svuotata la copia locale del sito, che contiene anche i dati ospite.

**Se manca la chiave `CLOUD_ACCOUNT_KEK_V1`** (secret eliminato o Worker ricreato), i dati non vanno ripristinati: il custode reinserisce personalmente la stessa copia esterna nel Worker API, senza passarla ad agenti o CI. Se il diario del PO si apre, la chiave è quella giusta; con una chiave diversa l’app rifiuta e non sovrascrive nulla. Mai generarne una nuova.

**Limiti accettati:** nessuna copia fuori da Cloudflare, quindi la perdita dell’account o l’eliminazione del database non sono coperte. Restano le esportazioni volontarie degli utenti.

## Matrice di esercitazione locale/CI (REST-2 e REST-4)

| Scenario | Oracle necessario |
| --- | --- |
| Revoca, cancellazione e richieste in volo | Deny/floor monotoni, niente accesso o riemissione chiavi, lease e ricevute vere |
| Guasto, quota, crash, lost ACK, retry | Journal durevole, nessun falso ACK o perdita silenziosa durante il normale funzionamento |
| Sessione scaduta, owner/epoch/generazione cambiati | Nessun grant precedente, nessun effetto attribuito a un'altra sessione |
| KEK assente/diversa/originale, ADK mancante o AEAD alterata | Fail-closed senza reissue o sovrascrittura; stessa ADK solo con chiave e gate correnti |
| Copie sintetiche, schema/ledger e isolamento A/B | Nessuna falsa prova di disponibilità o ricomparsa di dati cancellati |

Le prove negative su rollback obsoleto rimangono utili per la sicurezza; non esiste un criterio di successo per il rollback storico. Nessun carico distruttivo in Production.

## Capacità Free e obiettivi di recupero (REST-1 e REST-4)

Time Travel è una capacità nativa e una retention del provider: [documentazione D1](https://developers.cloudflare.com/d1/reference/time-travel/), [limiti](https://developers.cloudflare.com/d1/platform/limits/), [prezzi](https://developers.cloudflare.com/d1/platform/pricing/). TheLogBook lo usa solo per il [ripristino d’emergenza](#ripristino-demergenza-della-d1-applicativa); la retention applicabile e i rischi per la cancellazione restano da valutare. Per quote e piano effettivo usare i dati **attuali del provider** e i [lavori ancora aperti](current-guide.md#lavori-ancora-aperti), non le stime storiche. Il limite storico di 512 owner del census non è un limite utenti e non richiede più un progetto di paginazione/benchmark per restore. Nessun R2, Workers Paid, nuovo servizio di backup o rotazione KEK approvati.

**Condizione di uscita CF-08:** prova delle protezioni effettivamente utilizzate, custodia e recuperabilità delle chiavi secondo SEC-1, continuità e gestione degli incidenti coerenti con disponibilità/riservatezza/integrità dei dati e art. 32 GDPR. Definire e misurare, quando applicabile, perdita ammissibile e tempo di recupero (RPO/RTO) per la strategia essenziale; nessun valore o accettazione del rischio impliciti. L'assenza del rollback storico non dimostra recuperabilità adeguata. Fitness pubblico aperto dal 12/12; C3/C5 e accettazione della continuità restano parziali.

## CF-08 — continuità della generazione durante una richiesta (candidato)

Il guard indipendente restituisce la generazione del registro osservata nella stessa lettura primaria del floor. Il Worker privato mantiene tale valore dalla prima prova fino all'ultima risposta: letture, ricevute, replay, ADK e diritti non possono riusare una prova precedente dopo chiusura e riapertura di Recovery. Prima di un nuovo CAS sync/replica o dell'emissione ADK HTTP si ricontrolla la generazione (una lettura primaria Recovery aggiuntiva sul percorso di scrittura). Una scrittura già committata prima del cambio resta durevole, ma il vecchio chiamante non ottiene ACK o chiave. Le regressioni sintetiche simulano sealed→open con generazione avanzata, senza modificare D1 reali.

Anche il consenso iniziale conserva la stessa generazione da enrollment indipendente a commit applicativo, promozione del floor e risposta; una scrittura già committata non viene annullata, ma una richiesta della generazione precedente non può promuoverla. Una nuova lettura autenticata può riconciliare il pending secondo il contratto. Stato attivo e prova terminale ricontrollano la generazione dopo la rilettura primaria. La revoca resta distinta: non si rimuove il deny monotono per semplificare il recovery.

Il candidato trasmette inoltre la generazione già verificata da AuthGate nella risposta privata di autorizzazione. L'API configurata v2 e il writer foreground rifiutano una prova assente o malformata e vincolano i successivi controlli di sync, ACK, chiavi, consenso, diritti e attività alla generazione originaria. Una chiusura e riapertura fra il successo di AuthGate e la prima lettura del Worker API non rinnova il permesso, anche se una successiva attestazione vede il nuovo pin. Nessuna nuova variabile provider e nessuna generazione esposta al browser; fixture di confine verificano il rifiuto prima della scrittura, il mantenimento delle ricevute e la ripresa con una richiesta nuova. Il controllo non rileva da solo perdite nella stessa generazione.

Questo fence conserva valore per pausa, errore, revoca e cambio generazione, senza costituire una transazione atomica cross-D1. Il progetto di barriera globale e replay per rollback storico è ritirato. REST-1/2 riformulati per continuità essenziale, RPO/RTO e sicurezza restano aperti; nessun export, restore, R2, Workflows, apertura fitness o modifica provider autorizzati. SEC-1C non va ripetuto.

### REST-4 — isolamento delle credenziali nelle fixture sintetiche

La sola fixture `tests/cloudflare/cold-credential-fixture.mjs` riusa SQLite nativo: due connessioni locali distinte, schema corrente esatto, Recovery sigillata alla generazione attesa, transazione applicativa unica. Revoca ogni sessione non ancora revocata (anche se scaduta o con data futura), conserva hash, guest witness e revoche pregresse, elimina soltanto i tentativi OAuth temporanei di login e riautenticazione per cancellazione. Non elimina decisioni o ricevute di cancellazione, principal, consensi, ADK, documenti o ricevute sync. La verifica di assenza di credenziali attive precede il commit. Nessun CLI distruttivo o percorso Worker: l'esercitazione usa copie sintetiche. Un nuovo login deve essere verificato dal provider; nessuna riattivazione della sessione guest storica. L'eventuale trasferimento guest rimasto interrotto resta bloccato dai contratti di ammissione esistenti, senza bypass.

La firma/pin e la provenienza delle copie sono prerequisiti della fixture, non prove ottenute dall'invalidazione. Non esiste uno script operativo per preparare un rollback D1. Nessun unseal o restore Production autorizzato. C3/C5 restano aperti.

### CF-08 — tentativi OAuth e generazione indipendente (candidato)

Con l'opt-in identità, il digest dello state di login/registrazione Kinde è separato per generazione Recovery. Il callback verifica il pin prima del consumo SQL e nuovamente prima dello scambio del code. Una chiusura/riapertura rende inutilizzabili anche gli state storici ancora presenti, senza migrazione; l'ingresso inert non cambia. Le verifiche sul principal e sul cookie continuano a usare il deny e il pin esterni. Le regressioni sul Worker privato coprono state inert, seal prima del callback, cambio generazione dopo il consumo e login fresco. L'invalidazione offline nella prova sintetica include anche la riautenticazione di cancellazione; non è un procedimento di rollback Production. Questo non ferma un commit D1 già in volo e non prova quiescenza remota.

**Integrità delle copie SQLite (candidato):** rimane la verifica fisica e dello schema/ledger della singola coppia, con controlli su file regolare, link, sidecar WAL/journal, inode, dimensione, modalità e tempi di modifica. Le regressioni conservano i casi hardlink/symlink per entrambi i database. Il confronto integrale di coppie storiche è stato ritirato; nessuna prova di disponibilità o recuperabilità operativa deriva dalla sola integrità.
