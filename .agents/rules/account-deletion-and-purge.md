# Sessioni, cancellazione account e purge — contratti condivisi e legacy

**Quando leggere:** solo manutenzione esplicita delle fixture isolate di revoca/sessioni/erasure/logout. Per il purge locale corrente usare [Ciclo account](account-lifecycle.md); per Kinde/D1 usare CF-06.

**Non inferire:** assenza Auth o timeout non autorizzano purge; le sezioni Firebase restano transitorie, mentre il candidato Kinde ha gate separati.

**Autorità:** [Ciclo account](account-lifecycle.md), [`AGENTS.md`](../../AGENTS.md), [CF-06 Kinde](account-cf06-erasure.md) e [Consenso salute](health-consent.md).

**Applicabilità dei provider (04/12/2026):** le procedure sottostanti che citano `Firebase Auth`, `App Check`, Firestore, Vercel, `account_deletions/{uid}` e `session_revocations/{uid}` descrivono la **baseline legacy non montata** nel frontend pubblico Kinde-first. Mantenerne gli invarianti di integrità, ma **non** eseguirle come procedure Kinde/D1. Nel pubblico `useKindeAccountSession.logout()` revoca soltanto la sessione applicativa corrente e non Kinde SSO, tutti i dispositivi, journal o vault. La cancellazione completa Kinde e il cron inattività sono candidati **CF-06**, subordinati a flag, Recovery, prove di completamento e GO specifico. Per il nuovo percorso seguire [ciclo account](account-lifecycle.md) e [CF-06](account-cf06-erasure.md): una richiesta `accepted` non significa dati/identità eliminati; un errore o un'assenza Auth non concede purge.

**Confine CF-09 (PR #1726 integrata):** nessuna Function/cron del provider eliminato è disponibile. `tests/fixtures/firebaseReplica/server/accountDeletion` e l'orchestrazione Firebase rimangono un contratto di test, non un servizio pubblico. Il sistema Kinde/Workers/D1 ha ingressi e scheduler candidati: intento `accepted`, erasure `complete`, cleanup locale e revoca sessioni richiedono prove distinte. Non attivare fitness né dedurre un purge dall'assenza del vecchio backend.

## Revoca globale delle sessioni

> **Sezione Firebase legacy, solo contratto storico.** L'azione «Disconnetti tutti i dispositivi» qui descritta **non** è disponibile come revoca globale nel percorso Kinde identity-only attuale. Dopo il taglio CF-09 (PR #1725), il vecchio endpoint `api/account-sessions.ts` e il writer `server/accountDeletion/sessionRevocation.ts` sono ritirati dal repository perché privi di client montati. I requisiti sottostanti descrivono il comportamento Firebase precedente, non una API Kinde attiva o una capacità trasferita. Le Rules Firestore continuano a rifiutare i token non autorizzati da eventuali marcatori già presenti; il job legacy continua a rimuovere soltanto quelli dell'owner cancellato e a verificare l'assenza del residuo.

«Disconnetti tutti i dispositivi» è un'azione distinta dal logout ordinario. Richiede conferma dell'utente, autenticazione Firebase recente, token ID verificato con revocation check e App Check limited-use consumato. Il backend determina l'UID dal token validato, non da un input client, e revoca i refresh token tramite Firebase Admin.

**MUST:** il backend registra prima della revoca il limite temporale monotono `session_revocations/{uid}.revokedAfterSeconds`. Dopo la revoca lo aggiorna con il timestamp autorevole Firebase. Firestore Rules negano l'accesso ai documenti privati se `auth_time <= revokedAfterSeconds`, anche con un ID token ancora formalmente valido; il record è server-only e un record malformato blocca l'accesso. Una ripetizione dell'operazione non può arretrare il limite.

**MUST:** una risposta incompleta o un errore non equivale a successo; un limite già scritto non deve essere rimosso dopo un fallimento. La cancellazione account impedisce la creazione concorrente di nuovi marker, li elimina sotto transazione e ne verifica l'assenza prima di rimuovere Firebase Auth. Il client non avvia la revoca se riscontra modifiche locali non sincronizzate o condizioni che rendono insicura la pulizia del vault; dopo una revoca confermata usa il logout ordinario protetto, senza purge forzato.

**LIMITAZIONE:** la revoca blocca l'accesso cloud alle sessioni precedenti ma non elimina i dati già conservati su dispositivi offline né ne impedisce l'uso locale finché restano offline. Nessuna interfaccia deve promettere una cancellazione remota dei dati locali. Il controllo del consenso sanitario resta un requisito indipendente.

## Eliminazione account

> **Sezione Firebase/Vercel legacy.** Per Kinde usare il contratto CF-06: UI e job sono candidati, Kinde-last e receipt `complete` sono obblighi, non funzionalità pubbliche già validate.

**MUST:** quando Firebase Auth è attivo ma la migrazione guest→account è differita fino al primo consenso, l'owner locale può restare `guest`. «Esci dall'account» deve soltanto eseguire il sign-out Firebase, preservando l'archivio guest. «Elimina account» deve avviare il job backend per l'UID autenticato senza toccare i dati ospite; ricevuta e cleanup dell'archivio account restano pendenti finché un'altra identità locale è attiva. Il callback Auth null aggiorna sempre `currentUser` a null.

La vecchia UI Firebase delle impostazioni account (`useSettings`, `useSettingsAccountActions` e `useSettingsHealthDataDeletion`) non è più montata ed è stata ritirata insieme alle suite che esercitavano esclusivamente quei comandi non supportati nel nuovo frontend. **Non trasformare i suoi vecchi test in requisiti di login Firebase per Kinde.** Il frontend pubblico monta `useGuestAccountActions`/`useGuestSettings`: accetta soltanto owner guest attivo, ricontrolla la sessione dopo la conferma e delega il purge al lifecycle locale. I percorsi Kinde di cancellazione, diritti e logout hanno un confine trusted autonomo; la loro equivalenza e il relativo GO si verificano separatamente. La facciata `db_account.ts` e i relativi contratti Firebase/Vercel restano per i test infrastrutturali fino al ritiro dei provider; il server legacy continua a verificare ID token, revoca, `auth_time` recente e App Check prima di accettare un job.

**Contratto Firebase storico, non eseguibile:** il precedente backend utilizzava il job amministrativo `account_deletions/{uid}` per coordinare la cancellazione. La collection dei job è server-only: i client non possono leggerla o mutarla. La presenza del job è anche una barriera Firestore globale: le Rules negano accesso al root utente e alle raccolte private da qualunque client autenticato con quell'UID, impedendo ad altri dispositivi o client vecchi di ricreare dati mentre il server cancella.

**CF-09, PR #1725 e #1726 integrate — il registro recovery dei dispositivi Firebase è ritirato.** I vecchi `api/account-deletion-device.ts`, `server/accountDeletion/deviceRecovery.ts`, `src/lib/deletionDeviceRecovery.ts` e l'observer device in `AuthContext.tsx` sono stati rimossi dopo l'inventario dei soli chiamanti legacy non montati. La PWA Kinde pubblica non registrava queste credenziali. L'ulteriore componente di riconciliazione `AccountDeletionRecovery.tsx`, già non montato, e la diagnostica usata esclusivamente da esso sono rimossi nel candidato #1726; **la funzione di dominio** `resumeAccountDeletion` resta invece presente e richiede una receipt locale persistente valida: senza prova trusted `complete` il job non autorizza la pulizia locale, anche se Firebase Auth è assente. I marker di altro owner o corrotti restano protetti; il frontend pubblico non effettua polling di questa procedura legacy e gli errori non sono successi.

**Residui server storici:** `account_deletion_devices/{uid}` resta negato alle letture e scritture Firebase client dalle Security Rules, anche se non esistono più nuovi writer nel repository. `tests/fixtures/firebaseReplica/server/accountDeletion/retention.ts` deve eliminare un eventuale registro **soltanto** nella stessa transazione del tombstone `account_deletions/{uid}` con status, UID, cursor terminale e scadenza verificati: mai cancellarlo da solo né trattarne l'assenza come prova di cancellazione. Le regressioni emulator e di retention mantengono gli oracle di owner, rollback, record malformati e cron. Non cancellare retroattivamente credenziali o record dei provider senza inventario e permesso espliciti.

**Contratto Kinde distinto:** `/api/auth/kinde/deletion/status` usa il cookie HttpOnly di ricevuta e la prova D1 + Recovery indipendente, non il registro Firebase. Risposte `recorded`/`processing`, cookie assente, scaduto o da altro dispositivo non autorizzano purge locale; il ticket di 45 giorni non equivale al vecchio enrollment multi-device. Il candidato fitness resta **NO-GO** e richiede il proprio collaudo di recupero dopo logout/riavvio/dispositivi offline prima dell'apertura utenti.

**CF-09 — purge locale account indipendente dal provider (branch candidato):** `DB.purgeAllLocalUserData()` e `DB.purgeCompletedAccountLocalData()` caricano direttamente i moduli IndexedDB `ordinaryAccountLocalPurge.ts` e `completedAccountLocalPurge.ts`, non `_dbBase`/Firebase. Il vecchio modulo `db_account.ts` riesporta le stesse funzioni, riutilizzando i gate condivisi per il logout legacy. La procedura ordinaria continua a negare purge in presenza di revoca non riconciliata, journal non confermato, integrità cloud non verificata o identità concorrente; la procedura post-cancellazione richiede la prova trusted `complete` **nel chiamante**. Il writer locale rimane unico (`ownerLocalPurge.ts`) con Web Lock, controlli ripetuti su owner e ripresa dopo crash. Non collegare automaticamente la UI sanitaria Kinde prima dei suoi gate di consenso/Recovery.

**Boundary HTTP Firebase storico, non pubblicabile:** con #1726 sono state eliminate le Function `api/account-deletion.ts`, `api/health-data-erasure.ts` e la loro pianificazione Vercel. Il modulo `server/accountDeletion/httpAuth.ts` non aveva più chiamanti HTTP: la sua unica suite M7 è convertita in una regressione sull'avvio Kinde di autenticazione recente, CSRF, OAuth monouso e ricevuta server. L'adapter `firebaseAdmin.ts` conserva solo Auth e Firestore, necessari alle altre suite storiche; App Check Admin non ha più un consumer. Nessuna risposta `recorded` o `processing`, ricevuta assente o errore di rete conferma la cancellazione. Per il candidato Kinde servono prove D1/Recovery autentiche; nessuna prova di CI autorizza purge o GO sanitario.

**Diagnostica ricevute Firebase isolata:** errori di marker, timeout di recupero e fallimenti di finalizzazione restano operazioni riconoscibili, con riepiloghi locali limitati e senza UID, token, stack o credenziali. Una mancanza di backend non è una ricevuta completa; la retention di 30 giorni non consente purge senza stato server `complete`.

Flusso storico Firebase (non distribuibile):

1. Il client attende journal e scritture Firestore già pendenti, ottiene App Check, crea una receipt casuale da 256 bit e la salva nel marker locale persistente prima della richiesta. La receipt in chiaro resta sul dispositivo; il server salva solo SHA-256.

2. `POST /api/account-deletion` verifica Firebase ID token, UID derivato esclusivamente dal token, revoca, autenticazione recente e App Check; crea o aggiorna idempotentemente il job e avvia subito il cleanup nella stessa invocazione.

3. Il job revoca i refresh token e acquisisce un lease breve. POST, polling GET e cron possono tentare recovery, ma un solo worker per UID esegue operazioni distruttive alla volta, considerando **anche** il job separato di cancellazione dei dati sanitari. L'acquisizione del lease account aspetta che un job sanitario sia `complete` oppure `failed` non recuperabile: i due lease indipendenti non possono operare contemporaneamente sulle stesse raccolte. Un lease scaduto è riprendibile.

4. Il server elimina pagine da massimo 400 documenti dalle tre raccolte private correnti: `history_months`, `nutrition_months`, `sync_control`. Dopo ogni batch il retry riparte dalla prima pagina; il cursor è telemetria/progresso e non è una dipendenza di correttezza.

5. Se il budget della Function si avvicina al limite, il job salva uno stato riprendibile e termina senza dichiarare successo. `GET /api/account-deletion` può far avanzare un job incompleto durante il polling. Il cron giornaliero `/api/account-deletion-cron` è soltanto una rete di sicurezza per job rimasti incompleti.

6. Dopo le raccolte note il server elimina `/users/{uid}` e i marker amministrativi (incluso `health_consent_withdrawals/{uid}`) nella stessa transazione protetta dal lease, **conservando temporaneamente `user_data_keys/{uid}`**. Verifica quindi che non restino root, raccolte private (anche inattese) o marker amministrativi; solo dopo una verifica riuscita ritira la chiave sotto il lease e ripete la verifica completa. Un errore prima del ritiro preserva la chiave, così i dati cifrati eventualmente residui non diventano irrecuperabili. Solo dopo la verifica finale elimina Firebase Auth; `auth/user-not-found` in un retry è successo idempotente.

7. Il client legacy può eliminare la copia locale e la receipt solo dopo stato server `complete`. Se Auth è già sparita, il readback per UID + ricevuta + App Check rimane implementato in `resumeAccountDeletion` ma l'observer Firebase `AccountDeletionRecovery` non è montato ed è stato ritirato: non esiste un polling automatico della cancellazione legacy nel frontend pubblico guest/Kinde. L'assenza del polling non autorizza purge, riadozione dell'envelope o inferenza di `complete`. Il ciclo Kinde/Workers/D1 resta distinto.

8. Quando il job diventa `complete`, il server assegna `purgeAfter` a 30 giorni dal completamento. Il cron giornaliero dà priorità ai job ancora recuperabili e usa soltanto il budget residuo per eliminare i tombstone `complete` scaduti. Il record tecnico di recovery non contiene i dati fitness/nutrizione cancellati; conserva l'identificativo tecnico del job, stato/timestamp e hash della receipt necessari alla riconciliazione.

**MUST:** Firebase Auth è sempre l'ultima risorsa cloud eliminata. Un errore di query, batch, verifica, backend o stato non autorizza il purge locale né una dichiarazione di successo.

**Controllo provider Firebase Auth (stato desiderato, NON applicato dal repository):** in Authentication → Impostazioni → Azioni utente, mantenere **Abilita creazione** attiva e disabilitare soltanto **Abilita eliminazione**. Firebase rifiuta così la cancellazione self-service tramite SDK client o REST con `auth/admin-restricted-operation`; il backend trusted conserva la capacità amministrativa `adminAuth().deleteUser(uid)` grazie all'Admin SDK. Il blocco provider è necessario anche quando la PWA non chiama `deleteUser`: un client modificato potrebbe farlo finché l'opzione è abilitata. Non ripristinare l'import/export del metodo client in `tests/fixtures/firebaseReplica/firebase.ts` né introdurre endpoint `accounts:delete` nella PWA. **VERIFY-LIVE:** la policy non è impostata dalla CI e il suo stato effettivo va letto nella console; il percorso di cancellazione completo e il rifiuto self-service devono essere collaudati su identità di prova autorizzate prima di attestare la protezione end-to-end. Il cambio non deve disabilitare registrazione, sign-in, recovery o la cancellazione dei soli dati sanitari, che lascia intatta Firebase Auth.

### Recovery, marker e confini applicativi

**MUST:** Un job `failed` deve comunicare che la cancellazione cloud può essere parziale. I batch già riusciti non sono reversibili. Errori transient/retryable possono essere ripresi idempotentemente; residui inattesi o violazioni fail-closed non devono entrare in un retry distruttivo automatico senza nuova valutazione.

**MUST:** Il marker locale sospende replica, logout distruttivi e reset locali ordinari finché la receipt non è riconciliata. Il boundary di purge deve applicare la protezione anche quando viene chiamato direttamente; solo la finalizzazione con prova server `complete` può usare il percorso di purge dedicato. Offline o con endpoint non raggiungibile, la copia locale resta conservata e il marker continua a bloccare i writer.

**MUST:** Un HTTP 400/401/403 su un nuovo POST non dimostra che un precedente POST con receipt già persistita non sia stato accettato: sui retry preservare marker e receipt. Ogni tentativo di recovery (inclusi provider di token e parsing del body) deve avere una deadline complessiva e non deve proseguire con side effect quando scaduta. La riconciliazione deve considerare tutti gli owner indipendentemente, senza far bloccare un marker valido da un altro in errore o corrotto.

**MUST:** Il boundary `tests/fixtures/firebaseReplica/db/db_account.ts` resta indipendente dallo store Zustand. Le operazioni applicative `cancelPendingSyncs` e `resetStore` vengono iniettate dai chiamanti/orchestratori; non reintrodurre un import inverso dal layer DB verso `useAppStore`.

**MUST:** La retention del tombstone server non autorizza mai un purge locale per inferenza. Se un dispositivo torna online dopo che il tombstone `complete` è già scaduto e il server non può più provare lo stato, la copia locale resta conservata fail-safe e richiede gestione esplicita invece di essere eliminata alla cieca.

**MUST:** Le credenziali Firebase Admin e `CRON_SECRET` sono server-only, mai `VITE_*`, mai committate. `service-account.json` resta ignorato e non deve entrare nel repository.

Le Functions native account deletion mantengono `maxDuration = 300`; le richieste interattive POST/GET usano budget riprendibili di 5 secondi e un headroom runner dedicato inferiore al budget interattivo, mentre i percorsi background mantengono un margine più conservativo. Il client applica un timeout HTTP bounded, conservando receipt e copia locale in caso di risposta incerta.
Il cron giornaliero è recovery, non il percorso primario. **MUST:** il budget interattivo e il relativo headroom devono restare definiti da un contratto condiviso e testato insieme: il runner non può considerare esaurito un budget POST/GET appena creato. **VERIFY:** piano Vercel effettivo, limiti commerciali e configurazione runtime sono esterni al repository e non vanno assunti senza verifica.
Non introdurre Nitro, Workflow, `waitUntil` come sostituto di durability, o una migrazione di piattaforma/backend senza un nuovo piano esplicito.

### Cron, fairness e retention

**MUST:** il cron seleziona i job recuperabili in ordine persistente server-side per evitare starvation oltre il limite di pagina; le query ordinate dipendono dagli indici `account_deletions(status, updatedAt)` e `account_deletions(status, retryable, updatedAt)` che devono essere `READY` prima della distribuzione del backend.

**MUST:** il purge di un tombstone scaduto e del corrispondente registro delle credenziali device usa una singola transazione Firestore; un errore non può eliminare solo uno dei due record. Le fasi indipendenti del cron devono proseguire se una query o una manutenzione fallisce, conservando un unico riepilogo aggregato, identico nei log e nella risposta JSON, privo di UID e credenziali. Per la cancellazione account, i worker che restituiscono `failed` sono conteggiati separatamente dalle eccezioni lanciate; `processed` indica tentativi, non il numero di cancellazioni completate.

**MUST:** il cron mantiene un budget limitato e un margine di sicurezza per job di cancellazione account, erasure sanitaria e retention delle ricevute, senza interrompere deliberatamente una transazione Firestore in corso. Anche lo scheduler dell'inattività, se abilitato, riceve il limite temporale per avviare nuove query/transazioni e conserva il cursore già verificato nel margine riservato; non può consumare senza controllo tutto il tempo residuo del cron.

## Logout e pulizia locale

Il logout autenticato ordinario deve verificare il journal IndexedDB durabile, non solo lo stato di sincronizzazione in memoria. Una generazione di consenso positiva, canonica e rappresentabile come intero sicuro non è di per sé una transizione pendente; revisioni malformate, richieste di consenso non riconciliate e journal appartenenti a una generazione precedente devono invece bloccare il purge, anche dopo una scelta di uscita forzata. Il preflight finale avviene sotto Web Lock di owner: prima si consolidano le bozze correnti, poi si verifica che il journal non abbia pending, si persiste il purge fence e soltanto allora si invalida Firebase Auth.
I writer di altre schede devono rifiutare la fence. Un sign-out fallito prima della prima cancellazione revoca soltanto la nuova fence; una cancellazione incompleta la conserva per il recovery. Il percorso esplicitamente distruttivo del dialogo può scartare pending dopo scelta consapevole, ma deve preservare gli altri gate di consenso e cancellazione account.


`secureLogOut` propaga un errore di `auth.signOut` e conserva il locale. **Prima di invalidare Firebase Auth**, il logout autenticato rifiuta intenti di revoca/riaccettazione salute non ancora riconciliati, journal non inviati dopo una revoca confermata e journal di una generazione di consenso precedente ancora da recuperare.
Il purge ordinario ripete queste verifiche, anche se chiamato direttamente; un errore di lettura del marker o dell'envelope non autorizza la cancellazione. Dopo sign-out riuscito, purga l'archivio dell'owner catturato prima del logout. Gli archivi owner-scoped degli altri utenti restano separati.
L'eliminazione volontaria dell'account ha un boundary di finalizzazione separato, autorizzato solo dal completamento verificato del server.

`purgeAllLocalUserData` tenta ogni rimozione e rigetta con un errore aggregato se alcune falliscono: la UI comunica la pulizia incompleta. Durante una cancellazione server la receipt viene esclusa dal purge ordinario e rimossa solo dopo il successo di tutte le altre operazioni locali.

**MUST:** Non eliminare la cache del service worker durante logout: contiene gli asset necessari all'avvio offline.

### Purge locale e cambio identità

**MUST:** la finalizzazione locale di una cancellazione account completa deve ricontrollare, sotto il lock dell'owner, che non sia diventato attivo un altro account o una sessione ospite. Anche il retry di un purge già fenced deve rispettare il controllo prima di eliminare chiavi locali condivise; il server-complete resta prova distinta da questa barriera locale.

**MUST:** anche il recovery generico di un purge interrotto verifica sotto il Web Lock l'identità corrente Firebase, il marker dell'owner autenticato e l'eventuale nuova generazione guest prima di procedere; un'altra identità attiva lascia intatti i dati e conserva il fence incompleto. Il controllo ordinario non può essere saltato chiamando direttamente il boundary generico con un fence già presente. **MUST:** dopo ogni `await` che può precedere l'eliminazione di chiavi condivise, la pulizia deve ricontrollare l'identità.

L'envelope owner-scoped viene eliminato e verificato separatamente prima della chiave crittografica; chiavi business globali pre-lancio non partecipano alla pulizia. Un cambio sessione conserva il fence incompleto, impedisce l'ulteriore pulizia delle copie condivise e non viene trattato come un completamento riuscito.

**MUST:** la pulizia non adotta record pre-lancio senza owner e conserva il controllo d'identità fra attese asincrone; per le chiavi del proprio owner, gli indici di storage modificati durante la scansione devono essere rilevati prima di eliminare la chiave crittografica. Web Locks non costituisce CAS fra schede.

### Chiave locale automatica e purge

Il vault cifrato dell'owner è apribile automaticamente dopo il gate d'identità Firebase o la generazione guest; non richiede un secondo segreto. **MUST:** `purgeOwnerLocalData` elimina tutti i dati cifrati IndexedDB e device-critical prima di rimuovere la wrapping key IndexedDB; una rimozione parziale non autorizza perdita di chiavi se rimangono byte recuperabili. L'inventario delle chiavi `localStorage` deve rilevare indici mancanti/duplicati e insiemi modificati tra letture successive, anche per variazioni di chiavi non appartenenti all'owner: una scansione instabile blocca la rimozione della chiave, conserva il purge fence e consente retry. Il doppio inventario non rende atomiche le modifiche tra schede e non protegge da gare invisibili dopo la verifica. In caso di cancellazione account, il percorso receipt-based con stato server `complete` può effettuare la pulizia ciphertext senza aprire il vault.

Se il key store non è disponibile ma esiste ciphertext, non generare una nuova chiave per sovrascriverlo. Preservare le evidenze e offrire retry/recupero non distruttivo. La chiave di dispositivo in IndexedDB non impedisce a un attaccante con copia integrale del profilo browser di tentare la decifratura: non descriverla come E2EE.

