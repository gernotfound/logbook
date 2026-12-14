# Replica cifrata Cloudflare — candidato CF-03/04

**Quando leggere:** trasporto D1, binding replica, claim/retirement, cloud key, checkpoint, ACK, retry e recovery con Kinde.

**Non inferire:** un Worker privato o uno schema D1 presente non attestano un fitness account pubblico, né un ACK senza readback.

**Autorità:** [Storage e sync](storage-and-sync.md), [`AGENTS.md`](../../AGENTS.md), [Ciclo account](account-lifecycle.md). I gate di migrazione sono nella [#1063](https://github.com/gernotfound/logbook/issues/1063).

**Stato:** contratto delle repliche cifrate Kinde/Workers/D1. Dal cutover autorizzato del 12/12/2026 la baseline seleziona fitness; le note che descrivono il precedente ingresso chiuso o `identityOnly` sono riferite a quel checkpoint o a quella modalità, non allo stato pubblico corrente. Questo file non concede accesso o prove ACK. Decisione PO 14/12: account online-only; le sezioni su journal offline/repliche ritirate disciplinano il recupero di intenti già durevoli, non nuove scritture offline. Il Protocol 3 resta vigente; sessione unica non implica replica unica. Vedi [contratto storage](storage-and-sync.md#offline-e-riconnessione). Per il rilascio usare la [guida corrente](../../docs/operations/current-guide.md) e il readback del provider.

### CF-08 — identità e continuità indipendenti

Il principal Kinde può esistere prima del primo consenso: `sync_subjects` non è una lista completa degli account. Non inferire assenza di identità, sessioni o decisioni di erasure dalla sola zona salute. Il pin esterno e il deny indipendente proteggono le richieste correnti; nessun census storico o rollback D1 è supportato (PO 06/12/2026). Vedere [CF-08](backup-and-portability.md).

Il Worker identifica il proprietario autenticato in ogni risposta di
`/v1/sync/control`. Il client richiede questo campo e lo confronta con
l’account dell’archivio prima di sigillare un claim o una consegna, adottare
una replica o sostituire un intento dopo un conflitto. Due account possono
avere le stesse revisioni, lo stesso epoch e registri di replica equivalenti.

La risposta guarded di control/scan e quella di consenso attivo con deadline
espongono `X-Logbook-Recovery-Generation` dal pin indipendente della stessa
richiesta. Le pagine scan devono concordare sulla generazione; metadata
malformati o misti sono rifiutati. Un header assente non costituisce prova
per evitare una nuova hydration. Il valore non è un grant o un input di
accesso al Worker.

## Contratti CF-03/04 per replica e recupero

### CF-04 — Proiezione delle scelte su snapshot autenticato (candidato 28/11/2026)

`materializeRetiredReplicaConflictChoices()` non applica ancora una
risoluzione autorevole. Prima di preparare la proiezione di una scelta
owner-local verifica journal, clock, replica, baseline e versioni device
contro la capsula cifrata; richiede il preflight causale che escluda un
possibile lost ACK e riceve dal chiamante uno snapshot AEAD autenticato
coerente con consenso/epoch, revisione e alternative cloud originali. Prima
di usare la proposta il chiamante dovrà dimostrarne la freschezza con un
nuovo control/scan e con il proprio session fence. Tutte le entità conflittuali devono
avere una scelta esplicita e con schema business senza perdita. Il risultato
può inserire o rimuovere entità da mesi diversi in una **copia in memoria**,
senza modificare gli originali. Non produce nonce, claim, nuovo actor,
field stamp, receipt, ACK, mutation D1 o conferma di sincronizzazione.

Qualunque cambiamento della frontiera fa scadere la proiezione. Il futuro
writer deve ripetere le prove immediatamente prima della transazione che
reinterpreta le pending, preservare gli originali durante recovery e
riconciliarne la ricevuta dopo crash. SYNC-7D e SYNC-7E restano aperte.

### CF-04 — Anteprima conservativa dei conflitti (candidato 28/11/2026)

`previewRetiredReplicaConflictResolution()` valuta localmente la capsula
cifrata senza cambiarla: il confronto a tre vie baseline/device/cloud
propone una composizione soltanto per campi indipendenti nella stessa
giornata o seduta rimasta nello stesso mese, con output senza perdita
secondo lo schema business. Stesso campo discordante, array modificati
anche da una sola parte, creazione concorrente, delete, spostamenti tra mesi e
`activeWorkout` restano manuali. La UI **soltanto candidata** espone
conteggi aggregati dopo il commit di conservazione, non i valori salute;
nessuna scelta, nuovo actor, claim, invio, ACK o modifica del cloud deriva
dall'anteprima. L'applicazione di una bozza richiederà prova nuovamente
attuale su owner/sessione/consenso, snapshot D1 e journal originale,
nuova membership e commit durevole indipendente. SYNC-7D/7E restano aperti.

L’intento di riconciliazione guest ha un recupero dedicato. Una primaria avanzata senza ricevuta autorizza un sostituto solo con prova esatta `not-committed` e checkpoint AEAD che preserva le operazioni ospite e i documenti interessati. Batch, prova e baseline avanzano nello stesso CAS, con replica ancora valida. Una prova primaria `committed` consente esclusivamente il recupero della ricevuta legata al batch, senza una nuova submission, dopo verifica dei witness guest e dell’accesso. Il recupero ordinario rifiuta anche gli intenti dell’import originale non finalizzato, sia prima della rete sia nel CAS locale.

### CF-04 — Preferenze di riconciliazione, solo locali (candidato 28/11/2026)

Solo dopo una nuova diagnosi `retired-pending` owner-bound, la schermata
candidata consente di **ispezionare** nella vault cifrata le tre alternative
per ogni entità già conservata. Un gesto esplicito può scegliere `device`,
`cloud` o `combined`, quest'ultima soltanto se l'anteprima pura dimostra
che i campi sono componibili senza perdita. Non si sceglie mai un vincitore
implicitamente. La preferenza è validata contro la capsula immutabile,
consenso, epoch, sessione e revisione IndexedDB, poi registrata mediante
una singola transazione che conserva tutte le versioni originali e le pending.
Scelte duplicate, alterate, fuori capsula o combinate su conflitti reali
falliscono senza scrittura. Per limitare esposizione accidentale, i valori
salute sono mostrati solo su azione esplicita e in dettagli richiudibili,
mai inviati alla rete.

Queste scelte **non** sono applicate ai dati business, non determinano la
base causale, non creano nuovo slot/actor o writer, non richiedono ADK e non
producono commit, ACK, eliminazioni o transfer di pending. La riapertura
del vault deve restituirle identiche; ogni futura applicazione deve
riconvalidare lo stato D1 corrente e il journal completo. SYNC-7D/7E
restano da accettare sul percorso effettivo.

### CF-04 — Copia durevole delle versioni concorrenti (candidato 28/11/2026)

Dopo la diagnosi `retired-pending`, la schermata **solo candidata** può
richiedere un nuovo controllo autenticato con ADK `recovery-inspect` già
emessa, doppio registro D1 stabile, full scan AEAD, consenso/epoch/CSRF e
inventario locale stabile. Soltanto quando il preflight dimostra una
divergenza con versioni business concorrenti della stessa giornata o seduta,
`stageRetiredReplicaConflictCapsule()` conserva **nello stesso archivio
device cifrato** le alternative baseline, dispositivo e cloud, con percorsi e
metadati causali di origine, baseline e versioni device dei documenti
toccati dalle pending, journal originale, replica, clock, revisione,
consenso e epoch osservati. Un nuovo edit durante la scansione o prima del
commit IndexedDB invalida l'esatta revisione; un archivio già dotato di
capsula non viene sovrascritto. Massimo 128 entità e 2 MiB serializzati:
oltre il limite si rifiuta lo staging senza scartare gli originali.

La capsula è una **testimonianza storica locale**, non un nuovo checkpoint:
un cambio remoto successivo non viene fittiziamente sincronizzato con la
copia salvata. La funzione non sceglie una versione, non esegue merge,
claim, commit, ACK o provisioning ADK e non libera posti D1. Gli editor
ordinari conservano la capsula tramite l'envelope; una successiva risoluzione
esplicita e il trasferimento di pending a nuova membership richiedono i boundary causali successivi. La capsula da sola è una protezione preliminare delle alternative, non una procedura di recupero completo; SYNC-7D/7E restano da accettare.

### CF-04 — Esportazione volontaria delle versioni di replica ritirata (candidato 28/11/2026)

La schermata **esclusivamente candidata** può preparare, su richiesta
esplicita e dopo aver diagnosticato `retired-pending`, un JSON di evidenze
che mantiene **separati** il checkpoint cloud AEAD completo a revisione
osservata, il journal locale originale, la proiezione business del dispositivo,
la baseline, gli intenti e le bozze/testimoni recuperabili. Nessuna versione
viene scelta, persa o ricombinata; l'archivio cifrato in IndexedDB resta
immutato. Una nuova diagnosi owner-bound della membership precede l'export;
la lettura delle fonti controlla consenso, cookie, epoch Auth, vault e
stabilità locale prima/dopo. La ADK è richiesta soltanto con
`recovery-inspect`, che non emette chiavi mancanti: `sync` sarebbe una
scrittura nel ledger, anche in un percorso nominalmente di lettura.
La chiave device effimera viene bloccata alla fine della preparazione.

Il file contiene **dati sanitari in chiaro** e non è un backup importabile:
`restorableBackup=false`, `atomicAcrossSources=false`, perché D1, IndexedDB
e localStorage non condividono una transazione. Il download richiede un
secondo gesto utente; nessuna API browser prova il salvataggio del file.
Questa misura conserva evidenze manuali, **non** trasferisce le pending né
risolve automaticamente versioni concorrenti SYNC-7D/7E. Non attiva il
fitness pubblico, non crea claim/actor, ACK, commit o provision ADK.

### CF-04 — Ricevuta storica di invio cifrato già sigillato (candidato)

`recoverKindeCandidateStagedReceipt()` è disponibile soltanto nella
schermata Kinde candidata dopo la diagnosi di una transizione locale.
Con sessione, cookie CSRF, consenso trusted e vault owner-scoped correnti,
controlla un `cloudflareDelivery` già durevole. Acquisisce esclusivamente
una ADK già emessa (`recovery-inspect`), valida la ricevuta D1 SHA-bound
del batch originale e invoca l'ACK IndexedDB con verifica transazionale del
prefisso e dell'identità della replica originaria. Non usa `commit`, claim,
nuovo writer, provisioning della chiave o reinterpretazione delle pending;
un'assenza di ricevuta restituisce `unconfirmed` senza cambiare archivio.
Gli edit arrivati dopo il batch restano pending, anche durante il controllo.
Revoca, cambio owner/sessione/consenso, hash non valido o ciphertext corrotto
bloccano l'ACK. Un errore dopo il salvataggio può rendere la risposta UI
indeterminata: il journal va riesaminato, non si assume un secondo ACK.
Anche se una ricevuta storica resta disponibile, l'epoch Auth salvata nel
batch deve coincidere con quella della sessione trusted corrente: il
confronto precede l'acquisizione ADK e viene ripetuto nel boundary
receipt-only prima della lettura remota o dell'ACK. Un nuovo login dello
stesso UID non adotta intenti sigillati sotto un epoch precedente.
Questa capacità non trasferisce pending mai inviate né risolve conflitti
SYNC-7D/7E; il controllo è disponibile nella gestione account autorizzata.

La diagnosi offline distingue `transition-pending` con `sealed-delivery`
dalle richieste `replica-management` (claim, ritiro e annullamento).
La schermata candidata propone il controllo della ricevuta soltanto per il
primo caso; le richieste di gestione conservano il proprio percorso di
riconciliazione. La distinzione non sostituisce la verifica della ricevuta
né concede permesso di ACK o ritrasmissione.

### CF-04 — Bridge preflight autenticato, senza provisioning ADK (27/11/2026)

La schermata di registro **solo candidata** espone ora, soltanto dopo aver
osservato un journal locale di replica non più eleggibile, un pulsante
esplicito per il confronto causale completo. Il metodo della sessione Kinde
riusa il wrapper `recovery-inspect` con ADK **già emessa**, senza
provisioning, e ricontrolla il medesimo epoch/cookie/consenso intorno
all'operazione. L'interfaccia mostra solo conteggi aggregati e motivi di
blocco: una baseline invariata è provvisoria, un possibile ACK perso non è
un recupero, e zero sovrapposizioni non prova l'indipendenza semantica.
Errore o chiave assente non vengono rappresentati come cloud vuoto.
L'azione è di sola ispezione nella gestione account; non apre il realm fitness e non crea replica, journal, ricevuta né ACK. SYNC-7D/7E restano aperti.

Il wrapper candidato `inspectKindeCandidateRetiredReplicaWithExistingKey()`
ottiene ora una ADK effimera esclusivamente da
`POST /v1/cloud-key/recovery-inspect`. L'endpoint consulta la D1 primaria
con i medesimi gate di sessione, email verificata, consenso corrente,
CSRF e registro indipendente del fitness, ma **non esegue provisioning**:
una chiave mancante fallisce senza creare un record o issuance. Il client
mantiene il purpose separato da `sync` e `rights-export`, conserva l'ADK
solo per il preflight e azzera il buffer anche in errore. Sessione,
ricevuta legale e owner locale sono ricontrollati intorno alla lettura.
Il wrapper è usato dalla gestione replica; non autorizza
claim, nuovo actor, delivery, hydration o ACK e non completa SYNC-7D/7E.

`inspectKindeCandidateRetiredReplicaPreflight()` collega l'osservazione
causale a una sessione Kinde e a consenso trusted correnti, un vault device
già esistente, due letture owner-bound identiche di `/v1/sync/control` e una
scansione D1 completa revision-fenced aperta con AEAD. Prima di restituire
l'esito numerico, verifica nuovamente la ricevuta legale, l'archivio locale,
il cookie CSRF e la generazione Auth. **Il chiamante deve già possedere una
ADK autorizzata, e azzerarla dopo l'operazione**: il bridge non usa
`/v1/cloud-key/sync`, che può emettere una chiave e scrivere nel ledger D1.
Nessuna mutazione business, nuovo actor, claim, ack, hydration o cambio
membership passa da questo boundary. Anche un `baseline-unchanged` non
autorizza recovery automatico e scade al primo cambio concorrente. Il
bridge è candidato non montato in UI; il wrapper sopra ne fornisce la chiave
solo per il flusso diagnostico, mentre SYNC-7D/7E restano incompleti.

Le due diagnosi read-only del rientro e del journal classificano una
membership `active` come ancora eleggibile fino a cinque minuti dopo la
scadenza nominale del lease, come il selettore D1 e i trigger di capienza.
Questo margine **non** estende il permesso del writer client di inviare
operazioni dopo la scadenza nominale, né costituisce prova di ACK.

### CF-04 — Preflight causale del rientro, nessuna scrittura (27/11/2026)

`preflightRetiredReplicaRecovery()` è un controllo puro **successivo** alla
lettura del vault autenticato e alla scansione AEAD completa della D1. Confronta
owner, revisione, epoch, consenso, registro dell'incarnazione originale,
documenti business e metadati causali della baseline locale. Controlla anche
che il replay delle operazioni originarie riproduca il dato locale senza
reinterpretarlo. Una sequenza pendente già coperta dal `lastSeq` dello **slot**
segnala possibile ACK perso anche se lo slot ora contiene una generazione
successiva: D1 conserva il contatore monotono al riuso, che da solo non
attesta quale incarnazione abbia consegnato l'operazione. Senza ricevuta
hash-bound non si può eliminare o riattribuire il journal. Una baseline
cloud invariata senza una voce di slot, con generazione regredita o
stessa generazione ma replicaId differente non prova neppure la continuità
del contatore: il preflight restituisce `unverifiable-lineage`, conserva
le pending e non presenta la situazione come candidata al trasferimento.
Lo stesso esito vale se una generazione successiva riusa il medesimo
`replicaId` (vietato dal ledger SQL), oppure se `lastSeq` dello slot è
inferiore alla sequenza già attestata da clock o writer nei metadati
della baseline locale: il contatore D1 è monotono anche dopo il riuso.
Il replay causale del journal originale deve ricostruire integralmente la
versione business locale **prima** di attribuire differenze a un conflitto
cloud, anche quando la scansione AEAD remota è divergente: una copia locale
non spiegata dalle proprie pending richiede `local-replay-diverged` e non
deve produrre un inventario di versioni concorrenti apparentemente valido.
Il percorso rimane di sola lettura. Una baseline divergente, un documento
extra/mancante o metadato avanzato anche con stesso
valore business (ABA), transizione pendente o replay locale incongruente
richiedono riconciliazione separata. `baseline-unchanged` è soltanto
un'osservazione di preflight: non autorizza una nuova identità causale, un
commit/ACK, una scelta di conflitto o una nuova membership, e può scadere
subito dopo la scansione. Il chiamante futuro deve ottenere ADK già
autorizzata, due control stabili, guard sessione e prova trusted prima/dopo,
poi fencing atomico prima di qualsiasi mutazione. Il preflight non è montato
in UI e non rende disponibile il recupero SYNC-7D/7E.

Quando la baseline cloud diverge, il preflight restituisce anche evidenze
aggregate, prive di valori o percorsi sanitari: numero di stamp causali
modificati, numero di operazioni locali con path/guard sovrapposto e numero
di documenti la cui divergenza non è attribuibile a field stamp (inclusi
clock avanzati senza modifica business, documenti extra/mancanti o dati
cambiati senza metadata). Sono **indicatori di possibili collisioni**, non
una risoluzione dei conflitti: zero sovrapposizioni non prova indipendenza
semantica o autorizza replay, nuovo actor, ACK o una scelta UX automatica.
Il contatore dei documenti non classificabili include anche modifiche
business prive di stamp (compresi i totali nutrizionali ignorati dal diff
semantico quando un giorno viene aggiunto o rimosso) e avanzamenti di clock
non spiegati **quando nello stesso documento coesistono altri stamp
legittimamente cambiati**. La
presenza di un solo field stamp non classifica l'intero documento: la
diagnosi usa il diff semantico e richiede che gli eventi causali nuovi
siano coperti dai testimoni disponibili; un diff non rappresentabile è
non classificabile. Il conteggio resta conservativo, non una dimostrazione
di assenza di conflitti né un permesso di merge automatico.
La scomparsa di un field stamp già autenticato dalla baseline locale è
parimenti non classificabile: un clock documentale invariato o altri stamp
validi non provano la compaction causale che avrebbe autorizzato il ritiro
di quel testimone. La diagnosi non attribuisce tale perdita a un merge sicuro.

La diagnosi distingue inoltre la sovrapposizione di *field stamp* dalle
**versioni business concorrenti della stessa entità**: confronta baseline,
stato locale e documenti AEAD del cloud per giornata nutrizionale e ID di
allenamento (anche se spostato fra mesi), oltre all'allenamento attivo.
Due modifiche a campi differenti della stessa giornata/allenamento possono
produrre zero sovrapposizioni di stamp e una versione alternativa reale;
una delete remota senza testimone non diventa per questo un merge sicuro.
Sono mostrati soltanto conteggi aggregati, mai contenuti sanitari o ID.
Il confronto non archivia automaticamente versioni remote, non assegna un
winner, non autorizza claim/ACK e non completa SYNC-7D/7E: queste prove
richiedono una riconciliazione esplicita e una transazione di recovery distinta.

L'anteprima `previewRetiredReplicaTransferCoverage()` combina in memoria
**tutti** i percorsi business con pending di una replica ritirata con una
scansione cloud AEAD completa: una modifica indipendente di un altro giorno,
allenamento o campo root non viene soprascritta, mentre la stessa entità
concorrente richiede le decisioni originali verificate nella capsula.
Metadati non spiegati, possibile lost ACK, modifiche con guard, dati di
consenso, root sovrapposti o journal senza effetto finale sospendono il
tentativo. Il risultato non è una nuova baseline autorevole né uno stato
persistito: il successivo writer **MUST** ripetere le prove su ricevute e
frontier primari freschi, produrre una nuova identità causale e rendere
durevole il trasferimento con CAS locale prima della rete. Nessun ACK o
completamento SYNC-7D/7E può essere inferito da questa anteprima.

Il candidato successivo `retiredReplicaTransferDraft` (v2.788.0) può
**sigillare nell'owner-vault IndexedDB** una copia immutabile della proposta:
journal/clock/replica e business originali, documenti cloud AEAD e metadati
causali, proiezione completa e scelte esplicite. Il percorso Kinde candidato
richiede una nuova diagnosi `retired-pending`, controllo D1 coerente prima/dopo
la scansione, chiave account già emessa, consenso/sessione correnti e verifica
che l'archivio non sia cambiato; il salvataggio è un solo CAS cifrato. Un crash
non cancella il journal originale, un secondo tentativo non sovrascrive la
prima proposta, e un record invalido blocca la lettura senza ricreare dati.
Il limite corrente è 8 MiB di proposta serializzata e 1024 documenti per
insieme: oltre soglia si fallisce senza perdita, in attesa di un recovery a
streaming. La proposta storica non è una prova di freschezza futura: il
successivo writer **MUST** verificare nuovamente receipt primaria, clock,
owner/consenso/epoch, snapshot AEAD completo, decisioni locali e CAS prima
di acquisire membership, produrre una nuova sequenza o scrivere in D1.
La proposta sigillata non trasferisce dati né attesta ACK; SYNC-7D/7E richiedono il successivo handoff causale e collaudo.

**Handoff causale candidato v2.789.0:** dopo una proposta
`retiredReplicaTransferDraft` sigillata e intatta, una nuova richiesta di
membership D1 può essere preparata con due letture stabili di una revisione
primaria uguale o successiva alla proposta. Nel CAS cifrato la scansione
AEAD completa deve corrispondere in business e metadati alla proposta, e
la lineage deve escludere una replica originale ancora attiva o un possibile
ACK perso. Una revisione di registro più recente non riscrive la proposta
storica. Il limite di cinque repliche è
enforced dal server; il client non riusa l'ID ritirato. Un vecchio claim
privo di escrow continua a rifiutare pending della replica precedente.
La mutationId resta sigillata prima della rete; un 409 ambiguo non autorizza
un rebase della proposta storica. Solo la receipt request-bound di claim,
membership attiva e immutata, doppio control e full scan AEAD corrispondente
agli originali consentono `adoptRetiredReplicaHandoff()`. Il nuovo actor
viene sequenziato sul checkpoint remoto; il replay di **tutti** i documenti
proposti deve essere identico nella proiezione business prima del CAS cifrato.
Il CAS ricontrolla epoch/owner tramite guard, replica/journal di origine,
intent e revisione osservata; rigetta edit concorrenti senza purge.
Il consenso trusted nel vault proviene dal controllo Kinde/D1. Nella
proiezione usata dal preflight un campo `legalConsent: null` nel documento
fitness cifrato è compatibile soltanto con la stessa prova locale in baseline
e dati. La proiezione rappresenta anche un piano alimentare locale
vuoto e senza origine con il `null` dell'assenza cloud. Un piano con
contenuto o con origine resta un dato da confrontare. Il confronto dei
metadati causali resta esatto. L'adozione conserva
il consenso locale nell'archivio e compila il journal sui documenti cloud,
senza introdurre il consenso come operazione fitness.
L'escrow, con tutte le versioni originali, resta cifrato nell'archivio anche
dopo un futuro ACK; l'ACK ordinario richiede una distinta receipt D1
content-bound. L'accesso candidato non installa un owner fitness pubblico.
La convergenza tra dispositivi reali, Safari, quota/limite dei grandi
archivi e conservazione remota delle versioni originali **non sono provate**:
SYNC-7D/7E e il GO fitness rimangono aperti.

### CF-04 — Barriera journal per il rientro di una replica ritirata (candidato 27/11/2026)

La diagnostica candidata `inspectKindeCandidateOfflineReplicaJournal()` apre
soltanto un vault già provisionato, con sessione Kinde e consenso trusted
correnti, legge il journal cifrato e verifica due registri D1 owner-bound
identici. Rilegge l'archivio prima della risposta per rifiutare cambi locali
concorrenti e rilascia la capacità di vault su ogni esito. Distingue journal
vuoto, journal archiviato da un consenso precedente, primo claim con pending,
mutazione già sigillata, membership originale
attiva e replica ritirata/sostituita/scaduta o mancante. L'UI candidata
segnala i pending non ACKati senza esporre contenuti salute. Non crea vault,
non acquisisce ADK, non invia commit/claim, non modifica IndexedDB e non
autorizza un replay: una lettura di membership non prova il contenuto del
cloud né la riconciliazione dei conflitti. Non interpretare il responso come grant fitness; il recupero causale esplicito SYNC-7D/7E resta da accettare.

Prima di sigillare una nuova richiesta D1, `stageCloudflareReplicaClaim()`
rifiuta un archivio che possiede sia una replica precedente sia operazioni
offline nel journal, **eccetto** la richiesta esplicita provata dalla bozza
cifrata immutabile di handoff, sulla stessa revisione e scansione AEAD.
Una prima registrazione senza replica può invece
conservare e successivamente inviare gli intenti già durevoli. Poiché una
scheda concorrente può aggiungere modifiche **dopo** lo staging,
`adoptReplicaCheckpoint()` rifiuta anche il commit di una nuova incarnazione
Cloudflare se a quel momento esistono pending della replica precedente.
La ripresa di un claim sigillato che ha nel frattempo acquisito pending della
replica precedente consulta prima il registro owner-bound: senza la stessa
incarnazione ancora attiva e con lease valido non invia il replay, evitando
di occupare inutilmente un posto D1. Un controllo valido non sostituisce il
fence finale IndexedDB, perché la membership può cambiare dopo la lettura.
Anche quando il journal era vuoto alla prima lettura, la ripresa rilegge
l'archivio **dopo la ricevuta HTTP**: se nel frattempo sono arrivati pending
della vecchia replica, una ricevuta di nuova incarnazione richiede
`reconciliation-required`, preservando l'intento e le modifiche, mentre un
checkpoint della stessa incarnazione può proseguire con il fence atomico.
Se l'edit arriva ancora più tardi, durante la scansione AEAD, il fence
IndexedDB restituisce la stessa classificazione senza catturare altri
errori di archiviazione, consenso o integrità.
Nel rebase di un claim provato `not-committed` sulla primaria, la sostituzione
atomica dell'intento rifiuta allo stesso modo i pending tardivi della vecchia
replica, anche se la scansione AEAD e i due controlli erano riusciti. Non si
ristadia una mutationId non committata sopra operazioni con identità causale
precedente; il primo claim senza replica precedente conserva la sua eccezione.
Una richiesta già in volo può comunque avere modificato D1 prima che il
client osservi tali edit: questa barriera non annulla il commit remoto e non
costituisce un percorso automatico di riconciliazione.
Lo stesso slot/ID/generazione può riconciliare il proprio checkpoint senza
riscrivere le sequenze. La barriera non elimina il claim già sigillato,
il journal o i dati device: il recupero richiede riconciliazione esplicita.
Le adozioni legacy non Cloudflare rimangono regolate dal proprio contratto.
Il rientro della bozza sigillata è una transizione separata e richiede
`adoptRetiredReplicaHandoff()`, non la scorciatoia del checkpoint ordinario.
Nessuna delle due operazioni autorizza da sola un ACK o il GO fitness:
SYNC-7D resta aperto fino alle prove end-to-end.

Dopo un `409` del claim di trasferimento, si può sigillare un nuovo
intento soltanto se la primaria attesta `not-committed` per l'intento
originale, due controlli coincidono e una scansione AEAD completa
conferma gli stessi documenti, valori e metadati causali della bozza.
Dentro il CAS IndexedDB si ricontrollano journal, replica originale e
lineage D1 senza sovrapposizione di sequenze. La bozza storica conserva
revisione, scelte e contenuto originali. Se cambia qualsiasi documento
o prova, si conserva il claim originale per la riconciliazione.
Un nuovo intento resta locale fino alla successiva ripresa esplicita.

### CF-04 — Annullamento esplicito di claim/retirement sigillati (candidato 25/11/2026)

La schermata candidata legge una richiesta già sigillata nell'archivio owner-scoped soltanto con sessione Kinde, consenso, cookie CSRF, epoch e vault device correnti. La conferma utente conserva la `mutationId` osservata; il bridge rilegge l'intento prima di chiamare il boundary `cancelCloudflareReplicaMutation()`. Non si crea un nuovo vault/claim e non si annulla un'altra operazione se una scheda concorrente ha sostituito l'intento.

La decisione di annullamento viene resa durevole **prima** della rete. Soltanto la prova primaria del CAS remoto che rende impossibile il commit originale consente di rimuovere claim/retirement locale; una richiesta già committata richiede il recupero ordinario, non una cancellazione retroattiva. Risposta persa, cambio sessione/owner/consenso o prova incompleta preservano intento, marker e journal, senza ACK business. Il percorso pubblico `identityOnly` non espone l'azione. Test client/React e test isolati SQL sono verifiche distinte da un GO su dispositivi/provider reali.

### CF-04 — Ripresa di un invio D1 dopo una scrittura da un altro dispositivo (21/11/2026)

Il bootstrap Kinde candidato riconcilia l'intento cifrato già in IndexedDB prima della hydration. Se D1 prova che il batch originale non è stato committato e il journal viene ristadiato sul nuovo checkpoint autenticato, uno svuotamento esplicito può tentare il batch sostitutivo una sola volta nella stessa richiesta. Conserva le operazioni causali e richiede la ricevuta esatta del batch consegnato. Un nuovo conflitto o errore lascia intatto il journal per una verifica successiva. La ristadiazione automatica verifica anche la revisione di ciascun documento interessato: una revisione avanzata richiede prova stretta di indipendenza semantica (scalari `profile` distinti; allenamenti con ID differenti nello stesso mese; oppure giornate nutrizionali già esistenti e differenti nello stesso mese, con totali derivati invariati). I casi mensili richiedono replay del ciphertext originale, diff semantico senza perdita e stamp causali completi per ogni campo cambiato. Una modifica della stessa entità, metadata non spiegati, delete, guard, prove parziali o dipendenze più complesse impongono `reconciliation-required`, senza ruotare l'intento. Il collaudo sintetico conserva due vault e due sessioni distinti e verifica la convergenza dopo un HTTP 429 e modifiche indipendenti; i conflitti veri restano da gestire esplicitamente prima del GO. Il percorso rimane candidato; questo incremento non completa SYNC-7D/7E.

`e2e/account/kinde-replica-recovery.spec.ts` esercita il riavvio del documento con due contesti Playwright reali. Verifica che il nuovo runtime recuperi il journal da IndexedDB, converga con la scrittura concorrente e lasci soltanto due ricevute. Il gateway candidato e i Worker eseguono su SQL sintetico, con sessioni di prova emesse dalla stessa funzione usata da Kinde.

Prima dello staging, un avanzamento della revisione tra controllo e lettura dei documenti consente di rileggere entrambi una sola volta, con lo stesso fence e consenso e senza arretrare dalla revisione già osservata. Un secondo avanzamento lascia il journal in attesa di riconciliazione. Epoch o consenso divergenti e revisioni in regressione vengono rifiutati. Il recupero degli intenti già sigillati segue la prova di commit separata.

### CF-03/04 — Bootstrap device Kinde e fence contro revoca locale (18/11/2026)

La composizione candidata `prepareKindeCandidateOwner()` prima riusa/crea il vault device owner-scoped solo dopo consent trusted attivo, poi verifica due volte la sessione, esegue hydration AEAD e infine la replica claim con intento cifrato. `isKindeAccountLocalFitnessClear()` è un gate fitness locale aggiuntivo, distinto dal controllo D1: i marker owner-scoped di revoca/cancellazione e una generazione consenso divergente bloccano letture/scritture anche se una risposta remota ancora riporta active. Hydration, claim e journal lo ricontrollano nei guard asincroni/IndexedDB; revoca non è un diritto all'ACK o all'azzeramento del journal. I test usano IndexedDB effettivo in memoria con controllo dell'envelope cifrato; niente grant runtime su `main` senza API/D1 e lifecycle Kinde verificati.

Se il vault contiene già un claim cifrato, il bootstrap riprende la stessa richiesta prima della hydration. La hydration resta bloccata mentre l'intento attende riconciliazione. In questo caso il bootstrap restituisce `checkpointRevision: null` perché durante quel tentativo non ha installato un nuovo checkpoint. Una richiesta di claim di un'altra epoca Auth resta nel vault e non viene inviata.

Il bootstrap riconcilia anche un batch di consegna già sigillato prima di leggere un nuovo checkpoint. Il bridge di recupero richiede il principal, l'epoca Auth e il consenso attesi e accetta solo la ricevuta esatta del batch. La modalità di recupero lascia al normale sync gli edit successivi, anche se la consegna precedente è già stata risolta da un'altra scheda. Un esito ancora da riconciliare sospende la hydration. La lettura cifrata dello stato workout usata dal commit locale è indipendente dal controllo di consenso sulle scritture device.


### CF-03 — Osservazione del checkpoint D1 con sessione Kinde (17/11/2026)

Il bridge di sola lettura `inspectKindeCandidateCloudCheckpoint` verifica sessione e consenso, continuità del cookie CSRF e della generazione, ADK monouso, scansione D1 revision-fenced, integrità AEAD owner/path e nuova prova trusted finale. `hydrateKindeCandidateArchive` richiede inoltre un vault già autorizzato per l'owner atteso. Nella transazione IndexedDB ricontrolla la stessa apertura del vault, il cookie, il guard del chiamante, la revisione locale pre-scansione e la generazione del consenso. Una modifica concorrente o una transizione di consegna, claim o retirement pendente sospende la hydration. La copia locale conserva il journal. L'adozione della replica e gli ACK richiedono prove separate. Il bridge è usato dalla hydration e dagli export/preflight account; non concede accesso senza il guard del chiamante.


### CF-04 — Claim replica con prova Kinde e recupero locale (18/11/2026, candidato)

`claimKindeCandidateReplica()` collega sessione e consenso trusted, vault device già aperto, owner D1 nel controllo remoto, verifica AEAD completa del checkpoint e doppio controllo stabile prima dello staging. La prova legale locale deve corrispondere alla ricevuta server e viene verificata nuovamente prima e dopo il replay. Il request di claim viene prima registrato nell'envelope cifrato owner-scoped; un claim preesistente viene ripreso con la mutationId invariata, senza rigenerare una richiesta. Un lost ACK, controllo instabile, guest, cambio CSRF/generazione/vault o replica locale scaduta impediscono nuove attribuzioni; la ADK temporanea viene azzerata sempre. La funzione è usata dal bootstrap account; i risultati `adopted`/`already-active` **non** autorizzano da soli fitness, ACK del journal, diritti o cutover Production. La replica già presente si accetta come `already-active` soltanto con incarico e lease coincidenti nel controllo owner-bound.


## Checkpoint Kinde e consenso legale nel baseline (18/11/2026)

Il checkpoint D1 completo e AEAD può alimentare il baseline locale solo dopo
fence del vault e della sessione Kinde. `legalConsent` proviene dallo stato
`active` trusted con versioni correnti e timestamp canonico stabile prima
e dopo la scansione, non da un root cloud assente o obsoleto. Il commit
`hydrateLocal` è vincolato alla revisione locale osservata e preserva
pending e recovery; non crea lease replica, ricevute cloud o ACK.
Il percorso richiede Auth, consenso e replica verificati a ogni utilizzo.
## Collegamento candidato sessione Kinde → journal D1 (CF-03/04)

`src/lib/sync/kindeCandidateJournalBridge.ts` mette in sequenza il boundary
sessione+consenso Kinde, lo stato dell'archivio locale verificato, l'acquisizione
ADK per una sola operazione e la consegna D1 con receipt sul journal durabile.
Il CSRF random della sessione deve restare identico ad ogni attesa e durante
l'ACK: UID e revisioni uguali dopo un re-login **non** dimostrano la stessa
sessione. Nessuna ADK viene acquisita per un journal vuoto; la chiave viene
azzerata anche su errore. Le verifiche non eseguono purge, registrazione
replica o sincronizzazione iniziale; la composizione alimenta bootstrap e normali mutazioni del realm account. Il wiring non certifica recovery, multi-device o integrità E2E Production.

## Protezione trasporto D1 candidato (CF-04)

`src/lib/sync/cloudReplicaTransport.ts` applica un timeout HTTP di 15 secondi e
limiti di lettura alle risposte JSON prima del parsing: fino a otto documenti
cifrati da 950 KB più overhead per `read`/`scan`, 64 KB per il controllo
replica e 16 KB per ricevute, mutation e risposte 428. Il limite è distinto
dalle dimensioni dei *request body* imposte dal Worker D1. Un timeout, una
risposta incompleta o superiore ai limiti, oppure una prova 428 malformata
non autorizzano ACK, riavvii o purge del journal durevole: restano errori di
trasporto e richiedono recovery secondo il protocollo. Il trasporto è ancora
un candidato non collegato al percorso cloud pubblico, dunque questi test
non equivalgono a un collaudo con Kinde/D1 Production.

## Cloudflare D1 — invarianti di trasporto

La presenza di binding `D1_API`, schema e componenti di replica non autorizza da sola l'accesso fitness. Verificare le due D1 Production separatamente e preservare gli invarianti di journal e ACK seguenti.

- **MUST per l'integrazione futura:** mantenere esattamente la separazione memoria → journal IndexedDB durevole → commit D1/receipt → ACK IndexedDB; timeout o 409 non cancellano pending. La receipt di un batch deve includere il digest degli stessi byte ciphertext, replica, consenso, sequenza, revisione ed **epoch account** che il client verifica. Il commit deve inviare `expectedFenceEpoch` dal suo snapshot, verificato contro la generazione Auth trusted prima del CAS.
- **MUST (candidate journal→D1):** `cloudReplicaDurableDelivery.stageCloudflareDelivery()` sigilla il batch e registra nell'**envelope cifrato owner-scoped** un intento con batchId, nonce/ciphertext immutabili, identità e operazioni del prefisso consegnato **prima** di ogni chiamata remota. `resumeCloudflareDelivery()` riusa il batch originale e richiede una receipt hash-bound verificata; un errore remoto, una response persa o un ACK locale fallito non autorizzano la pulizia del journal. Il solo `acknowledgeThrough()` protegge la transizione indivisibile: rimuove il prefisso effettivamente confermato e l'intento D1 nello **stesso update IndexedDB**, con guard sessione verificato dentro la callback e replay delle nuove operazioni rimaste. Rifiutare tentativi contemporanei, risquenziamento, checkpoint, rollback/recupero consenso che invaliderebbero un intento non riconciliato. Nessun ACK D1 è abilitato nel runtime pubblico identity-only.
- **MUST (recupero receipt di replica ritirata, candidato):** `reconcileCloudflareDeliveryReceiptOnly()` legge esclusivamente la receipt del batch cifrato originale, dopo apertura AEAD e con consenso attendibile/guard del proprietario. Se la ricevuta contenuto-bound è confermata, può completare solo l'ACK locale atomico del prefisso corrispondente; se manca, restituisce `unconfirmed` senza chiamare `commit`, cancellare ciphertext o risquenziare pending. La vecchia identità non ottiene un nuovo grant: eventuali operazioni successive, trasferimento a nuova replica e conflitti restano da riconciliare, senza attivazione nel runtime fitness.
- **MUST (orchestrazione CF-04 candidata):** `deliverCloudflareJournalCandidate()` legge controllo e documenti sotto lo stesso epoch/consenso, seleziona un prefisso causale bounded, effettua lo staging durevole e riprende la receipt prima di qualsiasi nuovo batch. Un intento già presente viene ripreso senza generare un altro nonce/batchId. Il runner è isolato e richiede un guard sessione, ADK e CSRF forniti dal futuro percorso Auth: **non è collegato a `replicateJournal()`**. Se il CAS perde e una receipt non è dimostrabile, in caso di `409` il candidato può ristadiare l'intento **soltanto** dopo prova SQL primaria `not-committed`, full scan AEAD della nuova revisione, doppio control identico e prova che i documenti interessati siano rimasti invariati oppure siano modificati esclusivamente su campi indipendenti e verificati, con replica/consenso/epoch/sequence invariati. La prova per documenti modificati ammette soltanto leaf scalari `profile` disgiunti o entità mensili indipendenti: allenamenti con ID diversi oppure giornate nutrizionali già esistenti e diverse. Richiede field stamp completi senza guard, delete e clock inspiegati; per la nutrizione i totali derivati devono restare invariati e il replay diagnostico deve ricostruire esattamente il documento cloud. Altri casi richiedono riconciliazione esplicita. Il nuovo batchId e i nuovi ciphertext sono salvati insieme nell'owner-vault con il medesimo prefisso causale; il journal e i nuovi edit non vengono ACKati. `retry-staged` non invia il nuovo batch: il replay avviene soltanto in una successiva invocazione. Qualsiasi risultato `committed`/`inconclusive`, scansione falsificata, documento modificato senza prova di indipendenza o controllo instabile lascia l'intento originale inalterato.
- **MUST (prova di non-commit D1):** `POST /v1/sync/commit/status` legge dalla **primaria in un'unica SELECT** la revisione account e l'eventuale ricevuta del batch originale, vincolata a owner, consenso, epoch, sessione e hash dell'intero body cifrato. Il solo `409`, il timeout o una lookup separata della receipt non provano l'assenza di commit. Soltanto `not-committed` con revisione ormai avanzata e receipt assente dimostra che quel CAS non può più riuscire nella stessa generazione; `committed` non è un ACK locale e richiede comunque la ricevuta contenuto-vincolata. Il candidato esegue il rebase solo dopo `not-committed` provato, full scan ADK/AEAD, doppio controllo del registro e sostituzione atomica dell'intento (con `retry-staged`), senza ACK o consegna immediata. L'attivazione reale richiede ancora Auth/ADK, claim, consent e test provider.
- **MUST (intent di replica candidato):** `cloudReplicaClaimRecord.ts` valida il body immutabile della registrazione; `stageCloudflareReplicaClaim()` salva `mutationId`, checkpoint clock, consenso e revisione nell'owner-vault IndexedDB **prima** della richiesta. `resumeCloudflareReplicaClaim()` riusa la richiesta; una ricevuta storica non autorizza l'adozione. Una receipt storica `reconciliationRequired` **non** autorizza automaticamente un grant: dopo una revisione indipendente è riutilizzabile soltanto se due letture stabili del registro dimostrano l'incarnazione ancora `active` con metadata di receipt immutati e checkpoint clock originale invariato, una nuova scansione AEAD completa della stessa revisione presenta il **medesimo clock staged**, e `adoptReplicaCheckpoint()` verifica la mutationId, l'identità locale e la sessione dentro il commit IndexedDB, eliminando l'intento nella stessa transazione. Se cloud clock, replica, consenso/epoch o registro divergono, restituire `reconciliation-required` senza toccare journal/ciphertext; la rebase di claim dopo 409 è ammessa **solo** con prova SQL primaria atomica di assenza del ledger e revisione avanzata, scansione AEAD nuova, doppio control stabile e sostituzione dell'intento nel vault prima di riprendere la rete. L'incremento della [PR #1072](https://github.com/gernotfound/logbook/pull/1072) ristadia nel vault owner-encrypted i claim **già committati** solo quando la stessa replica attiva e tutti i metadati attestati dalla receipt rimangono invariati, due controlli coincidono e il clock cloud avanzato è derivato da full scan AEAD della revisione attuale; una nuova mutationId viene salvata **prima** del replay e non è grant/ACK. Gli altri claim non adottabili e l'integrazione runtime account restano aperti. Una revoca del consenso non rende il vault illeggibile, ma blocca sempre il vecchio replay.
- **MUST (claim e modifiche offline tardive):** se dopo lo staging esistono operazioni ancora appartenenti alla replica precedente, il solo registro `active` non autorizza il replay della mutation originale: il lease può scadere prima della scelta SQL e trasformare un checkpoint in una nuova iscrizione. Prima di `replica/claim`, una lettura autenticata e hash-bound della **primaria** deve provare `committed` sulla richiesta esatta; `inconclusive`, `not-committed` ed errori preservano intento e journal senza nuova scrittura. Anche con prova `committed`, il client può adottare solo una receipt `checkpoint` della stessa incarnazione, dopo gli ulteriori fence AEAD/control/IndexedDB. Una modifica locale che arriva mentre un claim è già in volo può ancora richiedere riconciliazione distinta: questa protezione non completa il recupero multi-tab di SYNC-7D.
- **MUST (retirement D1 candidato):** prima di `replica/retire`, `stageCloudflareReplicaRetirement()` salva nell'owner-vault il mutationId, consenso, epoch e target incarnation immutabili. `resumeCloudflareReplicaRetirement()` riusa la stessa richiesta per recuperare il lost ACK; anche con ricevuta corrente deve osservare due controlli remoti coerenti e uno slot `retired` corrispondente prima di eliminare l'intento nella transazione IndexedDB, senza ACK di business journal. La ricevuta storica autenticata alla richiesta può autorizzare soltanto la chiusura dell'intento di retirement se **due letture remote identiche** confermano ancora la medesima generazione `retired`, stesso stato receipt (lastSeq/lease/checkpoint), consenso/epoch invariati e revisione non precedente alla ricevuta: un aumento indipendente della revisione non invalida di per sé un retirement già riuscito. Una receipt storica e due controlli identici che provano una generazione successiva con replicaId diverso autorizzano soltanto `superseded` (chiusura intento, nessun ACK/GC); riuso alla stessa generazione, controllo instabile o consenso cambiato preservano l'intento; il retry **staged** con nuova mutation dopo CAS 409 è ammesso soltanto quando la query primaria congiunta su revisione/ledger prova `not-committed` e la stessa generazione originale è ancora `active`, due control identici e consenso/epoch invariati: nel percorso automatico il lease deve essere scaduto oltre 5 minuti; nel percorso esplicito (candidato 0019) il registro deve attestare owner e testimone confermato `lastSeq/checkpointAtMs/leaseUntilMs` immutati. L'update IndexedDB MUST sostituire l'esatto intento dopo il fence sessione, senza ACK journal. Staging/resume MUST impedire il ritiro della replica locale corrente, che potrebbe ancora possedere journal da inviare. Esiti incerti, lease rinnovati e slot riutilizzati conservano la mutation originale. Mai dedurre un ACK business o una prova di GC da tale chiusura. Staging delivery, claim e retirement sono mutuamente esclusivi; senza Auth/consenso live validati il percorso resta solo candidato.
- **MUST:** i DTO Protocol 3 pubblici e l'HTTP `replica` contengono **solo** `slot`, `replicaId`, `generation`; non usare lo spread dell'identità locale completa (porta `leaseUntilMs`, `checkpointAtMs`) per costruire `_sync.writer` o il payload Zod. TypeScript `Pick` non elimina campi a runtime. Test di regressione reale obbligatorio con `ReplicaIdentity` completo.
- **MUST:** una scansione account completa include root e tutti i mesi con paginazione bounded e revisione/fence uguale a ogni pagina. Un cambio concorrente causa restart/fail-closed, mai hydration parziale. Ogni envelope deve essere aperto con ADK/UID/path e autenticato **prima** che uno snapshot sia considerato idoneo al merge; la sola `_sync` pubblica non basta.
- **MUST (Cloudflare Auth/D1 candidate, branch #1083):** il digest del token di sessione proviene esclusivamente dal service binding privato `AUTH_GATE` e viene ricontrollato dalla D1 nella stessa transazione che legge snapshot/receipt/repliche o scrive documenti e membership. `withSession('first-primary')` non sostituisce il predicato Auth; scadenza, logout, cambio Auth epoch, account disabilitato e assenza della prova di consenso iniziale corrente devono impedire l'accesso se precedono lo snapshot SQL. Il predicato verifica la revisione dispari corrente con prova di consenso e generazione coerenti; SEC-3 gestisce riaccettazioni monotone. Non ripristinare il vincolo fisso a revisione 1. Batch di lettura compositi coerenti; nessun ACK restituito dopo prova di accesso fallita. Le risposte già prodotte prima del logout sono eventi precedenti, non prova di futura autorizzazione. La prova del contratto SQL non certifica runtime Cloudflare o un nuovo formato.
- **MUST:** il client ottiene il registro `POST /v1/sync/control` come snapshot autorevole. La sua revisione/epoch/consenso devono coincidere con la lettura di tutti i documenti che alimentano il merge; `stableFrontierFromControl()` usa **solo** checkpoint delle repliche attive. Il CAS server controlla nuovamente revisione, owner, consenso, epoch e identità. Le mutation `replica/claim` e `replica/retire` candidate avanzano ora la stessa revisione del registro nella transazione D1 con ricevuta e trigger CAS, impedendo scan parziali validi con un vecchio frontier. L'ID di mutation/intent e il risultato devono essere durevoli e riutilizzati dopo timeout: una risposta persa non è una prova di mancata registrazione. La ricevuta storica di claim/retire può essere ricercata anche dopo revisioni successive dello stesso account/epoch, ma `reconciliationRequired` **non è un grant attuale**: il client riceve un errore tipizzato e può rivalutare il claim esclusivamente con full scan AEAD e clock staged invariato più doppia lettura del registro per la stessa replica attiva; per retirement deve dimostrare la corrispondente replica ancora ritirata. Quando queste prove mancano non eliminare l'intento né inventare ACK. **Solo per un 409 claim o retirement** si può ristadiare una nuova mutationId dopo una risposta autorevole `not-committed`: la stessa query SQL sulla **primaria** deve osservare insieme nessuna receipt della mutation originale e una revisione corrente maggiore di quella attesa (CAS antico quindi definitivamente impossibile). Prima di sostituire nel vault l'intento originale il client MUST verificare medesimo consent/epoch, revisione della prova, due controlli identici e mutationId/replica/sessione dentro l'update IndexedDB. Per il **claim** è obbligatoria anche una nuova scansione AEAD completa della revisione attuale; per il **retirement** serve invece la replica originale ancora attiva e non coincidente col writer locale; per quello automatico lease scaduto oltre lo skew, per quello esplicito testimone confermato invariato. Il nuovo intento `retry-staged` MUST essere persistito prima di mandare il nuovo body, preservando il journal; `committed`/`inconclusive`/errori non autorizzano un rebase. La prova non è conferita dal solo 409, da un clock pubblico o da una lettura su replica D1 eventualmente in ritardo. Claim/retirement storicamente committati ma con membership non più riconciliabile richiedono ulteriori flussi distinti; il semplice 409 non è una prova di non-commit. Il server verifica il checkpoint clock contro il join degli `_sync.clock` pubblici in D1, ma questa prova **non sostituisce** la scansione completa AEAD e il fence IndexedDB che il client deve completare prima di adottare la replica.
- **MUST (audit Protocol 3):** `_sync.writer.seq` attesta l'**ultima sequenza del batch**, ma `_sync.clock[writer.slot]` di un singolo documento può essere inferiore se quel documento è stato toccato da una sequenza precedente. Richiedere che ogni documento abbia la sequenza globale falsificherebbe la prova causale e rifiuterebbe batch legittimi. Verificare che il dot dell'actor nel documento sia positivo **e non superi `writer.seq`**, senza fabbricare clock: regressioni con journal reale root+mese e sequenze distinte. Il body HTTP complessivo deve poter contenere gli otto envelope da 950 KB ciascuno, ma questa compatibilità del contratto **non prova** che parsing/hashing sotto 10 ms CPU del Worker Free sia sostenibile: serve misura provider prima del GO.
- **MUST:** snapshot iniziale, checkpoint e server CAS rispettano owner/session epoch, consenso, slot/generation/lease, causal metadata, size limit e max 8 documenti per write. D1 `batch()`/trigger deve abortire le scritture concorrenti senza no-op; non spostare il semantic merge (che richiede ADK) dentro il Worker.
- **Collaudo residuo:** Auth, consenso, replica/journal/ACK e erasure sono integrati nel percorso fitness; non dedurre l'esecuzione effettiva da codice o fixture. Verificare D1 reale, CPU/quote Free, multi-device e recuperabilità essenziale secondo #1063. Frontier pubblico non prova decrittazione AEAD.

## Integrazioni supplementari candidate

### Ripresa owner-neutral del journal (18/11/2026)

L'owner che consente il replay foreground deve coincidere esattamente
con l'UID del provider registrato in `authenticatedIdentitySource`.
Un hint IndexedDB/localStorage, un owner guest o una sessione precedente
non autorizzano il replay. Il controllo UID è solo un prerequisito:
mantenere fence Auth, consenso, generazione, journal durevole e ACK
verificabile nelle transazioni effettive. L'owner-neutral store non dipende dal provider.

## Nessun successo cloud senza identità e prova di journal

La sola assenza di una sessione autenticata non prova `synced`: un account può avere un journal IndexedDB durevole da consegnare. Il writer D1 deve verificare owner, sessione, consenso, archivio, commit remoto e ricevuta prima dell'ACK locale. Per il guest genuino il successo riguarda soltanto la persistenza locale verificata; per un account non autorizzato il journal rimane invariato. Nessun fallback e nessun ACK dedotto dall'assenza di identità.

Il recupero esplicito del prefisso guest originale può sigillare un batch con CAS successivo all'ACK soltanto se il journal e il baseline storico sono provati dall'escrow e la scansione AEAD intera contiene il prefisso originale o suoi successori strettamente causali, senza documenti residui già presenti né identità mensili duplicate o con metadata causali in altri mesi (incluse cancellazioni). Documenti peer aggiuntivi o aggiornati vengono preservati, non ACKati dal journal originale. La proof owner-bound lega il nuovo CAS e l'envelope; il sender/ACK richiedono l'ID esatto dedicato anche per receipt-only; una proof prefix obsoleta blocca entrambi senza riaprire il percorso ordinario, mantenendo l'envelope strutturalmente leggibile per i diritti. Un import originale non finalizzato blocca anche i rinnovi di generazione consenso e le mutazioni/adozioni della replica dopo la receipt, a journal vuoto. Non cambiare la revisione della receipt precedente per far coincidere il CAS. Una revisione avanzata dopo lo staging non autorizza un nuovo invio implicito: soltanto la prova primaria not-committed per l'ID originale e una nuova prova integrale del prefisso/successore disgiunto dal residuo consentono un nuovo ID, CAS e proof atomici. Lo stesso journal non viene risquenziato; un gesto successivo riprende il sostituto. Una prova committed impone receipt-only.
