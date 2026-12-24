# Consenso e diritti salute Kinde/D1 — CF-05/06

**Quando leggere:** consenso iniziale Kinde, revoca, riaccettazione, rights-only, export ed erasure D1, inclusi race, lost ACK e recovery.

**Non inferire:** consenso guest, snapshot locale o prova di job non autorizzano il cloud né provano cancellazione completa.

**Autorità:** [Consenso salute](health-consent.md), [`AGENTS.md`](../../AGENTS.md), [Ciclo account](account-lifecycle.md). Per le prove di revoca ed erasure seguire i [lavori ancora aperti](../../docs/operations/current-guide.md#lavori-ancora-aperti).

**Stato:** contratto Kinde/D1 (nomi candidate storici). Dal cutover del 12/12 la baseline seleziona fitness. Le descrizioni di modalità identity-only e di ingressi chiusi sono checkpoint precedenti o riferimenti alla modalità identity; non autorizzano a cancellare dati Production né attestano il collaudo. Le sezioni datate sono checkpoint; la sezione SEC-3 in fondo prevale sulle precedenti descrizioni limitate alle revisioni 1/2 per la revoca e la riaccettazione; per il rilascio consultare la [guida corrente](../../docs/operations/current-guide.md) e per i gate i [lavori ancora aperti](../../docs/operations/current-guide.md#lavori-ancora-aperti).

## CF-05/06/08 — Cancellazione account prevale su diritti post-revoca (T1, candidato 01/12/2026)

La sola revoca sanitaria consente un recupero temporaneo **di ciphertext e
ADK preesistente** finché il job sanitario è pendente e la D1 Recovery
indipendente prova lo stesso stato `withdrawn` senza cutoff terminale.
L'accettazione successiva di **cancellazione account** ha priorità:
`recovery_account_erasure_denials` deve bloccare ogni nuova lettura
rights-only, anche se la D1 applicativa ripristinata continua a presentare
principal/sessione attiva, consent withdrawn e job pending. Il trigger
Recovery non trasforma in `blocked` una floor sanitaria già `withdrawn`;
perciò il solo controllo stato/cutoff era insufficiente.

Il guard comune `requireIndependentOwnerFence(..., 'rights')` legge il
deny account **nella stessa SELECT primaria** del floor/cutoff e rifiuta
valori mancanti, nonzero o anomalie. Si applica a `/v1/rights/scan` e
`/v1/cloud-key/rights-export`, entrambe con controllo ripetuto dopo gli
effetti asincroni e nessuna riemissione di ADK. Regressioni su due SQLite
indipendenti con callback Kinde firmato sintetico coprono
withdraw→rights→account deny, altro owner e deny durante unwrap.
Non è una prova di erasure completa o recuperabilità Production.


Il percorso pubblico fitness è montato; nessun URL o flag browser conferisce accesso. Revoca solo dopo decisione esplicita, marker locale prima del POST e prova terminale SQL più registro indipendente. Nessun ambiente D1 di prova remoto; fixture locali/CI e collaudo autorizzato secondo i [lavori ancora aperti](../../docs/operations/current-guide.md#lavori-ancora-aperti).

## CF-06 — Confine fra revoca salute e cancellazione account

La finalizzazione sanitaria richiede il lease D1 esatto ancora valido nella scrittura terminale (#1403), non un controllo antecedente; in caso di lease scaduto non distruggere ADK né produrre ricevute. La pipeline account candidata (#1404/#1405) aggiunge deny indipendente e prova Kinde-last; non confondere la ricevuta di revoca o la finalizzazione dei soli dati salute con cancellazione account completa. Il marker attività dell'account non è prova di consenso. Il percorso account, enqueue inattività e cron sono configurati; il collaudo effettivo resta distinto: vedere [Ciclo account](account-lifecycle.md) e [cancellazione account: lavori aperti](../../docs/operations/current-guide.md#lavori-ancora-aperti).

## CF-05 — Ingresso React: revoca e diritti

L'ingresso Kinde può esporre revoca e diritti quando
una modalità esplicita `candidateMode` è selezionata,
`candidateLifecycleEnabled:true` è attivo e `identityOnly:false`.
`candidateMode="fitness"` senza il secondo opt-in non raccoglie un nuovo
consenso e non monta la shell fitness neppure se sessione e consenso
sono verificati: la UI mostra uno stato bloccato, senza sbloccare dati
o abilitare la revoca.
Il bootstrap pubblico in modalità fitness abilita questo percorso; la modalità identity non monta il fitness. Il wiring UI non concede permessi: servono prove trusted per ogni azione.

La UI deve proporre il backup JSON **facoltativo e pre-revoca** prima
della decisione distruttiva, senza richiederne il salvataggio. Una
checkbox separata deve confermare sia la revoca sia l'avvio della
cancellazione sanitaria: il click di download non ne attesta il
salvataggio. L'azione Kinde riceve solo UID/epoch/revisione dalla sessione
corrente. Dopo la conferma esplicita, il boundary candidato
`withdrawKindeCandidateHealthConsent` registra prima di qualsiasi
rete il marker owner-scoped `staged:<r>` (r revisione attiva dispari verificata): blocca il fitness anche offline,
ma documenta che **nessun POST di revoca è ancora stato tentato**.
Solo una sessione/consenso trusted ancora attivi permettono di
promuoverlo a `pending:<r>` **prima** del singolo POST. Dal momento di
quella transizione un crash, timeout o ACK perso sono ambigui e
**non** autorizzano retry automatici: riconciliazione read-only o distinta conferma esplicita della stessa revoca secondo il contratto sotto. Se il
preflight fallisce prima di `pending:<r>`, il marker `staged:<r>`
rimane bloccante e può essere completato, senza sbloccare dati,
**solo con una nuova conferma esplicita dell'utente** e gli stessi
guard di owner/sessione/CSRF. Nessun invio automatico al rientro online.
Un Web Lock esclusivo per owner (`thelogbook:health-withdrawal:` + owner)
serializza **preflight, promozione a pending, singolo POST e readback**
fra schede dello stesso origin. La richiesta è `ifAvailable:true`:
una conferma concorrente rifiuta immediatamente invece di attendere
e diventare un invio futuro dopo un preflight fallito. Se Web Locks manca o l'acquisizione
fallisce, il client conserva `staged:<r>` e rifiuta l'invio; non usa un
mutex di sola memoria né il marker `localStorage` come CAS atomico.
Questo coordinamento non copre dispositivi o contenitori browser separati:
i trigger D1 devono rimanere il confine autorevole. Il marker locale
non attesta mai erasure completata.

La revoca rimane disponibile anche se l'email Kinde non è più
verificata, purché la sessione abbia il consenso originario verificato
dal Worker. In quel caso **non** si consente il backup completo che
richiede il gate fitness; il diritto di revoca non dipende dall'export.
Il percorso rights-only offre un JSON distinto di documenti cloud
ancora leggibili, solo dopo la prova server di revoca e job pendente;
non apre il vault device, non esegue sync e non diventa Schema 3.
La UI espone i limiti di copertura, la potenziale cancellazione già
iniziata, la custodia del plaintext e la possibilità di fallimento
legittimo durante l'erasure. Il download è un secondo gesto sincrono
del browser, con URL temporaneo distrutto su unmount, cambio sessione,
scarto o disabilitazione; non è una ricevuta di salvataggio.

La logica condivisa del Blob URL vive in
`kindeCandidatePreparedJson.ts`; la vista riutilizzabile è
`KindeCandidateJsonPanel` e non contiene autorizzazioni fitness.
La sola presenza dell'ingresso candidato non configura un ambiente
sanitario reale, una prova di KEK recovery o un GO.


## CF-05 — Checkpoint di esportazione rights-only Kinde

Il solo percorso candidato `withKindeCandidateRightsCheckpoint()` può recuperare documenti **ancora cifrati** di un account che ha revocato il consenso ma ha un job sanitario `pending|processing`. Il suo trasporto usa esclusivamente `POST /v1/rights/scan`, mai `/v1/sync/*`, senza commit, ACK, riapertura del vault locale o installazione di un owner fitness. Il Worker richiede sessione Auth D1 attuale, cookie CSRF valido, owner derivato dalla sessione (mai dal body), consenso originale, revoca SQL e job non completato, oltre al registro `RECOVERY_DB` indipendente ancora aperto e senza cutoff; ricontrolla lo stato e il registro dopo la pagina prima di rispondere. Le pagine sono bounded (otto documenti), coerenti con una sola revisione e non possono diventare checkpoint incompleti o mescolati.

Il client acquisisce temporaneamente la ADK per lo scopo `rights-export`, verifica AEAD per **tutti** i documenti e rimette a zero i byte della chiave al termine o al fallimento. L'email diventata successivamente non verificata non impedisce questo diritto se la sessione Auth resta valida; la stessa sessione non può però ottenere lo scope fitness. Un cutoff di cancellazione, una risposta non canonica, un cambio cookie/UID o la corruzione di un documento interrompono la lettura senza pubblicare un risultato parziale. Il callback consumer non è da solo un download JSON o un'esportazione completa: non include dati esclusivamente locali, journal pendenti o bozze device. La composizione pubblica fitness offre la distinta preparazione rights-only sotto i suoi guard; il checkpoint non concede sync, purge, erasure terminale o nuova generazione.

**Invariante CF-08 della revoca:** catturare la generazione Recovery aperta prima della lettura della decisione applicativa. La D1 applicativa registra prima il blocco `withdrawn` per revisione dispari, epoch e sessione correnti. Senza job, il blocco sospende chiavi, sync e scritture, compresi i commit che avevano già passato AuthGate. La transizione indipendente `active/pending → blocked`, il readback prima dell'accodamento, la conferma `blocked → withdrawn` e la prova finale del job devono appartenere alla stessa generazione. Un seal/reopen interrompe la richiesta e conserva gli effetti durevoli. Lo status HTTP di revoca richiede ancora il job e il deny indipendente prima e dopo la prova primaria. Un intent interrotto rimane ripetibile con conferma esplicita e sessione corrente. I diritti residui e l'erasure terminale mantengono le proprie prove. Nessuna riconciliazione automatica da una copia Recovery obsoleta o garanzia di atomicità tra D1.

## CF-05 — Riconciliazione read-only dopo risposta di revoca persa (19/11/2026)

`reconcileKindeCandidateWithdrawal()` è disponibile nel percorso account. Viene chiamato solo con marker owner-scoped esatto per r: `staged:<r>`, `pending:<r>` oppure `withdrawn` (r=1) / `withdrawn:<r>` (r>1); nessun marker assente o corrotto viene creato o normalizzato. Fissa cookie CSRF, UID Kinde, sessione e consent epoch prima della prima richiesta e usa soltanto le letture trusted `/api/auth/session` e `/v1/consent/status`. **Non ripete** `POST /v1/consent/withdraw`, non sblocca vault o fitness e non cancella dati.

La riconciliazione terminale richiede che entrambe le letture della sessione
Kinde espongano la revisione terminale pari **r+1**, coerente con lo stato trusted
`withdrawn/revision=r+1/fenceEpoch=epoch+1` e con la prova terminale in D1 primaria più Recovery. L'epoch del principal Auth originario rimane come fence dell'identità; la nuova revisione non concede fitness né un secondo POST. La UI conserva la riconciliazione anche a r+1; gli export rights-only del job in corso sono vincolati alla sua revisione r, non a una generazione precedente.

Se la primaria D1 attesta `withdrawn` (inclusa la generazione terminale ammessa dal contratto SQL), il client può avanzare nel senso della sicurezza il marker locale da `staged:<r>` o `pending:<r>` a `withdrawn` (r=1) / `withdrawn:<r>` (r>1); il risultato significa **soltanto revoca confermata**, non erasure `complete` né export eseguito. Con stato remoto ancora `active`, errore di rete, sessione/cookie mutati, marker sostituito, risposta malformata o storage non scrivibile la decisione locale rimane bloccante: nessuna cancellazione automatica dei marker, nessun POST dalla riconciliazione, nessuna autorizzazione al sync. Solo `staged:<r>` è eleggibile a un nuovo primo POST. Per `pending:<r>`, una distinta conferma esplicita può riprendere la stessa revoca della revisione r: richiede marker esatto sotto Web Lock, identità/sessione/CSRF/owner/epoch correnti e verifica della revisione prima dell'invio. Il backend riconcilia il deny Recovery e l'unico job della stessa revisione; nessun retry automatico né nuovo job per un'altra revisione. Se la primaria è ancora active ma Recovery è già blocked, lo status può fallire chiuso: la vista withdrawal-pending conserva solo identità verificata e azioni di recupero, senza grant fitness. La riconciliazione rimane read-only; terminale, marker sostituito o identità cambiata non autorizzano un nuovo POST. Le regressioni attraversano il Worker/AuthGate/D1 con dati sintetici, perdita risposta dopo commit e prima invio, cambio sessione e failure storage.

## Revoca Kinde e custodia rights-only — client candidato (19/11/2026)

`withdrawKindeCandidateHealthConsent()` usa il payload esatto `withdraw` / `expectedRevision: r` / `confirmsErasure: true`, con r dispari corrente e witness sessione/owner/epoch. Storage non scrivibile impedisce il POST. Solo una ricevuta `deletionStatus: pending|processing` più rilettura trusted `withdrawn` confermano la revoca, mai erasure `complete`, purge o riaccettazione implicita. Applicare i marker, Web Lock e recupero read-only sopra.

`withKindeCandidateRightsKey()` è il candidato separato per un'ADK **già esistente**, purpose `rights-export`; revalida la sessione Kinde prima/dopo l'acquisizione e l'uso, accetta anche l'email successivamente non verificata, e azzera i byte dopo il callback anche in caso di errore. Non chiama `sync`, non apre vault, non installa owner, non crea chiavi, non effettua export documenti o cleanup. Il Worker resta l'autorità SQL sullo stato `withdrawn` e sulla prova di consenso originale: l'ADK da sola non equivale all'esportazione dei dati. Restano da attestare export JSON, readback dopo lost ACK, lifecycle reale e recuperabilità; lo scan rights-only copre solo ciphertext cloud ancora presenti.



## Lettura dello stato dopo erasure terminale D1 (16/11/2026)

La prova SQL terminale usata da `/v1/consent/status` e dalla promozione del floor indipendente è condivisa in `cloudflare/sql/terminal-health-erasure-proof.mjs`: oltre a finalizzazione/job immutabili, richiede la revisione CAS esatta, assenza corrente di chiavi, documenti, ricevute, mutazioni e repliche e coerenza con la prova di emissione della chiave. Una primaria divergente, anche con ricevuta e floor terminale ancora presenti, non può attestare il completamento al client. Questa prova non concede riaccettazione, che richiede il protocollo distinto e nuovi fence.

Quando il finalizzatore SQL `0010` porta `sync_subjects` da consenso 1/epoch 1 a
consenso 2/epoch 2, l'epoch del principal Auth può rimanere 1: la sessione
valida non diventa automaticamente una nuova autorizzazione fitness.
Il solo endpoint trusted `/v1/consent/status` può restituire `withdrawn`
per la generazione successiva, **solo** se il DB primario conferma la
prova terminale immutabile, il job `complete`, il floor di cancellazione
e l'incremento esatto di una epoch. Il lettore candidato accetta quel
risultato esclusivamente come `consent-suspended`; non come
`consent-confirmed`, nuovo consenso, sync, export o ACK.
Il Worker candidato restituisce la generazione terminale solo dopo verifica
della stessa generazione nel registro D1 indipendente e nuova verifica della
sessione nella primaria applicativa.

Una subject epoch successiva senza prova terminale, un owner/sessione
variato o uno stato `active` con epoch diversa continuano a fallire chiusi.
Una risposta `withdrawn` non attesta da sola erasure completa:
per la finalizzazione occorre la prova SQL esatta, e per il recovery da
backup resta necessario il guard esterno anti-resurrection CF-08.
Questi percorsi sono montati nella PWA pubblica; il collaudo integrato di
Auth, consenso, chiavi e revoca resta aperto.

## Pulizia verificata dell’archivio sanitario locale candidato

Il controllo della revoca rimane in sola lettura. Il gesto distinto
«Rimuovi i dati sanitari da questo dispositivo» è disponibile nel candidato
con identità Kinde corrente in generazione terminale. Prima della pulizia,
anche al retry, il client ricontrolla sotto il lock esclusivo dell’archivio
`/api/auth/session` e `/v1/consent/status` per lo stesso UID, cookie CSRF ed
epoch del principal. Il solo `withdrawn` della generazione originale mantiene
l’archivio. Nella generazione terminale la prova D1 primaria più Recovery
autorizza il fence durevole e la pulizia dell’archivio sanitario owner-scoped.
Il marker `health-consent-withdrawal` e la sessione Kinde rimangono validi.
Le copie di altri account e dell’ospite sono escluse.

Un’interruzione mantiene il fence sanitario, che richiede lo stesso percorso
trusted per riprendere. La ripresa generica di un purge account non elimina
quell’archivio. Solo una cancellazione account con propria prova terminale
può sostituire il fence sanitario. Il browser verifica anche la rimozione
delle chiavi, senza dichiarare rimozione da altri dispositivi. La
riaccettazione richiede un protocollo trusted distinto di nuova
generazione.

## Prova legale trusted per il bootstrap Kinde cifrato (18/11/2026, candidato)

Il lettore `readKindeCandidateAccess()` conserva i campi `acceptedAt`, versione
Privacy e versione Termini soltanto dallo stato `consent-confirmed` della D1 primaria,
dopo due prove della stessa sessione, UID, epoca e revisione. Lo stato attivo
riporta `observedAtMs` dalla stessa lettura primaria. L'istante di accettazione
deve essere UTC ISO canonico, senza normalizzazioni e al più pari a questa
osservazione, anche quando l'orologio del browser è disallineato. La stessa
validazione si applica alla risposta del primo consenso e alla verifica
prima della revoca. La prova legale persistita conserva la data di accettazione.
Il checkpoint completo confronta anche la prova legale prima e dopo la scansione AEAD.

L'archivio locale P4 conserva questa prova anche quando non esiste un root
business, senza trasferire il consenso guest. La prova locale **non autorizza
fitness o sync D1**: sessione, revoca, vault e runtime restano gate distinti.

## Primo consenso Kinde → D1: chiamante browser candidato (15/11/2026)

Il client `src/lib/auth/kindeCandidateConsent.ts` genera il corpo esatto
`accept-initial` soltanto dopo tre conferme esplicite separate del maggiorenne,
Termini e trattamento dati salute. Una sessione Kinde verificata senza riga
consenso non autorizza altro. Il chiamante richiede CSRF per-sessione,
rifiuta switch identità/epoch e accetta successo solo dopo una nuova lettura
del consenso `active` sulla stessa identità con versioni legali attuali.
La schermata fissa il cookie prima della lettura dell'identità e lega il
modulo alla stessa sessione, UID ed epoch. Se cambia il cookie, anche per un
nuovo accesso con lo stesso UID, il modulo non invia il consenso. Una nuova
verifica azzera le tre scelte. Il preflight prima della scrittura confronta
l'owner restituito con quello del modulo e rifiuta ogni differenza.
Una risposta SQL persa/409/503 si riconcilia tramite la prova remota, **non**
con replay del POST o ottimismo UI. Il Worker candidato registra prima il floor
indipendente `pending`, poi l'accettazione immutabile nel D1 applicativo.
Prima di restituire `active` conferma entrambe le primarie con la stessa
generazione Recovery catturata prima dell'enrollment, inclusi ricontrolli
prima del batch, promozione e risposta dopo il confine di ammissione trusted. La lettura
attiva conserva la generazione anche nel percorso di riconciliazione;
la prova terminale la ricontrolla dopo la rilettura primaria. Una
chiusura/riapertura non rinnova una richiesta precedente. Nessuna di
queste verifiche prova quiescenza atomica cross-D1. Se la promozione del floor rimane indietro, la lettura autenticata
del consenso può riconciliare la prova già scritta solo con CSRF, email verificata,
versioni legali correnti e floor `pending` esistente. Una copia ripristinata
senza floor non può registrarsi da sola. Il guest può esprimere il primo consenso
account prima del trasferimento: nessuna eredità del consenso locale guest,
nessun trasferimento o purge implicito. Il primo consenso è montato nella UX fitness;
email, policy password e provider runtime restano gate autonomi.

## Revoca server e job sanitario

`POST /v1/consent/withdraw` richiede intenzione esplicita `action: withdraw`, `expectedRevision` dispari corrente, `confirmsErasure: true`, sessione e CSRF. Si applica il blocco primario e la riconciliazione indipendente della stessa generazione definiti sopra; non ripristinare il vecchio ordine deny-first della fase antecedente app 0026. Il deny durevole e il blocco primario impediscono nuove operazioni e non si annullano su errore o risposta persa. La risposta di accettazione richiede prova del job primario e della revoca indipendente. Non confondere job pending/processing con cancellazione completa; la perdita successiva di emailVerified o una revisione legale nuova non bloccano il diritto. Nessun riuso di job di altre generazioni, journal o ciphertext precedenti.

## CF-06 — progresso cancellazione D1

Il Worker privato `cloudflare/jobs/health-erasure-worker.mjs` esegue passi bounded e verifica il lease nella DELETE; il runner CF-06 è configurato (runbook dedicato). Un job in `phase=awaiting-keys` rimane **`status=processing`** e blocca la riaccettazione finché la prova terminale di tutte le risorse e della chiave non è completa. Un `DELETE` riuscito o un
document scan vuoto non prova erasure completa. L'API di revoca può
restituire `deletionStatus=processing` dopo verifica trusted, senza
abilitare fitness, export incompleto o ricreare dati precedenti.
La migration aggiunge anche vincoli SQL per bloccare la riscrittura
diretta di documenti/repliche dopo la revoca e la riattivazione di
consenso finché esiste un job incompleto. Richieste fallite, quote,
lease scaduti o response-loss restano recuperabili e non causano una
conferma di cancellazione. Il runner corrente ordina le richieste eleggibili
per il massimo fra timestamp di richiesta e scadenza del lease precedente,
poi richiesta e UID. Un errore di un owner dopo il claim non monopolizza
la coda: il suo retry rientra al termine del lease, senza modificare le
condizioni autorizzative o produrre una ricevuta. La riconciliazione di un
cutoff già prenotato può fallire senza bloccare il passo di un altro owner,
che richiede la propria fence indipendente; il tick resta fallito, senza
attribuire una ricevuta al cutoff. Gate globale o prenotazione non provati
interrompono il tick prima di qualsiasi passo. Il tick sanitario cattura
la generazione recovery aperta una sola volta; prenotazione e cutoff la
verificano nella SQL e nel readback, la fence owner, i passi applicativi e
la prova terminale la mantengono fino all'esito. Un cambio globale non è
un errore isolabile per owner; un effetto già committato resta recuperabile
senza ACK. Il rollback storico D1 è ritirato (PO 06/12/2026); in caso di incidente conservare le prove e riparare in avanti. L'enrollment e l'attestazione
iniziale runtime (`requireOpen`) e la pubblicazione del floor terminale
vincolano la scrittura e la rilettura alla stessa generazione aperta del
registro indipendente. Seal/reopen durante la prova invalida l'esito;
un commit già avvenuto resta monotono. Non è una transazione cross-D1:
la pausa non annulla effetti in corso e non costituisce una prova di recuperabilità.

## Contratto Workers/D1 per erasure e recovery

### Contratto candidato Workers/D1 dopo la migration `0010` (15/11/2026)

**MUST:** `cloudflare/api/migrations/0010_atomic_health_erasure_finalization.sql` e `cloudflare/jobs/health-erasure-worker.mjs` autorizzano `awaiting-keys → complete` esclusivamente tramite SQL atomica `INSERT ... SELECT ... RETURNING` che verifica UID, consenso, epoch, lease, assenza di documenti/ricevute/mutazioni/repliche e ADK. Il runner effettua readback primario della prova durevole anche dopo ACK perso; non dichiara `complete` da una chiave mancante o da `RETURNING` vuoto. Il consenso server ora restituisce UID trusted; il client candidato lo verifica anche negli scambi identità A→B→A. La lettura ADK rights-only non abilita fitness e richiede sessione valida e job di erasure coerente.

Il candidato `scheduled` richiede due binding distinti. Verifica la generazione
revocata nel registro indipendente prima delle scritture applicative. Durante
la fase chiave registra il blocco irreversibile dell'export con la migration
recovery `0004` prima della cancellazione ADK. La sola barriera non attesta
erasure. Pubblica la generazione terminale dopo la prova primaria di `0010`.
Ogni invocazione può riservare un solo tentativo di riconciliazione scaduto,
oltre a un solo passo applicativo bounded. Un tentativo ambiguo conserva il
blocco e differisce il proprio retry; la pubblicazione del floor chiude la
riconciliazione in una singola transazione del registro.

**MUST (ordine dei job):** il runner ordinario seleziona la richiesta eleggibile più vecchia fra `data` e `awaiting-keys`, senza priorità fissa alla fase dati. Nuove richieste non possono rimandare indefinitamente una finalizzazione precedente. La selezione non attribuisce il lease: il CAS successivo ricontrolla fase, owner, generazione ed epoch; un lease non scaduto resta escluso. Il helper dedicato alle sole chiavi conserva il filtro esplicito.

**VERIFY:** presenza dello schema D1 e codice del runner non provano l'esecuzione dei job. Per le migrazioni effettivamente applicate partire dalla [guida operativa corrente](../../docs/operations/current-guide.md) e rileggere direttamente il ledger del provider. Cron, OAuth rights-only, account deletion, retention, continuità essenziale e anti-resurrection restano gate separati; nessun rollback storico D1 supportato.


## SEC-3 — transazione primaria nuova generazione (integrata, backend distribuito)

La migrazione 0024 conserva una prova distinta per ogni generazione accettata (dispari), senza riscrivere la precedente. La nuova accettazione è ammessa solo dopo terminale pari verificato, con prova corrente completa, owner attivo verificato, assenza di intenti di cancellazione account e nuova epoca superiore a entrambe le epoche precedenti. `commitKindeHealthReacceptance` vincola decisione/versioni/età alla sessione e CSRF trusted, confronta il floor terminale e la generazione Recovery, quindi inserisce la prova; i trigger aggiornano atomicamente subject ed auth epoch. Il CAS non si azzera, i vecchi token non sono riutilizzabili. Un readback positivo restituisce soltanto necessità di nuova autenticazione, non un grant. La route `/v1/consent/reaccept` è ammessa nel percorso fitness v2 con i guard specifici. La migrazione Recovery 0006 aggiunge la prova indipendente immutabile del nuovo consenso, vincolata al cutoff precedente finalizzato, all'epoch e al pin. Il writer ricertifica la primaria e riconcilia soltanto una prova esatta, anche dopo lost ACK. Un pin cambiato non consente una nuova promozione positiva; una cancellazione account già accettata può invece riconciliare direttamente il nuovo floor blocked sotto il pin corrente, senza passare per active. I runner conservano tutti i cutoff e la denial account. La promozione positiva è riconciliata dallo status solo dopo una nuova sessione verificata, CSRF, versioni correnti e preflight ammissione; un cambio pin impedisce la promozione positiva. Le migrazioni SEC-3 e app 0026 sono già applicate; usare il gate release e la [guida operativa](../../docs/operations/current-guide.md), non rieseguire transizioni.

La migrazione 0032 aggiunge le prove immutabili dei nuovi testi legali accettati nella generazione attiva (`POST /v1/consent/renew`). Non cambia revisione, epoca, sessione o chiave e non tocca Recovery; AuthGate, chiavi e scritture confrontano le versioni correnti con la prima accettazione **o** con un rinnovo tramite `cloudflare/sql/accepted-legal-versions.mjs`. Contratto: [consenso salute](health-consent.md).

La migrazione 0025 abilita l'emissione ADK della nuova generazione esclusivamente con prova di partenza terminale e CAS preservato; AuthGate e session-write fence selezionano la prova della generazione attiva dispari con erased_before_revision=revision-1. Il runtime verifica anche il digest del witness indipendente per le generazioni successive, prima delle operazioni e degli ACK. La route candidata riaccettazione e la revoca di tutte le generazioni dispari richiedono la revisione esatta, e il server riconcilia la revoca anche prima della promozione Recovery, senza pubblicare active. Il client candidato riconosce le generazioni dispari e il terminale pari, con nuova autenticazione dopo /v1/consent/reaccept. Il nuovo archivio device richiede conferma esplicita di rimozione dei dati locali precedenti, anche dei journal non inviati, sotto lock health-withdrawal e secure-archive; prima di rimuovere la denial locale pubblica la generazione nuova, mantenendo il purge fence fino alla creazione del vault. La ripresa del gap marker è ammessa solo da purge complete. Il codice non adotta journal precedenti né importa implicitamente dati guest. Il percorso browser è montato in modalità fitness; il collaudo reale multi-generazione resta distinto. Le regressioni sintetiche attraversano più cicli di consenso/erasure; #1803 verifica anche il confronto dei cutoff storici, senza attestare recuperabilità operativa. Restano GO e collaudo reale.
