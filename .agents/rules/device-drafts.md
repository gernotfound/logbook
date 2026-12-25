# Bozze, workout e stato device — TheLogBook

**Quando leggere:** workout/timer, editor storico, input bufferizzati, bozze datate, testimoni e background/reload.

**Decisione PO 14/12:** per account, i testimoni di editing comprendono il permesso di connessione/readiness del [contratto storage](storage-and-sync.md#offline-e-riconnessione). Dopo una disconnessione osservata nessun nuovo valore, comando timer, autosave, tombstone di editor o flush business può usare il vecchio permesso. Conservare le bozze già cifrate; il tempo derivato da timestamp può trascorrere senza scrivere. Riapertura solo dopo nuova prova trusted e verifica della copia esatta, mai nuovo avvio o promozione automatica a seduta completata. I readback di recovery e la pulizia esatta conseguente a commit verificato restano distinti da nuovi intenti. Guest offline invariato. **Eccezione (PO 24/12):** la sessione di allenamento dell’account, descritta sotto.
**Non inferire:** una copia condivisa o una doppia lettura non sono CAS atomico cross-tab; conservare le prove indipendenti.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Account pubblici:** seguire [P4](account-online-sync.md): sessione e revisione correnti, bozze cifrate e scarto silenzioso solo dopo conflitto verificato, nessun replay fra sessioni. Conservare prove, timer e guard di pulizia.

## Boundary corrente

I salvataggi passano dal vault [cifrato](secure-storage.md) owner-scoped, anche per il guest, e richiedono il vault attivo: nessun plaintext at-rest. Ci sono due percorsi distinti:

- **Ospite:** store Zustand, `workout`, `timer`, `draft:buffered:*`, `draft:pre-session:*`, `draft:post-session:*`, bozze datate ed editor storico con `history-editor-context`. `storageOwner()` restituisce sempre `guest`; i valori non portano una revisione di consenso account.
- **Account:** ogni editor del realm Kinde apre il proprio record con Web Lock (`src/lib/sync/scopedDeviceRecord.ts`, `scopedDatedDraft.ts` e `src/lib/auth/kindeCandidate*Draft.ts`), legato a owner, chiave, revisione del consenso e tentativo di salvataggio. Non usa le chiavi `workout`, `timer` o `draft:buffered:*`.

Fonti principali: `src/lib/sync/workoutRecoveryDraft.ts`, `bufferedDraftEpoch.ts`, `bufferedDraftWriterIntent.ts`, `datedDraftEpoch.ts`, `datedDraftWriterIntent.ts`; hook, componenti e test chiamanti vanno cercati per ogni intervento.

## Mappa delle copie device e delle relative prove

| Copia | Identità minima | Prova necessaria per uso o cleanup |
|---|---|---|
| `workout` e `timer` dell'ospite | Owner e generazione ospite | Confronto con il workout osservato, storico e registro delle chiusure |
| `draft:active-workout` dell'account | Owner, revisione consenso, ID seduta | Permesso locale, Web Lock e copia osservata; ricevuta o storico con lo stesso ID per liberarla |
| `draft:buffered:*` e testimoni (ospite) | Owner, `workoutId`, `fieldId` e ID business di serie/segmento | Copia osservata, witness, sessione corrente; mai il solo indice DOM |
| Bozze esercizi/routine e check-in | Owner, chiave completa, workout quando previsto, revisione | Origine Auth/consenso coerente fino al commit Domain Operations |
| Bozze datate `draft:<kind>:<date>` | Owner, tipo, data, revisione della copia e, per l'account, del consenso | Immagine osservata e marker fra schede; nessuna adozione di una copia concorrente |
| Editor storico, timer e recovery | Owner, contesto business e copie device pertinenti | Reload barrier, autenticità, confronto prima di sostituzione o rimozione |

**MUST:** questa tabella orienta la ricerca, non sostituisce i guard di seguito. Owner e revisione non identificano da soli il workout; `localStorage` non offre CAS atomico cross-tab. In caso di ambiguità, conservare ciphertext e testimoni e bloccare replay o cleanup.

## Guest→Kinde: copie dispositivo fuori dallo snapshot (candidato CF-03, PR #1667)

La sorgente `UserData` e l'escrow account non includono i byte dei record device-only (`sealed:workout`, `sealed:timer`, `sealed:draft:*`, testimoni workout e recupero editor). `assertNoGuestDeviceRecoveryCopies` ne rifiuta la presenza prima della prenotazione/staging e durante la verifica account del digest guest: non è mai lecito dichiarare una copia nel cloud solo perché l'archivio IndexedDB è coerente. Le copie vengono conservate, non eliminate per sbloccare il gate.

Dal momento in cui esiste una prenotazione Kinde guest, `writeDeviceValue` nega nuove scritture e rimozioni sincrone e ripete il controllo prima/dopo il salvataggio; una prenotazione corrotta non equivale a nessuna prenotazione. Il blocco persiste dopo reload/tra schede **che eseguono il codice aggiornato** e si libera soltanto con annullamento esplicito, dopo avere ritirato prima il marker `guestKindeHandoff` e ogni escrow account. `localStorage` non fornisce CAS tra schede e la barriera non autorizza cleanup, cutover o la riapertura di fitness Production. La schermata di attesa è montata con l'issuer Kinde in modalità fitness; `src/components/UI/AppGuestAccess.tsx` senza `candidateIssuerOrigin` mostra il dialogo di blocco del trasferimento. Il collaudo e le regressioni devono dimostrare la protezione di RAM/UI e schede con versioni miste, senza perdita di dati; la sola presenza del componente e i test sintetici non attestano la protezione del runtime reale.

## Bozze bufferizzate del workout

**MUST (ospite):** gli editor bufferizzati della seduta sono montati soltanto nel percorso ospite e conservano il valore testuale dentro il record device cifrato. Restano obbligatori witness indipendenti, confronto della copia osservata, controllo di sessione ed esportazione esplicita delle prove di recupero.

## Copia device della seduta ospite

**MUST (CRITICAL):** `workout` contiene l'ultima seduta dell'ospite. Non sostituirla se differisce dal workout osservato, né interpretare byte illeggibili come assenza. Il bootstrap la ripristina soltanto se storico, `lastClosedWorkoutId` e `closedWorkoutIds` non provano che la seduta è già chiusa. Una chiave assente non prova l'assenza di dati in IndexedDB. `localStorage` non offre atomicità fra schede.

## Testimoni e concorrenza degli input bufferizzati

**MUST (CRITICAL, testimoni indipendenti delle battute tra schede):** l'aggiornamento sincronico di un input bufferizzato owner-scoped con ID stabile registra **prima** della scrittura condivisa un testimone device-local protetto, con identificatore casuale per editor `draft:buffered-intent:<id>`, contenente owner, chiave canonica con workoutId e *ultimo* valore.

Due editor/tab non usano la stessa chiave testimone anche quando si contendono la medesima chiave canonica; ogni editor aggiorna il proprio testimone solo dopo prova della copia precedente; dopo conferma parent e pulizia canonica riuscite può consumare soltanto la propria testimonianza o l'esatta testimonianza sorgente già verificata e confermata, mai una copia concorrente cambiata. Qualsiasi errore dopo il primo salvataggio indipendente lascia l'originale intatto; la copia canonica non può essere interpretata come unica prova.

Al bootstrap del campo, leggere anche i testimoni nel namespace owner: se più testimonianze non compongono una sola catena causale verificata, oppure l'ultima copia non coincide con la bozza condivisa, **non** scegliere un vincitore arbitrario né ripubblicare dati; preservare tutte le copie e segnalare blocco/recupero esplicito. Una testimonianza unica, o una catena autentica e completa che termina con la copia condivisa, può essere recuperata; la pulizia delle copie esatte avviene solo dopo commit confermato.

Se la copia sorgente viene così consumata mentre l'editor originario è ancora montato, il suo successivo *nuovo* input deve essere registrato prima sotto una nuova chiave casuale; solo il caso di chiave davvero assente autorizza questa rotazione, mai uno slot modificato/corrotto o un errore storage. La barriera sulla bozza canonica resta attiva e può rifiutare la pubblicazione dell'editor obsoleto, conservandone la nuova testimonianza per il recupero.

Nessuna vista mostra o fa scegliere le copie indipendenti (PO 24/12/2026: l’utente non gestisce conflitti né file di recupero). Restano cifrate sul dispositivo e incluse nel Backup JSON; letture corrotte o concorrenti falliscono chiuse, lasciando intatti gli originali.

**MUST:** la lettura dei testimoni e le anteprime esplicite ricontrollano inventario e contenuto delle copie **dopo** l'ultima rilettura autenticata; per le bozze datate account anche la revisione del consenso. Un cambio osservabile blocca il risultato e conserva le copie originali. Non è una transazione cross-tab né protegge contro interleaving invisibili.

Il limite di 64 testimoni riguarda la singola chiave canonica, non l'intero owner. Metadati corrotti e storage illeggibile bloccano la lettura, perché non è dimostrabile che il testimone sia estraneo al campo.

In ambiente senza Web Locks, le chiavi distinte non creano mutual exclusion per la vista canonica né per il commit business concorrente; garantiscono invece che due valori arrivati allo storage possano essere esportati senza affidarsi all'ultimo writer. I testimoni sono dati device-local di recupero, non Domain Operations, non una seconda replica automatica. La loro eliminazione ordinaria non anticipa una conferma effettiva del valore.

**MUST (recovery con successione causale):** quando un nuovo editor recupera una testimonianza coerente e modifica il valore, scrive una chiave indipendente con riferimento alla revisione esatta della precedente; non prende possesso dello slot di un altro editor che potrebbe essere ancora montato. Al mount la sola eccezione alla regola dei più testimoni è una catena lineare integralmente verificata, con tutti i predecessori presenti e immutati e la copia canonica uguale all'ultima testimonianza. Più radici, ramificazioni, revisioni mutate, antenati assenti o copia canonica differente impongono conflitto fail-closed.

Dopo conferma, pulire solo copie esatte appartenenti alla catena.

**MUST (CRITICAL, concorrenza bozze bufferizzate):** ogni editor con identificativo stabile conserva l'immagine *esatta* della copia device letta al proprio mount o restituita dalla sua ultima scrittura riuscita. Le successive write, required-update capture, callback di flush business e cleanup dopo conferma verificano che il record corrente corrisponda a tale immagine: un editor obsoleto non può ricavare una nuova baseline leggendo l'ultima bozza di un'altra scheda e poi sovrascriverla o cancellarla. Il conflitto blocca il commit della bozza e segnala il problema preservando la copia corrente e l'input visibile.

Un edit successivo dello stesso editor aggiorna la baseline solo dopo una write realmente riuscita; i campi non persistibili senza identificativo continuano ad avere il contratto preesistente e la protezione required-update. **Limite reale:** localStorage non espone compare-and-swap transazionale, quindi questa verifica protegge interleaving osservabili e cleanup obsoleti ma non costituisce mutua esclusione di due write simultanee di JavaScript realm diversi; per una garanzia forte di concorrenza cross-tab serve serializzazione/Web Locks o record di intenti indipendenti, con ulteriori verifiche di recovery.

Non dichiarare risolte quelle gare simultanee dalla sola CI.

## Identità di workout, istanze, serie e segmenti

**MUST (CRITICAL, identità delle istanze di esercizio):** due occorrenze dello stesso `exId` sono istanze differenti del workout, identificate da `SessionExercise.id`. Ogni campo con destinazione business per-istanza montato nella scheda (standard tecnico, serie normali, continuazioni, dropset e isometrie) usa una chiave DOM/bozza distinta per istanza; per una serie include anche `SessionExerciseSet.id` e, ove presente, l'ID della continuazione. L'editor delle note di catalogo è l'eccezione intenzionale: solo il suo ID DOM è distinto, perché la chiave business e quella di recupero sono condivise. Lo scope del workout resta obbligatorio. Le note di preparazione continuano a modificare la voce **condivisa** di catalogo tramite `exId`: isolare l'editor e la sua bozza non crea una seconda nota business. Reorder di istanze con ID stabili non può riassociare il draft all'altra istanza. Gli ID derivati da sole posizioni non sono una garanzia per workout malformati privi di identità business e non autorizzano migrazioni di dati pre-lancio.

**MUST (CRITICAL, identità delle continuazioni di serie):** i campi bufferizzati di segmenti avanzati, dropset e isometrie in un workout usano il rispettivo ID persistente del figlio, oltre all'ID della serie e allo scope workout; la posizione nell'array non è identità di recupero. Il callback di update/cleanup è indirizzato allo stesso ID figlio nel mutation boundary e deve essere un no-op se quell'ID è stato rimosso, anche se il suo indice è stato riutilizzato. Ordine, etichette e indici UI possono cambiare senza riassociare la bozza a un altro segmento. Nessun recupero automatico di chiavi basate sui vecchi indici: il perimetro fresh-start non le supporta.

**MUST (CRITICAL, identità workout per input bufferizzati):** l'owner non basta a distinguere due sessioni. Nell'editor di un workout attivo, storico o nella valutazione finale, l'ID immutabile del workout deve appartenere anche alla chiave sincrona `draft:buffered:<kind>:<workoutId>:<fieldId>`. Il contesto proviene esplicitamente dal workout mostrato, non da un nome DOM riciclabile o da una deduzione globale; al cambio workout i campi sono rimontati e il cleanup della vecchia vista NON inoltra input sporchi al nuovo workout.

Valori nello stesso scope tornano recuperabili dopo il riavvio; ogni cleanup cancella soltanto la chiave del workout originario. Le precedenti chiavi non qualificate `draft:buffered:<kind>:<fieldId>` non sono prova di appartenenza al workout corrente: conservarne i bytes originali per recupero esplicito e NON migrarle automaticamente, sovrascriverle o trasformarle in una nuova bozza della sessione. Nessun cambio dei normali `id` HTML né obbligo per altri form non-workout di assumere un'identità sessione inesistente.

Nei backup il segmento workoutId fa parte della chiave di recupero, che resta soggetta a limiti di capienza/nome, senza replay cross-workout.

**MUST (CRITICAL, input bufferizzati workout):** le chiavi sincrone `draft:buffered:input:<workoutId>:<fieldId>` e `draft:buffered:textarea:<workoutId>:<fieldId>` possono contenere serie, note o altre informazioni sanitarie ancora non confermate dal commit business.

La lettura al mount, la scrittura di ogni keystroke, il flush verso i callback di business, il tentativo di flush pre-reload e il cleanup dopo conferma devono verificare la sessione ospite catturata. Un errore di storage deve preservare i bytes e bloccare il flush, non essere trattato come normale assenza di bozza.

Una copia contenuta in un backup non può essere ricaricata.

## Bozze catalogo e check-in

**MUST (CRITICAL, bozze catalogo allenamento):** le bozze `draft_exercise` e `draft_routine` sono recupero device-local di dati destinati a Domain Operations e non possono essere considerate correnti sulla sola base dell'owner o della cifratura. Per owner autenticati ogni copia nuova deve conservare la revisione di consenso di origine nel medesimo record cifrato (con nome della chiave e owner); prima di hydration UI, edit/cleanup e commit business verificare il legame con il consenso e la sessione originali. Un form rimasto montato non può rietichettare i propri valori con un'epoch più recente. Le copie account prive di prova di owner/nome/revisione sono incompatibili anche nell'epoch iniziale: non adottarle, cancellarle né sovrascriverle automaticamente; il formato guest attuale resta supportato. Errori di persistenza dei draft devono essere visibili e bloccare i percorsi di salvataggio dipendenti, non trasformati in avvisi silenziosi. Guest invariato. Restore device-draft da backup esplicito non prova una nuova epoca né autorizza reimport automatico.

L'editor schede Kinde candidato apre `draft_routine` con un Web Lock
esclusivo per owner e record. Il vault attivo, la sessione Kinde e il
consenso verificati autorizzano una copia della DEK limitata alla vita di
quell'editor e alla sola chiave device. La prova del ciphertext osservato
si controlla a ogni edit, rimozione e dentro la transazione dell'intento.
L'editor mostra soltanto modifiche già scritte in forma cifrata. Dopo un
reload serve riaprire il realm verificato prima di recuperare la bozza.
La transazione ricontrolla anche i valori di partenza della scheda e gli
esercizi nuovi. Prima del commit marca la copia esatta come tentata. Se
il browser si interrompe o la rimozione non è confermabile, la copia
rimane ispezionabile senza ripetere l'intento. Si rimuove soltanto
la copia di quel tentativo, dopo la ricevuta online o un no-op verificato; con
esito in attesa la copia resta. Il Web Lock serializza gli editor che lo rispettano.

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
ricontrolla le schede collegate nel commit dell'intento. Crea e seleziona il
primo ciclo atomicamente se l'archivio resta vuoto. Una bozza la cui
origine è cambiata o è stata eliminata resta consultabile per verifica.

**MUST (CRITICAL, recupero check-in/fine allenamento, ospite):** le copie sincrone `draft:pre-session:<workoutId>` e `draft:post-session:<workoutId>` si usano soltanto per il workout del loro nome. Bootstrap dei componenti, edit, flush di update/reload, avvio, finalizzazione e cleanup verificano la sessione e la copia osservata prima di usarla o sostituirla; una copia illeggibile resta intatta. Nell'account le stesse fasi stanno in `draft:active-workout`. Una mutazione di business già durabile e la successiva pulizia device sono risultati distinti.

**MUST (CRITICAL, bozze datate):** le bozze sincrone di misurazioni, sonno e attività (`draft:<kind>:<date>`) sono dati sanitari locali modificabili, non semplici preferenze. Una bozza autenticata nuova conserva owner e revisione consenso nello stesso record device cifrato dei valori. Una bozza account V2 senza `consentRevision`, anche nella prima generazione e anche se è un tombstone, non prova l'origine e viene rifiutata senza riscrivere o eliminare i byte; la mancanza del marker impedisce inoltre di creare nuove copie o tombstone account. Disaccordi di owner/epoch bloccano rendering, overwrite, pulizia e salvataggi attraverso la barriera `localPersistenceBlocked`, conservando la copia per l'export esplicito. Una nuova bozza valida con revisione corrente continua a funzionare. Le scritture guest e account usano il wrapper device datato V2 con identificatore casuale per ogni revisione; il guest non richiede il marker di consenso account. V1 e copie non avvolte non sono importate nel formato corrente. Nessun reimport automatico di bozze da vecchie generazioni.

## Concorrenza e recupero delle bozze datate

**MUST (CRITICAL, concorrenza bozze datate):** i form di misurazioni, sonno e attività mantengono l'immagine esatta del record device vista all'apertura o restituita dall'ultima propria scrittura riuscita, senza reimpostare la baseline sui rerender. Modifica successiva, preflight prima del commit business, flush di update/reload e pulizia dopo conferma verificano quella stessa immagine; un form obsoleto non può sovrascrivere, pubblicare o eliminare la bozza aggiornata da un'altra scheda. Il conflitto preserva il record corrente, blocca la persistenza e presenta un errore, richiedendo la riapertura per leggere il valore più recente.

Le chiamate di compatibilità prive di baseline non sono prova di concorrenza: i consumer ordinari del form devono trasmettere il valore osservato. Dopo un commit business confermato, la pulizia non rimuove la chiave: conserva un *tombstone* cifrato owner-scoped con `values:null` e nuovo ID di revisione casuale, distinguendo la vecchia assenza dalla nuova assenza (ABA). Le cancellazioni confermate di epoche precedenti sono leggibili come vuote, senza riprodurre dati sanitari revocati; una bozza non vuota di una vecchia epoca rimane quarantinata.

I marker persistono finché non viene eseguita una pulizia sicura dell'owner, partecipano al normale backup di recupero e non costituiscono copie dei valori già confermati. **Limite:** `localStorage` non possiede compare-and-swap atomico; il marker risolve ABA nei percorsi osservabili, ma due scritture davvero simultanee tra realm distinti restano un rischio e richiedono testimoni indipendenti o serializzazione prima di dichiarare garanzia completa. I controlli di owner/consenso e la conservazione dei dati di una generazione precedente restano obbligatori.

**MUST (CRITICAL, lettura testimonianze datate):** la scelta delle copie correnti per una bozza richiede la stabilità dell'intero inventario owner-scoped, non soltanto delle testimonianze del campo selezionato. Dopo aver autenticato ogni testimonianza, verificare nuovamente appartenenza, contenuto di tutte le copie lette e revisione del consenso dell'owner, prima di restituire un candidato. Una modifica osservabile o un cambio di consenso blocca l'autorecovery, senza selezionare un vincitore né eliminare prove. La doppia lettura non offre atomicità tra schede e non dimostra assenza di ABA invisibili.

**MUST (CRITICAL, provenienza testimonianze datate account):** le nuove copie `draft:dated-intent:*` di un account richiedono sempre una revisione di consenso positiva; il writer rifiuta scritture in assenza del marker corrente. Una testimonianza account senza `consentRevision` non viene adottata, aggiornata o cancellata automaticamente, neppure in epoch 1: resta intatta e inclusa solo nel backup originale. Per il campo richiesto l'assenza della revisione blocca l'autorecovery; una copia non marcata appartenente a un campo diverso non rende inutilizzabili le testimonianze valide del campo richiesto. Le copie guest continuano a non richiedere il consenso account.

**MUST (CRITICAL, copie indipendenti delle bozze datate):** ogni editor montato di misurazioni, sonno o attività conserva l'ultima bozza completa, con una chiave device distinta `draft:dated-intent:<id-casuale>` associata a owner, `draftName` e revisione di consenso. L'intento va scritto **sincronamente prima** della chiave condivisa, attraverso lo stesso confine device cifrato AEAD owner-scoped, che richiede vault attivo; quota, ciphertext alterato, errore di chiave o revoca non sono assenza dati. Durante edit, salvataggio business, update/reload e cleanup si verifica che non compaiano altre intenzioni di editor non riconosciuti.

La sola copia condivisa non prova di aver preservato tutti i concorrenti: interleaving simultanei possono sovrascriverla, ma i valori dei singoli editor rimangono nelle chiavi indipendenti. All'apertura sono riutilizzabili come provenienza soltanto una copia unica oppure una catena causale lineare integralmente verificata, il cui ultimo valore sia identico alla bozza canonica; non vengono mai promosse autonomamente al business state. Ogni successore conserva in una chiave distinta il riferimento alla revisione esatta dell'antenato.

Radici indipendenti, diramazioni, revisioni modificate e antenati assenti producono un conflitto fail-closed e preservano le copie. Solo un commit business durabile permette di eliminare la copia esatta dell'editor e, dalla più recente all'originaria, le copie esatte della catena di provenienza autenticata; altre copie non si cancellano né si rietichettano.

Se la fonte è stata confermata da un secondo editor ancora mentre l'originale era montato, il suo nuovo edit non può riutilizzare la vecchia chiave ormai consumata: deve acquisire prima una nuova testimonianza con ID casuale, esclusivamente se il precedente slot risulta strettamente assente, senza scambiare modifiche altrui o ciphertext illeggibile per assenza. Il confronto sulla copia canonica rimane obbligatorio e può bloccare il commit obsoleto preservando la nuova testimonianza.

Il Backup JSON legge le copie senza risolverle; quelle contenute in un Backup non sono importabili. Il limite è 64 copie per campo per il preflight; superarlo blocca la promozione. Il guest usa lo stesso boundary cifrato con vault attivo; l'assenza del vault blocca le scritture correnti e non abilita fallback plaintext.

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
osservate.

**MUST (annullamento in UI):** la vista Misurazioni può uscire dalla modifica e navigare allo Storico solo quando `draft.clear()` conferma la pulizia della copia device; un errore o un esito `false` conservano il form e la bozza persistente, senza segnalare falsamente l'annullamento.

### Sessione di allenamento dell’account, anche senza rete

**MUST (PO 24/12/2026):** con l’account la sessione di allenamento inizia, continua, si riapre dopo un riavvio e termina senza rete. Resta sul dispositivo per tutta la durata e raggiunge il server **una volta sola**, alla fine. È l’unica parte del diario account che accetta input senza readiness; sostituisce le decisioni del 14/12 e del 19/12 per la sola sessione.

- **Copia:** `draft:active-workout` (`kindeCandidateWorkoutDraft.ts`, versione 2) contiene seduta, check-in, cronometro, valutazione finale, note sull’attrezzo scritte durante la seduta e chiusura. È cifrata, sotto Web Lock e legata a owner e consenso. Ogni input si scrive prima di mostrarlo; se la scrittura fallisce, la fine è bloccata. Il cronometro usa istanti assoluti. Le conferme asincrone ricontrollano permesso e identità di seduta, esercizio e serie.
- **Permesso locale:** `workout-offline-grant` (`kindeWorkoutGrant.ts`) si scrive soltanto dopo una readiness riuscita e non contiene dati del diario né credenziali. Vale finché coincidono testimone del cookie di sessione, epoch, consenso, generazione Recovery e versioni legali correnti, il vault è attivo, non ci sono purge o revoche locali e la scadenza della sessione non è passata. Si ricontrolla a ogni lettura e scrittura. Se finisce a seduta aperta, l’editor si chiude, la copia resta sul dispositivo e la schermata invita ad accedere. Una risposta del server che nega l’accesso lo cancella. Lo cancella anche la richiesta di uscita dall’account, prima dell’invio: vale pure se la risposta si perde. Autorizza solo la sessione e la lettura di schede, esercizi e storico dall’archivio cifrato: nessun commit, nessun altro editor, nessuna ricevuta.
- **Fine:** la seduta conclusa si calcola e si congela subito, con l’istante di scrittura sull’ora del server; la consegna può avvenire molto dopo e non la rimisura. Consegna solo il realm P4 dopo nuova readiness, con il normale intento durevole, il marker di tentativo e la ricevuta. Nessuna consegna di una seduta in corso.
- **Una sola registrazione:** se lo storico contiene già l’ID, la copia si libera senza inviare. Un’altra seduta attiva nell’account resta attiva e quella conclusa va nello storico. Le note seguono l’ultima modifica scritta rispetto al valore che sostituivano; un esercizio eliminato altrove porta via la sua nota, non la seduta.
- **Nuovo accesso:** `replacedSessionDrafts.ts` non scarta questa copia. Il dispositivo la mostra dopo il nuovo accesso dello stesso owner; altri account non la leggono.
- **Esito visibile:** «non ancora salvato online», «Salvataggio dell’allenamento in corso…», «l’invio non è riuscito» con «Riprova» ed «Elimina» su conferma. Mai «salvato» prima della conferma. Una copia illeggibile non è una copia assente: si elimina soltanto su richiesta.
- **Limiti:** una sola seduta alla volta, anche conclusa e in attesa di consegna. Cancellare i dati del browser la elimina. Una revoca o un’uscita da un altro dispositivo si applica al ritorno della rete.

Il backup esplicito include il record grezzo come prova e nessun percorso lo reinstalla come bozza.

## Editor storico e chiusura del workout

Il candidato Kinde conserva `draft:history-workout` sotto un Web Lock
proprio, separato da `draft:active-workout`. Il commit aggiorna la sola
seduta dello storico se lo snapshot originale coincide ancora nella
transazione. Il Protocollo 4 riapre la seduta verificata dopo una modifica
della base. Il nuovo edit mantiene la bozza precedente come prova cifrata.
Una seduta eliminata non può essere ripubblicata. L’editor può aprire
un’altra seduta esistente, mantenendo la bozza precedente se viene scritta
una nuova modifica.
La chiusura o la pulizia della bozza dello storico lascia intatta la
seduta attiva, insieme al suo cronometro.


- L'editor dello storico usa `history-editor-context` owner-scoped per conservare la sessione device-local sospesa: modifica e annullamento dello storico non eliminano `activeWorkout` né resettano il timer attivo. Il contesto è scritto prima di pubblicare l'editor; al termine la sessione sospesa viene ripristinata prima del cleanup della chiave. Le chiavi owner-scoped vengono eliminate dal purge tramite il prefisso completo `logbook:v2:${owner}:`.

- Durante il salvataggio dello storico, l'editor resta operativo fino alla conferma locale; una modifica successiva non deve essere scartata al completamento di una write precedente. Il ripristino della sessione sospesa verifica la chiusura durevole (ledger in IndexedDB) per impedire la riapertura dopo cancellazione/completamento in un'altra scheda.

- L'avvio workout verifica la scrivibilità del timer senza azzerarlo; il reset avviene soltanto dopo verifica dell'avvio durevole in IndexedDB.

- **MUST:** il commit IndexedDB di completamento o cancellazione del workout conserva `lastClosedWorkoutId` nell'envelope locale owner-scoped insieme allo stato business; ogni nuova chiusura incorpora anche il precedente `lastClosedWorkoutId` nel registro additivo `closedWorkoutIds` per preservare la protezione dei vecchi envelope V5; il bootstrap usa queste evidenze, lo storico e il registro per non ripristinare uno snapshot `localStorage` obsoleto (anche quando una tab sospesa riscrive un vecchio workout dopo successive chiusure).

  Un cleanup device-critical fallito non può essere presentato come errore del commit già durevole.

  I commit locali e le Domain Operations rifiutano il ripristino di un'identità già chiusa, anche se una tab sospesa tenta una nuova scrittura; un retry di `workout.complete` già durevole non riscrive lo storico.

  I metadati opzionali restano device-local e non devono entrare nei documenti cloud; la loro eventuale presenza nei backup va valutata secondo il contratto di portabilità.

## Background e update

Quando `document.visibilityState === 'hidden'`:

1. viene chiamato `draftRegistry.flushAll()` per salvare tutte le bozze;
2. i dati device-critical vengono scritti sincronicamente come ciphertext nel namespace owner-scoped `protectedDeviceKey('workout')` tramite `deviceStorage.ts`, soltanto con vault attivo;
3. l'operazione è protetta secondo il boundary applicabile.

**MUST (CRITICAL, background e schede concorrenti):** il salvataggio automatico su `visibilitychange === 'hidden'` confronta lo snapshot device corrente con il workout osservato **prima** del flush dei draft. Se lo snapshot coincide già con il workout finale, non effettua una scrittura ridondante; se differisce dalla baseline precedente, rifiuta la sovrascrittura, preserva i dati e blocca la persistenza. Un nuovo workout pubblicato da un flush partendo da una baseline device coerente viene invece salvato sincronicamente. Dati device non leggibili o di una generazione di consenso precedente falliscono chiusi. Questo confronto non è CAS atomico fra schede: protegge soltanto i conflitti osservabili. I normali setter e i percorsi di editor/reload mantengono i contratti specialistici distinti.

**MUST:** il timer legge soltanto lo snapshot corrente `timer` tramite il boundary device cifrato owner-scoped; nessuna chiave timer pre-lancio è un fallback. Timestamp/delta restano la base del tempo trascorso. Le date business locali e gli istanti UTC seguono [Modello dati](data-model-and-zod.md). Per update/reload completo leggere [Storage e sync](storage-and-sync.md); per export/import volontario delle prove leggere [Portabilità](backup-and-portability.md). Le anteprime non autorizzano replay né sbloccano i fence.
