# Bozze, workout e stato device — TheLogBook

**Quando leggere:** workout/timer, editor storico, input bufferizzati, bozze datate e background/reload.

**Decisione PO 14/12:** per account, il permesso di editing comprende il permesso di connessione/readiness del [contratto storage](storage-and-sync.md#offline-e-riconnessione). Dopo una disconnessione osservata nessun nuovo valore, comando timer, autosave, pulizia di editor o flush business può usare il vecchio permesso. Conservare le bozze già cifrate; il tempo derivato da timestamp può trascorrere senza scrivere. Riapertura solo dopo nuova prova trusted e verifica della copia esatta, mai nuovo avvio o promozione automatica a seduta completata. I readback di recovery e la pulizia esatta conseguente a commit verificato restano distinti da nuovi intenti. Guest offline invariato. **Eccezione (PO 24/12):** la sessione di allenamento dell’account, descritta sotto.
**Non inferire:** una doppia lettura non è un CAS atomico cross-tab; una copia illeggibile non è una bozza assente.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Account pubblici:** seguire [P4](account-online-sync.md): sessione e revisione correnti, bozze cifrate e scarto silenzioso solo dopo conflitto verificato, nessun replay fra sessioni. Conservare prove, timer e guard di pulizia.

## Boundary corrente

I salvataggi passano dal vault [cifrato](secure-storage.md) owner-scoped, anche per il guest, e richiedono il vault attivo: nessun plaintext at-rest. Ci sono due percorsi distinti:

- **Ospite:** store Zustand, `workout`, `timer`, `draft:buffered:*`, `draft:pre-session:*`, `draft:post-session:*`, bozze datate ed editor storico con `history-editor-context`. `storageOwner()` restituisce sempre `guest`; i valori non portano una revisione di consenso account.
- **Account:** ogni editor del realm Kinde apre il proprio record con Web Lock (`src/lib/sync/scopedDeviceRecord.ts`, `scopedDatedDraft.ts` e `src/lib/auth/kindeCandidate*Draft.ts`), legato a owner, chiave, revisione del consenso e tentativo di salvataggio. Non usa le chiavi `workout`, `timer` o `draft:buffered:*`.

Fonti principali: `src/lib/sync/workoutRecoveryDraft.ts`, `datedDraftRecord.ts`, `datedDraftStorage.ts`, `scopedDatedDraft.ts`, `src/hooks/useDatedDraft.ts`, `src/components/UI/BufferedInput.tsx`; hook, componenti e test chiamanti vanno cercati per ogni intervento.

## Mappa delle copie device e delle relative prove

| Copia | Identità minima | Prova necessaria per uso o cleanup |
|---|---|---|
| `workout` e `timer` dell'ospite | Owner e generazione ospite | Confronto con il workout osservato, storico e registro delle chiusure |
| `draft:active-workout` dell'account | Owner, revisione consenso, ID seduta | Permesso locale, Web Lock e copia osservata; ricevuta esatta o equivalenza di seduta e note remote per liberarla |
| `draft:buffered:*` (ospite) | Owner, `workoutId`, `fieldId` e ID business di serie/segmento | Sessione corrente e copia leggibile; per il cleanup, copia ancora uguale alla propria; mai il solo indice DOM |
| Bozze esercizi/routine e check-in | Owner, chiave completa, workout quando previsto, revisione | Origine Auth/consenso coerente fino al commit Domain Operations |
| Bozze datate `draft:<kind>:<date>` | Owner, tipo, data, revisione della copia e, per l'account, del consenso | Copia leggibile; per il cleanup, copia ancora uguale alla propria; account anche Web Lock e copia osservata a ogni passo |
| Editor storico, timer e recovery | Owner, contesto business e copie device pertinenti | Reload barrier, autenticità, confronto prima di sostituzione o rimozione |

**MUST:** questa tabella orienta la ricerca, non sostituisce i guard di seguito. Owner e revisione non identificano da soli il workout; `localStorage` non offre CAS atomico cross-tab. Una copia illeggibile si conserva e blocca replay e cleanup.

## Guest→Kinde: copie dispositivo fuori dallo snapshot (candidato CF-03, PR #1667)

La sorgente `UserData` e l'escrow account non includono i byte dei record device-only (`sealed:workout`, `sealed:timer`, `sealed:draft:*`, testimoni workout e recupero editor). `assertNoGuestDeviceRecoveryCopies` ne rifiuta la presenza prima della prenotazione/staging e durante la verifica account del digest guest: non è mai lecito dichiarare una copia nel cloud solo perché l'archivio IndexedDB è coerente. Le copie vengono conservate, non eliminate per sbloccare il gate. Una seduta terminata o eliminata non deve lasciarne: il reset del timer rimuove il record (assente equivale a fermo, byte illeggibili restano e il reset fallisce). `lastClosedWorkoutId` e `closedWorkoutIds` non sono recuperi in sospeso: non bloccano il trasferimento, restano nell'archivio ospite e nel suo digest e non passano all'account.

Dal momento in cui esiste una prenotazione Kinde guest, `writeDeviceValue` nega nuove scritture e rimozioni sincrone e ripete il controllo prima/dopo il salvataggio; una prenotazione corrotta non equivale a nessuna prenotazione. Il blocco persiste dopo reload/tra schede **che eseguono il codice aggiornato** e si libera soltanto con annullamento esplicito, dopo avere ritirato prima il marker `guestKindeHandoff` e ogni escrow account. `localStorage` non fornisce CAS tra schede e la barriera non autorizza cleanup, cutover o la riapertura di fitness Production. La schermata di attesa è montata con l'issuer Kinde in modalità fitness; `src/components/UI/AppGuestAccess.tsx` senza `candidateIssuerOrigin` mostra il dialogo di blocco del trasferimento. Il collaudo e le regressioni devono dimostrare la protezione di RAM/UI e schede con versioni miste, senza perdita di dati; la sola presenza del componente e i test sintetici non attestano la protezione del runtime reale.

## Bozze bufferizzate del workout

**MUST (ospite):** gli editor bufferizzati della seduta sono montati soltanto nel percorso ospite e conservano il valore testuale dentro il record device cifrato. Restano obbligatori il controllo di sessione e di workout, la lettura fail-closed e l'esportazione nel Backup JSON.

## Copia device della seduta ospite

**MUST (CRITICAL):** `workout` contiene l'ultima seduta dell'ospite. Non sostituirla se differisce dal workout osservato, né interpretare byte illeggibili come assenza. Il bootstrap la ripristina soltanto se storico, `lastClosedWorkoutId` e `closedWorkoutIds` non provano che la seduta è già chiusa. Una chiave assente non prova l'assenza di dati in IndexedDB. `localStorage` non offre atomicità fra schede. Con due schede aperte vale la [sezione successiva](#due-schede-aperte-ospite).

## Due schede aperte (ospite)

**MUST (27/12/2026):** ogni campo bufferizzato, ogni form datato, i moduli esercizio e scheda, il check-in e la valutazione finale dell'ospite hanno **una sola** bozza per chiave. Con due schede aperte vince l'ultima modifica: nessuna delle due si blocca, e riaprire l'app mostra l'ultimo testo scritto. Non reintrodurre copie per editor, catene di revisioni o conflitti da risolvere: bloccavano il modulo, o l'intera seduta, anche dopo la riapertura. L'utente non gestisce conflitti né file di recupero (PO 24/12/2026).

- **Scrittura:** ogni battuta si scrive cifrata e in modo sincrono prima del commit business. Un errore di storage lascia il testo a schermo con un avviso, blocca salvataggio e reload e non tocca la copia precedente.
- **Commit:** ogni scheda salva ciò che mostra. Un campo bufferizzato che ha soltanto caricato una bozza la consegna solo se è ancora uguale: se l'altra scheda l'ha cambiata, confermata o tolta, torna al valore salvato.
- **Seduta in corso:** ogni modifica riscrive l'intera seduta, quindi una scheda non deve mai modificarne una versione vecchia: cancellerebbe le serie scritte nell'altra. Quando l'altra scheda la salva, la chiude o apre lo storico (evento `storage`), quando la scheda torna visibile e prima del salvataggio alla sospensione, la copia del dispositivo sostituisce quella in memoria (`adoptDeviceWorkout`). Ogni modifica locale è già sul dispositivo prima di essere in memoria, perciò una copia diversa viene solo dall'altra scheda. La lettura non riscrive la copia: le schede si notificherebbero a vicenda senza fine. Una seduta già nello storico mostrato ma con la copia ancora presente è in chiusura: la ripresa non la tocca, altrimenti mettere l'app in secondo piano durante il salvataggio interromperebbe la chiusura.
- **Pulizia:** dopo il commit si rimuove la bozza solo se è ancora quella caricata o scritta dalla propria scheda; una bozza scritta dopo nell'altra resta. Se il commit è asincrono (nota di setup dell'esercizio), la bozza si toglie solo a salvataggio confermato, anche se il campo è già chiuso: lo schermo mostra il valore prima che sia sul dispositivo.
- **Nessuna riscrittura a vuoto:** rileggere, riaprire o chiamare il flush senza nuovo input non modifica la copia.
- **Copia illeggibile:** ciphertext alterato, owner o versione sconosciuti bloccano il modulo e restano intatti; non sono mai una bozza vuota.
- **Limite reale:** `localStorage` non ha un compare-and-swap: fra due scritture simultanee resta una sola delle due. È l'esito previsto.
- Le vecchie chiavi `draft:buffered-intent:*` e `draft:dated-intent:*` non si leggono più. Restano cifrate, entrano nel Backup JSON e si eliminano con l'owner.

## Identità di workout, istanze, serie e segmenti

**MUST (CRITICAL, identità delle istanze di esercizio):** due occorrenze dello stesso `exId` sono istanze differenti del workout, identificate da `SessionExercise.id`. Ogni campo con destinazione business per-istanza montato nella scheda (serie normali, continuazioni, dropset e isometrie) usa una chiave DOM/bozza distinta per istanza; per una serie include anche `SessionExerciseSet.id` e, ove presente, l'ID della continuazione. L'editor delle note di catalogo è l'eccezione intenzionale: solo il suo ID DOM è distinto, perché la chiave business e quella di recupero sono condivise. Lo scope del workout resta obbligatorio. Le note di preparazione continuano a modificare la voce **condivisa** di catalogo tramite `exId`: isolare l'editor e la sua bozza non crea una seconda nota business. Reorder di istanze con ID stabili non può riassociare il draft all'altra istanza. Gli ID derivati da sole posizioni non sono una garanzia per workout malformati privi di identità business e non autorizzano migrazioni di dati pre-lancio.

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
verificati quando la base è cambiata. L'input in conflitto confermato si
scarta in silenzio secondo il [contratto P4](account-online-sync.md); restano
gli input compatibili e i tentativi senza esito.
Dopo una cancellazione solo un nuovo input può creare un elemento con un nuovo ID.

Il candidato Kinde conserva l'editor dei cicli in `draft_training_cycle`.
Ogni modifica, compresi i campi data derivati, viene scritta come una sola
copia cifrata prima di aggiornare il form. Update e reload verificano la
copia osservata. L'upsert del ciclo confronta la versione osservata e
ricontrolla le schede collegate nel commit dell'intento. Crea e seleziona il
primo ciclo atomicamente se l'archivio resta vuoto.

**MUST (CRITICAL, recupero check-in/fine allenamento, ospite):** le copie sincrone `draft:pre-session:<workoutId>` e `draft:post-session:<workoutId>` si usano soltanto per il workout del loro nome. Bootstrap dei componenti, edit, flush di update/reload, avvio, finalizzazione e cleanup verificano la sessione e che la copia sia leggibile; una copia illeggibile resta intatta e blocca. Fra due schede vale [l'ultima modifica](#due-schede-aperte-ospite). Nell'account le stesse fasi stanno in `draft:active-workout`. Una mutazione di business già durabile e la successiva pulizia device sono risultati distinti.

**MUST (CRITICAL, bozze datate):** le bozze sincrone di misurazioni, sonno e attività (`draft:<kind>:<date>`) sono dati sanitari locali modificabili, non semplici preferenze. Una bozza autenticata nuova conserva owner e revisione consenso nello stesso record device cifrato dei valori. Una bozza account V2 senza `consentRevision`, anche nella prima generazione e anche se è un marker di cancellazione, non prova l'origine e viene rifiutata senza riscrivere o eliminare i byte; la mancanza del marker impedisce inoltre di creare nuove copie account. Disaccordi di owner/epoch bloccano rendering, overwrite, pulizia e salvataggi attraverso la barriera `localPersistenceBlocked`, conservando la copia per l'export esplicito. Una nuova bozza valida con revisione corrente continua a funzionare. Le scritture guest e account usano il wrapper device datato V2 con identificatore casuale per ogni revisione; il guest non richiede il marker di consenso account. V1 e copie non avvolte non sono importate nel formato corrente. Nessun reimport automatico di bozze da vecchie generazioni.

## Bozze datate: consenso, pulizia e account

**MUST:** dopo un commit business confermato la bozza datata si rimuove. Un marker di cancellazione con `values:null`, scritto da versioni precedenti, si legge come nessuna bozza, anche se è di un'altra revisione di consenso; una bozza non vuota di una vecchia revisione account resta intatta e bloccata. Il Backup JSON legge le copie senza risolverle; quelle contenute in un Backup non sono importabili. Il vault attivo è richiesto anche per il guest, senza fallback plaintext.

Gli editor di passi e cardio Kinde usano lo stesso formato datato V2, con la
revisione di consenso. Un Web Lock esclusivo ammette un solo editor per bozza; la
sessione e il consenso verificati nel realm autorizzano una chiave limitata a
quel record. Lettura, scrittura, pulizia, controllo di update e commit IndexedDB
verificano che il ciphertext sia l'ultimo osservato dall'editor. Un tentativo
di commit marcato nel record cifrato richiede verifica prima di poter
agire di nuovo. Un salvataggio confermato rimuove la bozza.
La bozza cardio è recuperabile per giorno e contiene l'identità della
sessione osservata. Il Protocollo 4 mostra la sessione verificata quando
la base della bozza è cambiata. Una sessione eliminata può essere seguita
da una nuova sessione con un nuovo ID e solo dopo un nuovo input.
Il commit ricontrolla la sessione e la bozza osservate.

**MUST (PO 28/12/2026, moduli dell’account):** Dati, Nutrizione e Allenamento non parlano di «bozze». Ogni modulo ha un solo «Annulla» che elimina la copia del dispositivo e chiude; la X fa lo stesso, come per l’ospite. In tutti i moduli, anche per l’ospite, «Annulla», «Chiudi» e la X chiedono prima «Vuoi uscire senza salvare?», solo se il modulo differisce da ciò che è salvato ([conferma delle eliminazioni](design-system.md#conferma-delle-eliminazioni)). Lo storico allenamenti chiede conferma, come per l’ospite. Biometria e pianificazione nutrizionale, sempre aperte, ripristinano i dati salvati.
- **Protezione silenziosa:** la copia cifrata resta contro chiusura dell’app, aggiornamento e rete assente. Se ne trova una, la pagina dice che l’inserimento è rimasto a metà e offre «Riprendi» (`UnfinishedInput.tsx`; misurazioni e sonno nella scheda del giorno). Passi, cardio, integratori, biometria e pianificazione nutrizionale la mostrano aprendo la pagina o il modulo.
- **Scrittura rifiutata:** «Chiudi» conserva la copia precedente, perché ciò che si vede non è tutto salvato. Vale anche dopo un salvataggio fallito nei moduli che restano aperti con l’avviso.
- **Eliminazione fallita o sessione cambiata:** il modulo si chiude, la copia resta e, se serve, un avviso lo dice (`leaveAccountEditor.ts`). Nei moduli di `useKindeOnlineEditor.ts` i valori scritti restano visibili con lo stesso avviso.
- **Copia illeggibile (PO 28/12/2026):** cifrato alterato, formato inutilizzabile o consenso precedente danno `UnreadableDeviceRecordError`; lock occupato, vault bloccato, rete e rifiuto di lettura no. La pagina lo dice e propone di eliminare quella copia; il realm la toglie solo dopo un sì, sotto lock e se i byte sono gli stessi. Vale per ogni modulo, anche datato. Finché resta, non impedisce di aprire il diario.
- **Copia già salvata che il dispositivo non toglie:** il realm ne ricorda i byte (`settledCopies` nello snapshot) e la pagina non propone di riprenderla; ogni caricamento ritenta la pulizia. Una copia diversa è un inserimento nuovo.
- **Escluso:** la seduta in corso segue la sezione successiva.

**MUST (annullamento in UI):** la vista Misurazioni dell'ospite può uscire dalla modifica e navigare allo Storico solo quando `draft.clear()` conferma la pulizia della copia device; un errore o un esito `false` conservano il form e la bozza persistente, senza segnalare falsamente l'annullamento.

### Sessione di allenamento dell’account, anche senza rete

**MUST (PO 24/12/2026):** con l’account la sessione di allenamento inizia, continua, si riapre dopo un riavvio e termina senza rete. Resta sul dispositivo per tutta la durata e raggiunge il server **una volta sola**, alla fine. È l’unica parte del diario account che accetta input senza readiness; sostituisce le decisioni del 14/12 e del 19/12 per la sola sessione.

- **Copia:** `draft:active-workout` (`kindeCandidateWorkoutDraft.ts`, versione 2) contiene seduta, check-in, cronometro, valutazione finale, note sull’attrezzo scritte durante la seduta e chiusura. È cifrata, sotto Web Lock e legata a owner e consenso. Ogni input si scrive prima di mostrarlo; se la scrittura fallisce, la fine è bloccata. Il cronometro usa istanti assoluti. Le conferme asincrone ricontrollano permesso e identità di seduta, esercizio e serie.
- **Permesso locale:** `workout-offline-grant` (`kindeWorkoutGrant.ts`) si scrive soltanto dopo una readiness riuscita e non contiene dati del diario né credenziali. Vale finché coincidono testimone del cookie di sessione, epoch, consenso, generazione Recovery e versioni legali correnti, il vault è attivo, non ci sono purge o revoche locali e la scadenza della sessione non è passata. Si ricontrolla a ogni lettura e scrittura. Se finisce a seduta aperta, l’editor si chiude, la copia resta sul dispositivo e la schermata invita ad accedere. Una risposta del server che nega l’accesso lo cancella. Lo cancella anche la richiesta di uscita dall’account, prima dell’invio: vale pure se la risposta si perde. Autorizza solo la sessione e la lettura di schede, esercizi e storico dall’archivio cifrato: nessun commit, nessun altro editor, nessuna ricevuta.
- **Fine:** la seduta conclusa si calcola e si congela subito, con l’istante di scrittura sull’ora del server; la consegna può avvenire molto dopo e non la rimisura. Consegna solo il realm P4 dopo nuova readiness, con il normale intento durevole, il marker di tentativo e la ricevuta. Nessuna consegna di una seduta in corso.
- **Una sola registrazione:** se lo storico contiene la stessa seduta e le sue modifiche alle note sono già riflesse nel diario, la copia si libera senza inviare. Una copia divergente resta cifrata sul dispositivo con un messaggio di conflitto. Un’altra seduta attiva nell’account resta attiva e quella conclusa va nello storico. Le note seguono l’ultima modifica scritta rispetto al valore che sostituivano; un esercizio eliminato altrove porta via la sua nota, non la seduta.
- **Sessione sostituita:** il login più recente è autorevole. Il dispositivo precedente elimina la propria copia e il timer dopo una prova affidabile di sostituzione, oppure al prossimo accesso verificato dello stesso owner prima di riaprire il diario. Errori di rete e dinieghi generici non autorizzano la pulizia; gli allenamenti già confermati dal server restano nello storico.
- **Rete durante la seduta (PO 28/12/2026):** a seduta aperta nessun avviso di rete assente o diario non raggiungibile e la barra in basso resta al suo posto; lo dice un dialogo a chi apre un’altra sezione. L’avviso resta nella pagina se la persona era altrove quando la seduta ha preso lo schermo, o se non c’è una seduta aperta. Errori di scrittura sul dispositivo, accesso scaduto e salvataggi in attesa si mostrano sempre.
- **Esito visibile:** «non ancora salvato online», «Salvataggio dell’allenamento in corso…», «l’invio non è riuscito» con «Riprova» ed «Elimina» su conferma. Mai «salvato» prima della conferma. Se il dispositivo è connesso ma il diario non risponde, una seduta conclusa richiede subito una nuova verifica e poi la ripete a distanza crescente, anche senza eventi del browser; dopo un 429 di sessione o diario attende un minuto; in secondo piano, o fuori dal riepilogo se la persona ha chiuso il diario o usa le impostazioni, non chiede nulla. Una copia illeggibile non è una copia assente: si elimina soltanto su richiesta.
- **Limiti:** una sola seduta alla volta, anche conclusa e in attesa di consegna. Cancellare i dati del browser la elimina; [«Esci»](account-lifecycle.md#uscita-volontaria-dallaccount) anche, dopo un avviso. Una revoca o un’uscita da un altro dispositivo si applica al ritorno della rete.

Il backup esplicito include il record grezzo come prova e nessun percorso lo reinstalla come bozza.

## Editor storico e chiusura del workout

Il candidato Kinde conserva `draft:history-workout` sotto un Web Lock
proprio, separato da `draft:active-workout`. Il commit aggiorna la sola
seduta dello storico se lo snapshot originale coincide ancora nella
transazione. Il Protocollo 4 riapre la seduta verificata dopo una modifica
della base. L'input in conflitto confermato si
scarta in silenzio secondo il [contratto P4](account-online-sync.md); restano
gli input compatibili e i tentativi senza esito.
Una seduta eliminata non può essere ripubblicata. L’editor può aprire
un’altra seduta esistente.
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

**MUST (CRITICAL, background e schede concorrenti):** il salvataggio automatico su `visibilitychange === 'hidden'` riparte dalla copia del dispositivo, se un'altra scheda l'ha aggiornata, e poi vi applica i draft ancora nei campi. Confronta infine lo snapshot device corrente con il workout osservato **prima** del flush dei draft. Se lo snapshot coincide già con il workout finale, non effettua una scrittura ridondante; se differisce dalla baseline precedente, rifiuta la sovrascrittura, preserva i dati e blocca la persistenza. Un nuovo workout pubblicato da un flush partendo da una baseline device coerente viene invece salvato sincronicamente. Dati device non leggibili o di una generazione di consenso precedente falliscono chiusi. Questo confronto non è CAS atomico fra schede: protegge soltanto i conflitti osservabili. I normali setter e i percorsi di editor/reload mantengono i contratti specialistici distinti.

**MUST:** il timer legge soltanto lo snapshot corrente `timer` tramite il boundary device cifrato owner-scoped; nessuna chiave timer pre-lancio è un fallback. Timestamp/delta restano la base del tempo trascorso. Le date business locali e gli istanti UTC seguono [Modello dati](data-model-and-zod.md). Per update/reload completo leggere [Storage e sync](storage-and-sync.md); per export/import volontario delle prove leggere [Portabilità](backup-and-portability.md). Le anteprime non autorizzano replay né sbloccano i fence.
