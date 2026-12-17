# Bozze, workout e stato device — TheLogBook

**Quando leggere:** workout/timer, editor storico, input bufferizzati, bozze datate, testimoni e background/reload.

**Decisione PO 14/12:** per account, i testimoni di editing comprendono il permesso di connessione/readiness del [contratto storage](storage-and-sync.md#offline-e-riconnessione). Dopo una disconnessione osservata nessun nuovo valore, comando timer, autosave, tombstone di editor o flush business può usare il vecchio permesso. Conservare le bozze già cifrate; il tempo derivato da timestamp può trascorrere senza scrivere. Riapertura solo dopo nuova prova trusted e verifica della copia esatta, mai nuovo avvio o promozione automatica a seduta completata. I readback di recovery e la pulizia esatta conseguente a commit verificato restano distinti da nuovi intenti. Guest offline invariato.
**Non inferire:** una copia condivisa o una doppia lettura non sono CAS atomico cross-tab; conservare le prove indipendenti.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Ambito:** le regole di replay e journal causale sotto riguardano guest/Protocol 3. Per il candidato account Protocol 4 seguire [account online-first](account-online-sync.md): sessione e revisione server correnti, nessun replay automatico fra sessioni; preservare testimoni, bozze, timer e guard di cleanup fino a equivalenza dimostrata. Non assumere che la presenza del writer V4 dimostri l'integrazione degli editor.

## Boundary corrente

I salvataggi passano dal vault [cifrato](secure-storage.md) owner-scoped, anche per il guest. Un payload guest testuale significa contenuto interno non avvolto dal record di consenso account: **non** autorizza plaintext at-rest o scritture senza vault attivo. `localWorkout` device e `activeWorkout` cloud restano distinti.

Fonti principali: `src/lib/sync/workoutDeviceIntent.ts`, `workoutRecoveryDraft.ts`, `bufferedDraftEpoch.ts`, `bufferedDraftWriterIntent.ts`, `datedDraftEpoch.ts`, `datedDraftWriterIntent.ts`; hook, componenti e test chiamanti vanno cercati per ogni intervento.

## Mappa delle copie device e delle relative prove

| Copia | Identità minima | Prova necessaria per uso o cleanup |
|---|---|---|
| Workout e `workout-intent:<id>` | Owner, workout, generazione, sequenza e ID casuale dell'intento | Revisione consenso, catena degli antenati, testimone immutabile e journal coerenti |
| `draft:buffered:*` e testimoni | Owner, revisione, `workoutId`, `fieldId` e ID business di serie/segmento | Copia osservata, witness, sessione corrente; mai il solo indice DOM |
| Bozze esercizi/routine e check-in | Owner, chiave completa, workout quando previsto, revisione | Origine Auth/consenso coerente fino al commit Domain Operations |
| Bozze datate `draft:<kind>:<date>` | Owner, tipo, data e revisione | Immagine osservata e marker fra schede; nessuna adozione di una copia concorrente |
| Editor storico, timer e recovery | Owner, contesto business e copie device pertinenti | Reload barrier, autenticità, confronto prima di sostituzione o rimozione |

**MUST:** questa tabella orienta la ricerca, non sostituisce i guard di seguito. Owner e revisione non identificano da soli il workout; `localStorage` non offre CAS atomico cross-tab. In caso di ambiguità, conservare ciphertext e testimoni e bloccare replay o cleanup.

## Guest→Kinde: copie dispositivo fuori dallo snapshot (candidato CF-03, PR #1667)

La sorgente `UserData` e l'escrow account non includono i byte dei record device-only (`sealed:workout`, `sealed:timer`, `sealed:draft:*`, testimoni workout e recupero editor). `assertNoGuestDeviceRecoveryCopies` ne rifiuta la presenza prima della prenotazione/staging e durante la verifica account del digest guest: non è mai lecito dichiarare una copia nel cloud solo perché l'archivio IndexedDB è coerente. Le copie vengono conservate, non eliminate per sbloccare il gate.

Dal momento in cui esiste una prenotazione Kinde guest, `writeDeviceValue` nega nuove scritture e rimozioni sincrone e ripete il controllo prima/dopo il salvataggio; una prenotazione corrotta non equivale a nessuna prenotazione. Il blocco persiste dopo reload/tra schede **che eseguono il codice aggiornato** e si libera soltanto con annullamento esplicito, dopo avere ritirato prima il marker `guestKindeHandoff` e ogni escrow account. `localStorage` non fornisce CAS tra schede e la barriera non autorizza cleanup, cutover o la riapertura di fitness Production. La schermata di attesa è montata con l'issuer Kinde in modalità fitness; `src/components/UI/AppGuestAccess.tsx` senza `candidateIssuerOrigin` mostra il dialogo di blocco del trasferimento. Il collaudo e le regressioni devono dimostrare la protezione di RAM/UI e schede con versioni miste, senza perdita di dati; la sola presenza del componente e i test sintetici non attestano la protezione del runtime reale.

## Bozze bufferizzate del workout

**MUST (CRITICAL, fresh start):** le bozze `draft:buffered:*` di un account autenticato si leggono esclusivamente come record owner-scoped con nome, formato `__logbookBufferedDraft: 1` e revisione positiva di consenso verificata. Un payload testuale pre-lancio, anche se custodito da ciphertext corrente e con consenso alla prima revisione, non prova l'origine: non importarlo, non sovrascriverlo e non cancellarlo durante una scrittura/cleanup. Le scritture account richiedono la generazione corrente del consenso; la mancanza del marker non autorizza un salvataggio senza revision. **La modalità ospite conserva intenzionalmente il formato testuale attuale** dentro l'archivio cifrato del guest. Rimangono immutati i witness indipendenti, i confronti della copia osservata, i Web Locks/lifecycle gate e l'esportazione esplicita delle prove di recupero.

## Intenti workout e provenienza

**MUST (CRITICAL):** le modifiche a un workout autenticato utilizzano un intento monotono nel record workout device-critical e una copia sincrona AEAD immutabile per ogni modifica (chiave casuale owner-scoped, non secondo journal). La copia è scritta PRIMA dello snapshot condiviso: due schede non possono sovrascrivere l'unica evidenza prima del commit. Ogni intento contiene il riferimento alla versione precedente; copie antenate vengono eliminate solo dopo prova che il discendente è stato registrato in IndexedDB insieme al journal.

Rami divergenti falliscono chiusi preservando le copie, mentre le modifiche rapide della stessa linea vengono riconciliate senza duplicazione. Il commit IndexedDB del workout e del journal registra atomicamente generazione e sequenza dell'intento; al bootstrap autenticato, prima della hydration cloud, l'intento più recente viene riapplicato solo quando il legame col journal locale è dimostrabile. **MUST (CRITICAL):** ogni nuovo intento workout sincrono account conserva obbligatoriamente la revisione positiva di consenso locale da cui proviene.

Prima del replay dopo un crash, tale revisione deve corrispondere alla revisione dell'envelope, con riconvalida **nella transazione IndexedDB** che crea il journal. Un intento account privo di revisione non può essere automaticamente recuperato, nemmeno nella prima generazione; la copia cifrata rimane conservata, senza replay né cancellazione.

**MUST (CRITICAL, replay workout):** prima di pubblicare nel journal un intento ricavato da una scansione di recupero, ricontrollare dentro la callback di aggiornamento IndexedDB (dopo gli eventuali `await` intermedi) che snapshot condiviso, insieme delle testimonianze indipendenti e contenuto di ogni testimonianza coincidano con quelli usati per scegliere il candidato. Un nuovo ramo o una copia modificata bloccano il commit preservando IndexedDB e testimoni; la scansione non è uno snapshot atomico cross-tab e le scritture successive alla verifica restano un limite distinto.

**MUST (CRITICAL, riparazione snapshot post-commit):** dopo che il journal ha confermato un intento, il recupero non deve interpretare un record `workout` presente ma non riconosciuto come intento come chiave assente: può essere l'unica copia device-only di una modifica concorrente. Non sovrascriverlo e conserva la testimonianza indipendente. Un intento condiviso differente può essere sostituito soltanto se è un antenato più vecchio dimostrato sia dalla catena del candidato sia da una sua copia indipendente autenticata equivalente; in caso contrario bloccare la riparazione.

Una chiave veramente assente resta riparabile, senza attribuire atomicità cross-tab a `localStorage`. Commit ritardati e vecchie tab non possono regredire la sequenza. La stessa generazione e sequenza non provano l'idempotenza: i nuovi intenti portano un identificativo casuale per ogni modifica, salvato atomicamente nel journal; identità divergenti bloccano commit e recovery preservando journal e snapshot. Gli intenti device e i marker `lastWorkoutDeviceIntent` privi dell'identificativo casuale corrente non sono supportati: parser, commit e recovery li rifiutano senza replay, riscrittura o cleanup.

Non usare più l'equivalenza dei payload come sostituto dell'identità della modifica; copie e ciphertext originali restano intatti. Disaccordi fra generazioni/ownership e record alterati bloccano il replay conservando la copia device, mai overwrite silenzioso. **MUST (CRITICAL):** gli snapshot workout *plain* owner-scoped, distinti dagli intenti AEAD con journal, devono registrare nella stessa copia sincrona cifrata la revisione di consenso di origine.

Nel bootstrap, nella hydration dopo consenso, nel recupero editor, negli allineamenti bulk e prima di sostituire o rimuovere una copia esistente, la revisione deve coincidere con quella corrente e con l'envelope quando disponibile. Uno snapshot account senza `consentRevision` non è adottabile nemmeno nell'epoch iniziale (1): l'origine non è verificabile. Conservare l'originale senza hydration, journal, riscrittura o cancellazione automatica; una nuova copia account richiede il marker corrente. Gli snapshot guest mantengono il formato attuale senza revisione account.

Il vecchio ciphertext deve rimanere preservato, senza promozione in Zustand o journal e senza sovrascrittura automatica. Il contesto separato dell'editor storico, che può contenere una sessione sospesa, conserva anch'esso la generazione di consenso; per un account la copia senza `consentRevision` non viene ripristinata né sovrascritta automaticamente, neppure alla prima generazione. In assenza del marker corrente il writer account non crea un nuovo contesto; il guest mantiene il contratto senza marker. I byte originali restano disponibili per il recupero esplicito. Il nuovo wrapper device-only non cambia il Local Envelope né il Sync Protocol.

La decodifica di un backup JSON, distinta da qualsiasi replay automatico, resta una scelta esplicita dell'utente.

**MUST (CRITICAL, provenienza intenti workout account):** ogni nuovo `workout-intent:<id>` e snapshot condiviso di intento per un account contiene `consentRevision` positiva della generazione corrente. L'assenza del marker impedisce di creare nuove copie; una copia account senza revisione non viene adottata, riprodotta nel journal, sovrascritta o ripulita automaticamente neppure nella prima generazione. Anche il commit atomico IndexedDB rifiuta un intento senza provenienza o con revisione diversa dall'envelope, e la catena di antenati deve avere lo stesso testimone. Copie originali conservate per export esplicito; l'intento device guest non richiede revisione di account. Non cambiare Web Locks, identificativi indipendenti, ordinamento recovery o deduplicazione del journal.

## Testimoni e concorrenza degli input bufferizzati

**MUST (CRITICAL, provenienza testimonianze bufferizzate account):** una nuova testimonianza indipendente `draft:buffered-intent:*` di account autenticato contiene sempre una revisione di consenso positiva; l'assenza del marker corrente impedisce di creare un nuovo testimone. Una copia account senza `consentRevision` non può essere scelta per autorecovery, riscritta o cancellata automaticamente neppure nell'epoch 1: rimane preservata nel device e nel backup ed è leggibile solo tramite l'anteprima esplicita con provenienza `unknown`. Per il campo richiesto l'assenza del dato blocca l'autorecovery, senza impedire la lettura di un altro campo con testimonianze valide. Il guest non necessita della revisione account. I controlli di provenienza non alterano l'autenticazione degli altri testimoni né i fence di concorrenza.

**MUST (CRITICAL, testimoni indipendenti delle battute tra schede):** l'aggiornamento sincronico di un input bufferizzato owner-scoped con ID stabile registra **prima** della scrittura condivisa un testimone device-local protetto, con identificatore casuale per editor `draft:buffered-intent:<id>`, contenente owner, chiave canonica con workoutId, revisione consenso e *ultimo* valore.

Due editor/tab non usano la stessa chiave testimone anche quando si contendono la medesima chiave canonica; ogni editor aggiorna il proprio testimone solo dopo prova della copia precedente; dopo conferma parent e pulizia canonica riuscite può consumare soltanto la propria testimonianza o l'esatta testimonianza sorgente già verificata e confermata, mai una copia concorrente cambiata. Qualsiasi errore dopo il primo salvataggio indipendente lascia l'originale intatto; la copia canonica non può essere interpretata come unica prova.

Al bootstrap del campo, leggere anche i testimoni nel namespace owner: se più testimonianze non compongono una sola catena causale verificata, oppure l'ultima copia non coincide con la bozza condivisa, **non** scegliere un vincitore arbitrario né ripubblicare dati; preservare tutte le copie e segnalare blocco/recupero esplicito. Una testimonianza unica, o una catena autentica e completa che termina con la copia condivisa, può essere recuperata; la pulizia delle copie esatte avviene solo dopo commit confermato.

Se la copia sorgente viene così consumata mentre l'editor originario è ancora montato, il suo successivo *nuovo* input deve essere registrato prima sotto una nuova chiave casuale; solo il caso di chiave davvero assente autorizza questa rotazione, mai uno slot modificato/corrotto, un errore storage o una generazione di consenso diversa. La barriera sulla bozza canonica resta attiva e può rifiutare la pubblicazione dell'editor obsoleto, conservandone la nuova testimonianza per il recupero.

Una vista di diagnostica esplicita in Impostazioni → Dati e backup può mostrare soltanto su richiesta e con consenso attivo le copie indipendenti dello stesso owner (massimo 1.024 testimonianze, 100.000 caratteri per copia e 1.000.000 aggregati), distinguendo revisione attuale, precedente o non verificabile. La vista è **in sola lettura** e non autorizza recupero, scelta automatica, rietichettatura, cancellazione, sync o sblocco di `localPersistenceBlocked`. Letture corrotti o concorrenti devono fallire chiuse, lasciando intatti gli originali; il Backup JSON resta l'esportazione di recupero esterna.

**MUST:** la lettura dei testimoni bufferizzati e le anteprime esplicite dei testimoni bufferizzati/datati verificano nuovamente la revisione del consenso **dopo** l'ultima rilettura dei valori autenticati, prima di restituire dati o provenance `current`; un cambio osservabile blocca il risultato e conserva le copie originali. Non è una transazione cross-tab né protegge contro interleaving invisibili.

Il limite di 64 testimoni riguarda la singola chiave canonica, non l'intero owner: una testimonianza ben formata riferita a un altro campo rimane esportabile anche quando appartiene a una revisione di consenso precedente e non può bloccare il campo corrente. Provenienza sconosciuta, metadati corrotti e storage unreadable restano fail-closed, perché non è dimostrabile che il testimone sia estraneo al campo. Il controllo di epoch resta obbligatorio per i testimoni del campo richiesto.

In ambiente senza Web Locks, le chiavi distinte non creano mutual exclusion per la vista canonica né per il commit business concorrente; garantiscono invece che due valori arrivati allo storage possano essere esportati senza affidarsi all'ultimo writer. I testimoni sono dati device-local di recupero, non Domain Operations, non una seconda replica automatica. La loro eliminazione ordinaria non anticipa una conferma effettiva del valore.

**MUST (recovery con successione causale):** quando un nuovo editor recupera una testimonianza coerente e modifica il valore, scrive una chiave indipendente con riferimento alla revisione esatta della precedente; non prende possesso dello slot di un altro editor che potrebbe essere ancora montato. Al mount la sola eccezione alla regola dei più testimoni è una catena lineare integralmente verificata, con tutti i predecessori presenti e immutati e la copia canonica uguale all'ultima testimonianza. Più radici, ramificazioni, revisioni mutate, antenati assenti o copia canonica differente impongono conflitto fail-closed.

Dopo conferma, pulire solo copie esatte appartenenti alla catena.

**MUST (CRITICAL, concorrenza bozze bufferizzate):** ogni editor con identificativo stabile conserva l'immagine *esatta* della copia device letta al proprio mount o restituita dalla sua ultima scrittura riuscita. Le successive write, required-update capture, callback di flush business e cleanup dopo conferma verificano che il record corrente corrisponda a tale immagine: un editor obsoleto non può ricavare una nuova baseline leggendo l'ultima bozza di un'altra scheda e poi sovrascriverla o cancellarla. Il conflitto blocca il commit della bozza e segnala il problema preservando la copia corrente e l'input visibile.

Un edit successivo dello stesso editor aggiorna la baseline solo dopo una write realmente riuscita; i campi non persistibili senza identificativo continuano ad avere il contratto preesistente e la protezione required-update. **Limite reale:** localStorage non espone compare-and-swap transazionale, quindi questa verifica protegge interleaving osservabili e cleanup obsoleti ma non costituisce mutua esclusione di due write simultanee di JavaScript realm diversi; per una garanzia forte di concorrenza cross-tab serve serializzazione/Web Locks o record di intenti indipendenti, con ulteriori verifiche di recovery.

Non dichiarare risolte quelle gare simultanee dalla sola CI.

## Identità di workout, istanze, serie e segmenti

**MUST (CRITICAL, identità delle istanze di esercizio):** due occorrenze dello stesso `exId` sono istanze differenti del workout, identificate da `SessionExercise.id`. Ogni campo con destinazione business per-istanza montato nella scheda (standard tecnico, serie normali, continuazioni, dropset e isometrie) usa una chiave DOM/bozza distinta per istanza; per una serie include anche `SessionExerciseSet.id` e, ove presente, l'ID della continuazione. L'editor delle note di catalogo è l'eccezione intenzionale: solo il suo ID DOM è distinto, perché la chiave business e quella di recupero sono condivise. Lo scope del workout resta obbligatorio. Le note di preparazione continuano a modificare la voce **condivisa** di catalogo tramite `exId`: isolare l'editor e la sua bozza non crea una seconda nota business. Reorder di istanze con ID stabili non può riassociare il draft all'altra istanza. Gli ID derivati da sole posizioni non sono una garanzia per workout malformati privi di identità business e non autorizzano migrazioni di dati pre-lancio.

**MUST (CRITICAL, identità delle continuazioni di serie):** i campi bufferizzati di segmenti avanzati, dropset e isometrie in un workout usano il rispettivo ID persistente del figlio, oltre all'ID della serie e allo scope workout; la posizione nell'array non è identità di recupero. Il callback di update/cleanup è indirizzato allo stesso ID figlio nel mutation boundary e deve essere un no-op se quell'ID è stato rimosso, anche se il suo indice è stato riutilizzato. Ordine, etichette e indici UI possono cambiare senza riassociare la bozza a un altro segmento. Nessun recupero automatico di chiavi basate sui vecchi indici: il perimetro fresh-start non le supporta.

**MUST (CRITICAL, identità workout per input bufferizzati):** l'owner e la revisione del consenso non bastano a distinguere due sessioni nella stessa generazione. Nell'editor di un workout attivo, storico o nella valutazione finale, l'ID immutabile del workout deve appartenere anche alla chiave sincrona `draft:buffered:<kind>:<workoutId>:<fieldId>`. Il contesto proviene esplicitamente dal workout mostrato, non da un nome DOM riciclabile o da una deduzione globale; al cambio workout i campi sono rimontati e il cleanup della vecchia vista NON inoltra input sporchi al nuovo workout.

Valori nello stesso scope tornano recuperabili dopo il riavvio; ogni cleanup cancella soltanto la chiave del workout originario. Le precedenti chiavi non qualificate `draft:buffered:<kind>:<fieldId>` non sono prova di appartenenza al workout corrente anche se hanno già un marker di consenso corretto: conservarne i bytes originali per recupero esplicito e NON migrarle automaticamente, sovrascriverle o trasformarle in una nuova bozza della sessione. Nessun cambio dei normali `id` HTML né obbligo per altri form non-workout di assumere un'identità sessione inesistente.

Nei backup il segmento workoutId fa parte della chiave di recupero, che resta soggetta a limiti di capienza/nome e al ripristino esplicito senza replay cross-workout.

**MUST (CRITICAL, input bufferizzati workout):** le chiavi sincrone `draft:buffered:input:<workoutId>:<fieldId>` e `draft:buffered:textarea:<workoutId>:<fieldId>` possono contenere serie, note o altre informazioni sanitarie ancora non confermate dal commit business. Nuove copie account devono associare owner, key e `consentRevision` ai valori in un unico record device cifrato; una copia account testuale priva di provenienza non può essere riapplicata automaticamente, nemmeno nell'epoch iniziale.

La lettura al mount, la scrittura di ogni keystroke, il flush verso i callback di business, il tentativo di flush pre-reload e il cleanup dopo conferma devono verificare la revisione d'origine e la sessione catturata; nessuna tab montata può promuovere dati della vecchia generazione o cancellare una copia con provenienza incerta. Un errore di provenienza/storage deve preservare i bytes e bloccare il flush, non essere trattato come normale assenza di bozza. Il guest mantiene un payload interno testuale nel proprio namespace cifrato; nessuna eccezione al vault attivo.

Un backup device-only non costituisce prova di una revisione diversa, né implica recupero automatico dopo l'importazione.

## Bozze catalogo e check-in

**MUST (CRITICAL, bozze catalogo allenamento):** le bozze `draft_exercise` e `draft_routine` sono recupero device-local di dati destinati a Domain Operations e non possono essere considerate correnti sulla sola base dell'owner o della cifratura. Per owner autenticati ogni copia nuova deve conservare la revisione di consenso di origine nel medesimo record cifrato (con nome della chiave e owner); prima di hydration UI, edit/cleanup e commit business verificare il legame con il consenso e la sessione originali. Un form rimasto montato non può rietichettare i propri valori con un'epoch più recente. Le copie account prive di prova di owner/nome/revisione sono incompatibili anche nell'epoch iniziale: non adottarle, cancellarle né sovrascriverle automaticamente; il formato guest attuale resta supportato. Errori di persistenza dei draft devono essere visibili e bloccare i percorsi di salvataggio dipendenti, non trasformati in avvisi silenziosi. Guest invariato. Restore device-draft da backup esplicito non prova una nuova epoca né autorizza reimport automatico.

L'editor schede Kinde candidato apre `draft_routine` con un Web Lock
esclusivo per owner e record. Il vault attivo, la sessione Kinde e il
consenso verificati autorizzano una copia della DEK limitata alla vita di
quell'editor e alla sola chiave device. La prova del ciphertext osservato
si controlla a ogni edit, rimozione e dentro la transazione del journal.
L'editor mostra soltanto modifiche già scritte in forma cifrata. Dopo un
reload serve riaprire il realm verificato prima di recuperare la bozza.
La transazione ricontrolla anche i valori di partenza della scheda e gli
esercizi nuovi. Prima del commit marca la copia esatta come tentata. Se
il browser si interrompe o la rimozione non è confermabile, la copia
rimane ispezionabile senza ripetere l'intento. Dopo prova di durabilità
locale, anche con journal ancora in attesa, si rimuove soltanto la copia
di quel tentativo. Il Web Lock serializza gli editor che lo rispettano.

L'editor Kinde degli esercizi personali applica lo stesso contratto a
`draft_exercise`, con un lock e una copia cifrata distinti. Il commit
confronta i campi modificabili di partenza e ricontrolla l'unicità del
nome. Una bozza di scheda e una bozza di esercizio possono coesistere.
In Protocollo 4 gli editor di schede, esercizi e cicli mostrano i campi
verificati quando la base è cambiata. Una nuova modifica preserva la
bozza precedente come prova cifrata non portabile. Dopo una cancellazione
solo un nuovo input può creare un elemento con un nuovo ID.

Il candidato Kinde conserva l'editor dei cicli in `draft_training_cycle`.
Ogni modifica, compresi i campi data derivati, viene scritta come una sola
copia cifrata prima di aggiornare il form. Update e reload verificano la
copia osservata. L'upsert del ciclo confronta la versione osservata e
ricontrolla le schede collegate nel commit del journal. Crea e seleziona il
primo ciclo atomicamente se l'archivio resta vuoto. Una bozza la cui
origine è cambiata o è stata eliminata resta consultabile per verifica.

**MUST (CRITICAL, recupero check-in/fine allenamento):** le copie sincrone `draft:pre-session:<workoutId>` e `draft:post-session:<workoutId>` devono registrare owner, nome della chiave e revisione del consenso all'interno dello stesso record cifrato dei valori (senza modifiche a IndexedDB o al journal). Il bootstrap dei componenti, ogni edit, il flush di update/reload, l'avvio della sessione, la finalizzazione e il cleanup verificano provenienza e sessione prima di usare o sostituire la copia. Le copie account senza revisione e identificazione owner/chiave non vengono rilette automaticamente, nemmeno nella prima generazione; non sovrascriverle né cancellarle e preservare i byte originali per il backup esplicito. Il guest mantiene il proprio formato corrente. Una mutazione di business già durabile e la successiva pulizia device sono risultati distinti.

**MUST (CRITICAL, bozze datate):** le bozze sincrone di misurazioni, sonno e attività (`draft:<kind>:<date>`) sono dati sanitari locali modificabili, non semplici preferenze. Una bozza autenticata nuova conserva owner e revisione consenso nello stesso record device cifrato dei valori. Una bozza account V2 senza `consentRevision`, anche nella prima generazione e anche se è un tombstone, non prova l'origine e viene rifiutata senza riscrivere o eliminare i byte; la mancanza del marker impedisce inoltre di creare nuove copie o tombstone account. Disaccordi di owner/epoch bloccano rendering, overwrite, pulizia e salvataggi attraverso la barriera `localPersistenceBlocked`, conservando la copia per l'export esplicito. Una nuova bozza valida con revisione corrente continua a funzionare. Le scritture guest e account usano il wrapper device datato V2 con identificatore casuale per ogni revisione; il guest non richiede il marker di consenso account. V1 e copie non avvolte non sono importate nel formato corrente. Nessun reimport automatico di bozze da vecchie generazioni.

## Concorrenza e recupero delle bozze datate

**MUST (CRITICAL, concorrenza bozze datate):** i form di misurazioni, sonno e attività mantengono l'immagine esatta del record device vista all'apertura o restituita dall'ultima propria scrittura riuscita, senza reimpostare la baseline sui rerender. Modifica successiva, preflight prima del commit business, flush di update/reload e pulizia dopo conferma verificano quella stessa immagine; un form obsoleto non può sovrascrivere, pubblicare o eliminare la bozza aggiornata da un'altra scheda. Il conflitto preserva il record corrente, blocca la persistenza e presenta un errore, richiedendo la riapertura per leggere il valore più recente.

Le chiamate di compatibilità prive di baseline non sono prova di concorrenza: i consumer ordinari del form devono trasmettere il valore osservato. Dopo un commit business confermato, la pulizia non rimuove la chiave: conserva un *tombstone* cifrato owner-scoped con `values:null` e nuovo ID di revisione casuale, distinguendo la vecchia assenza dalla nuova assenza (ABA). Le cancellazioni confermate di epoche precedenti sono leggibili come vuote, senza riprodurre dati sanitari revocati; una bozza non vuota di una vecchia epoca rimane quarantinata.

I marker persistono finché non viene eseguita una pulizia sicura dell'owner, partecipano al normale backup di recupero e non costituiscono copie dei valori già confermati. **Limite:** `localStorage` non possiede compare-and-swap atomico; il marker risolve ABA nei percorsi osservabili, ma due scritture davvero simultanee tra realm distinti restano un rischio e richiedono testimoni indipendenti o serializzazione prima di dichiarare garanzia completa. I controlli di owner/consenso e la conservazione dei dati di una generazione precedente restano obbligatori.

**MUST (CRITICAL, lettura testimonianze datate):** la scelta delle copie correnti per una bozza richiede la stabilità dell'intero inventario owner-scoped, non soltanto delle testimonianze del campo selezionato. Dopo aver autenticato ogni testimonianza, verificare nuovamente appartenenza, contenuto di tutte le copie lette e revisione del consenso dell'owner, prima di restituire un candidato. Una modifica osservabile o un cambio di consenso blocca l'autorecovery, senza selezionare un vincitore né eliminare prove. La doppia lettura non offre atomicità tra schede e non dimostra assenza di ABA invisibili.

**MUST (CRITICAL, provenienza testimonianze datate account):** le nuove copie `draft:dated-intent:*` di un account richiedono sempre una revisione di consenso positiva; il writer rifiuta scritture in assenza del marker corrente. Una testimonianza account senza `consentRevision` non viene adottata, aggiornata o cancellata automaticamente, neppure in epoch 1: resta intatta e consultabile solo nell'anteprima esplicita di recupero con provenienza `unknown` e nel backup originale. Per il campo richiesto l'assenza della revisione blocca l'autorecovery; una copia non marcata appartenente a un campo diverso non rende inutilizzabili le testimonianze valide del campo richiesto. Le copie guest continuano a non richiedere il consenso account.

**MUST (CRITICAL, copie indipendenti delle bozze datate):** ogni editor montato di misurazioni, sonno o attività conserva l'ultima bozza completa, con una chiave device distinta `draft:dated-intent:<id-casuale>` associata a owner, `draftName` e revisione di consenso. L'intento va scritto **sincronamente prima** della chiave condivisa, attraverso lo stesso confine device cifrato AEAD owner-scoped, che richiede vault attivo; quota, ciphertext alterato, errore di chiave o revoca non sono assenza dati. Durante edit, salvataggio business, update/reload e cleanup si verifica che non compaiano altre intenzioni di editor non riconosciuti.

La sola copia condivisa non prova di aver preservato tutti i concorrenti: interleaving simultanei possono sovrascriverla, ma i valori dei singoli editor rimangono nelle chiavi indipendenti. All'apertura sono riutilizzabili come provenienza soltanto una copia unica oppure una catena causale lineare integralmente verificata, il cui ultimo valore sia identico alla bozza canonica; non vengono mai promosse autonomamente al business state. Ogni successore conserva in una chiave distinta il riferimento alla revisione esatta dell'antenato.

Radici indipendenti, diramazioni, revisioni modificate e antenati assenti producono un conflitto fail-closed e preservano le copie. Solo un commit business durabile permette di eliminare la copia esatta dell'editor e, dalla più recente all'originaria, le copie esatte della catena di provenienza autenticata; altre copie non si cancellano né si rietichettano.

Se la fonte è stata confermata da un secondo editor ancora mentre l'originale era montato, il suo nuovo edit non può riutilizzare la vecchia chiave ormai consumata: deve acquisire prima una nuova testimonianza con ID casuale, esclusivamente se il precedente slot risulta strettamente assente, senza scambiare modifiche altrui o ciphertext illeggibile per assenza. Il confronto sulla copia canonica rimane obbligatorio e può bloccare il commit obsoleto preservando la nuova testimonianza.

Esame su azione esplicita e export Backup JSON sono letture di recupero, senza risoluzione automatica; l'eventuale import delle copie da Backup è separato, volontario e non equivale a conferma business o aggiornamento del consenso. Il limite di ispezione è 1.024 copie owner-scoped e 64 copie per campo per il preflight; superarlo blocca la promozione e richiede esportazione. Il guest usa lo stesso boundary cifrato con vault attivo; l'assenza del vault blocca le scritture correnti e non abilita fallback plaintext.

La persistenza indipendente protegge contro la perdita di una copia nella race condivisa, ma non determina quale delle due versioni sia corretta e non rende atomiche le write `localStorage`. **MUST:** la sola lettura di una bozza già durevole non la rende dirty; una chiamata di flush senza input umano non deve creare una seconda testimonianza o riscrivere la copia canonica.

Gli editor candidati di passi e cardio Kinde usano lo stesso formato datato V2 e la
stessa catena di testimonianze. La sessione e il consenso verificati nel
realm autorizzano una chiave limitata al lock della bozza e ai record
delle testimonianze datate dell'owner. Il controllo di update e il commit
IndexedDB ricontrollano sia la bozza sia la catena osservata. Un tentativo
di commit marcato nel record cifrato richiede verifica prima di poter
agire di nuovo. Un salvataggio confermato lascia il tombstone datato.
La bozza cardio è recuperabile per giorno e contiene l'identità della
sessione osservata. Il Protocollo 4 mostra la sessione verificata quando
la base della bozza è cambiata. Una sessione eliminata può essere seguita
da una nuova sessione con un nuovo ID e solo dopo un nuovo input. Il
precedente tentativo di modifica resta nel recupero cifrato, anche dopo
un salvataggio confermato. Il commit ricontrolla la sessione e la bozza
osservate. Il percorso Protocollo 3 blocca il commit del record obsoleto.

**MUST (annullamento in UI):** la vista Misurazioni può uscire dalla modifica e navigare allo Storico solo quando `draft.clear()` conferma la pulizia della copia device; un errore o un esito `false` conservano il form e la bozza persistente, senza segnalare falsamente l'annullamento.

### CF-04 — Seduta nel percorso Kinde candidato

`draft:active-workout` conserva la copia device di check-in, seduta,
cronometro di recupero e valutazione finale sotto Web Lock, legata a owner,
vault, consenso e sessione. I comandi del cronometro scrivono nella bozza
della seduta Kinde prima di cambiare lo stato mostrato e usano timestamp
assoluti per la ripresa. Un record candidato precedente senza cronometro
riparte con cronometro fermo. Un valore presente ma invalido blocca la
lettura senza riscrivere la bozza.
Il form rende visibile un input dopo la scrittura cifrata. Il registro
update/reload verifica gli stessi bytes osservati. Le conferme asincrone
rivalidano sessione e identità della seduta, dell'esercizio o della serie.

L'avvio e la sincronizzazione usano il journal dopo un confronto dello
stato condiviso nell'update IndexedDB. Il tentativo marcato si riapre
per nuovi edit soltanto se la copia esatta è presente nell'archivio
verificato. Una ripresa esplicita in Protocollo 4 può aprire la seduta
verificata se la bozza non è stata inviata, conservando il precedente
input nella stessa sostituzione cifrata. Il timer può proseguire soltanto
per la stessa seduta con la stessa ora di avvio. Una seduta chiusa resta
solo come prova di recupero. Una chiusura conserva lo storico o la prova di
eliminazione nel commit locale prima della pulizia della bozza.
Un esito ambiguo preserva la copia e impedisce un secondo invio.
Il backup esplicito include il record grezzo come prova e il restore
generico non lo reinstalla come bozza portabile.

## Editor storico e chiusura del workout

Il candidato Kinde conserva `draft:history-workout` sotto un Web Lock
proprio, separato da `draft:active-workout`. Il commit aggiorna la sola
seduta dello storico se lo snapshot originale coincide ancora nella
transazione. Il Protocollo 4 riapre la seduta verificata dopo una modifica
della base. Il nuovo edit mantiene la bozza precedente come prova cifrata.
Una seduta eliminata non può essere ripubblicata. L’editor può aprire
un’altra seduta esistente, mantenendo la bozza precedente se viene scritta
una nuova modifica. Il Protocollo 3 continua a bloccare il commit obsoleto.
La chiusura o la pulizia della bozza dello storico lascia intatta la
seduta attiva, insieme al suo cronometro.


- L'editor dello storico usa `history-editor-context` owner-scoped per conservare la sessione device-local sospesa: modifica e annullamento dello storico non eliminano `activeWorkout` né resettano il timer attivo. Il contesto è scritto prima di pubblicare l'editor; al termine la sessione sospesa viene ripristinata prima del cleanup della chiave. Le chiavi owner-scoped vengono eliminate dal purge tramite il prefisso completo `logbook:v2:${owner}:`.

- Durante il salvataggio dello storico, l'editor resta operativo fino alla conferma locale; una modifica successiva non deve essere scartata al completamento di una write precedente. Il ripristino della sessione sospesa verifica la chiusura durevole (ledger in IndexedDB) per impedire la riapertura dopo cancellazione/completamento in un'altra scheda.

- L'avvio workout verifica la scrivibilità del timer senza azzerarlo; il reset avviene soltanto dopo verifica dell'avvio durevole in IndexedDB.

- **MUST:** il commit IndexedDB di completamento o cancellazione del workout conserva `lastClosedWorkoutId` nell'envelope locale owner-scoped insieme allo stato business; ogni nuova chiusura incorpora anche il precedente `lastClosedWorkoutId` nel registro additivo `closedWorkoutIds` per preservare la protezione dei vecchi envelope V5; il bootstrap usa queste evidenze, lo storico e il registro per non ripristinare uno snapshot `localStorage` obsoleto (anche quando una tab sospesa riscrive un vecchio workout dopo successive chiusure).

  Un cleanup device-critical fallito non può essere presentato come errore del commit già durevole.

  I commit locali e le Domain Operations rifiutano il ripristino di un'identità già chiusa, anche se una tab sospesa tenta una nuova scrittura; un retry di `workout.complete` già durevole ritenta il delivery del journal senza riscrivere lo storico.

  I metadati opzionali restano device-local e non devono entrare nella replica remota di alcun provider; la loro eventuale presenza nei backup va valutata secondo il contratto di portabilità.

## Background e update

Quando `document.visibilityState === 'hidden'`:

1. viene chiamato `draftRegistry.flushAll()` per salvare tutte le bozze;
2. i dati device-critical vengono scritti sincronicamente come ciphertext nel namespace owner-scoped `protectedDeviceKey('workout')` tramite `deviceStorage.ts`, soltanto con vault attivo;
3. l'operazione è protetta secondo il boundary applicabile.

**MUST (CRITICAL, background e schede concorrenti):** il salvataggio automatico su `visibilitychange === 'hidden'` confronta lo snapshot device corrente con il workout osservato **prima** del flush dei draft. Se lo snapshot coincide già con il workout finale, non effettua una scrittura ridondante; se differisce dalla baseline precedente, rifiuta la sovrascrittura, preserva i dati e blocca la persistenza. Un nuovo workout pubblicato da un flush partendo da una baseline device coerente viene invece salvato sincronicamente. Dati device non leggibili o di una generazione di consenso precedente falliscono chiusi. Questo confronto non è CAS atomico fra schede: protegge soltanto i conflitti osservabili. I normali setter e i percorsi di editor/reload mantengono i contratti specialistici distinti.

**MUST:** il timer legge soltanto lo snapshot corrente `timer` tramite il boundary device cifrato owner-scoped; nessuna chiave timer pre-lancio è un fallback. Timestamp/delta restano la base del tempo trascorso. Le date business locali e gli istanti UTC seguono [Modello dati](data-model-and-zod.md). Per update/reload completo leggere [Storage e sync](storage-and-sync.md); per export/import volontario delle prove leggere [Portabilità](backup-and-portability.md). Le anteprime non autorizzano replay né sbloccano i fence.
