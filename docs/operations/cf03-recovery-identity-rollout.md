# CF-03/08 — Attivazione coordinata della barriera Recovery per Kinde/AuthGate

**Decisione PO 06/12/2026:** il rollback storico D1 è ritirato. Questo piano riguarda l'attivazione coordinata del registro di sicurezza, non una funzione di restore. Pin, deny e floor, pausa fail-closed e recuperabilità essenziale restano obbligatori. Nessun Time Travel autorizzato.

**Procedura operativa · CRITICAL · non autorizza modifiche Production.** Ambito: Worker Kinde HTTP, AuthGate privato, D1 applicativa e Recovery D1 indipendente. Non apre le API fitness né sostituisce le prove CF-05/06/09. Fonti normative: [AGENTS.md](../../AGENTS.md), [ciclo account](../../.agents/rules/account-lifecycle.md), [Kinde candidato](../../.agents/rules/account-kinde-candidate.md), [CF-06](../../.agents/rules/account-cf06-erasure.md). Le fasi A–D qui sotto riguardano il solo rollout Recovery. Per il collaudo fitness dopo il cutover autorizzato del 12/12 usare i criteri residui C0–C6 della [#1063](https://github.com/gernotfound/logbook/issues/1063). Prima di eseguire un singolo passo verificare HEAD e provider effettivi: questo file non è un censimento live.

## Stato corrente e sequenza di attivazione

**Rollout identità A–C completato; smoke di nuovo login/sessione riuscito (10/12/2026).** Recovery è stata portata da sealed/1 a open/2 con GO specifico. Pin esterno e guard attivi su AuthGate e Kinde HTTP; quattro variabili GitHub di rilascio configurate. Il successivo rilascio 2.999.0 ha superato il gate combinato e il PO ha effettuato un nuovo login, con sessione verificata osservata in Chrome. Non ripetere apertura, provisioning o preparazione del pin. Le prove datate e i limiti sono nella [#1063](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7586213131). Non è un PASS di C3/C5 o del fitness: il logout è riferito, replay, email/Google distinti e Safari fisico non sono attestati da questo smoke.

La sequenza sottostante resta il contratto per verificare o modificare la configurazione con GO specifico; non è un elenco di passi da rieseguire.

## Fase A completata (baseline precedente all'arming)

- La [PR #1605](https://github.com/gernotfound/logbook/pull/1605) ha distribuito il binding `RECOVERY_DB` inerte su Kinde HTTP e AuthGate, verso la stessa D1 Recovery indipendente dell'API privata. Verificare sempre lo SHA effettivo e la configurazione live.
- Nel readback del 01/12/2026 la D1 Recovery EU era `sealed` a generazione `1`. I manifest di Kinde HTTP e AuthGate omettono il pin `CF06_RECOVERY_GENERATION` e la flag `CF08_IDENTITY_RECOVERY_FENCE`. Il frontend pubblico serve l'ingresso account identity-only.
- Prima della fase B servono prove di integrità, isolamento, custodia KEK/pin e continuità essenziale; la copia cifrata locale del registro è differita alla fase E per decisione PO 10/12/2026. Su una Recovery sigillata l'opt-in rifiuta avvio login, callback e session status. Il candidato CF-08 lega il digest dello state OAuth alla generazione esterna verificata; il callback controlla il registro prima di consumare lo state e prima dello scambio del code. Gli state inert o di una generazione precedente non si riutilizzano dopo l'arming/riapertura: occorre ripartire con un nuovo login. Nessuna modifica allo schema e nessuna attivazione implicita.
- L'account preesistente, identificato dal product owner come account di prova, può restare com'è nel rollout identity-only. L'enrollment necessario alla futura cancellazione CF-06 ha criteri propri.

## Sicurezza dei successivi deployment Wrangler

La configurazione dei tre Worker privati (API, AuthGate, Kinde HTTP) usa
`keep_vars: true`, perché il pin esterno `CF06_RECOVERY_GENERATION` e
l'eventuale opt-in `CF08_IDENTITY_RECOVERY_FENCE` non devono sparire
silenziosamente al prossimo deploy. Cloudflare documenta che, senza
`keep_vars`, un nuovo `wrangler deploy` sostituisce le variabili impostate
nel dashboard con quelle presenti nel manifest. Il secret
`CLOUD_ACCOUNT_KEK_V1` resta un *secret*, mai una variabile in chiaro
nel manifest. Fonte: https://developers.cloudflare.com/workers/wrangler/configuration/.

**Questa protezione non attiva la Recovery.** I manifest non contengono
né generazione né flag. La verifica locale rifiuta configurazioni senza
`keep_vars`, inclusi AuthGate e Kinde. Il readback corrente
`verify-cloudflare-api-provider` / `verify-cloudflare-kinde-private-provider`
rifiuta flag o pin inattesi: in assenza di una fase di rollout esplicita,
un deploy **deve fermarsi**, non disarmare il Worker per far passare il
test. Prima di introdurre flag/pin reali servono un pin esterno autenticato,
la custodia delle chiavi e la continuità essenziale verificate, la configurazione indipendente del gate di
rilascio e il GO specifico. Dopo l'attivazione, verificare la versione
100% attiva e il pin effettivo su **entrambi** i Worker; `keep_vars` da
solo non prova l'assenza di rollback, né la coerenza di due deployment
interrotti a metà. Un flag rimosso o una generazione divergente richiede
**STOP**, non fallback all'ingresso identity-only.

La catena di rilascio dopo il gate exact-SHA invoca
`scripts/check-cloudflare-release-recovery.mjs` per API/AuthGate, Kinde e
frontend. Con le credenziali indipendenti `CLOUDFLARE_WORKERS_READ_TOKEN` e
`CLOUDFLARE_D1_READ_TOKEN` verifica il registro e le versioni attive nella fase attesa (`armed` dopo il rollout; `inert` soltanto nella baseline precedente). Le due credenziali sono di sola lettura, separate tra loro
e dal token Wrangler. Finché nessun input Recovery è configurato, conserva
il percorso inerte con verifica dei binding privati e dell'isolamento.

Per i rilasci ordinari dopo il rollout conservare, da prove esterne approvate,
`LOGBOOK_RECOVERY_RELEASE_GENERATION` con la generazione esatta,
`LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION` con il JSON firmato offline,
`LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI` con la chiave pubblica autenticata e
`LOGBOOK_RECOVERY_MINIMUM_GENERATION` con il **minimo monotono custodito
separatamente**, non ricavato dalla generazione del documento firmato o dalla
D1. Il precedente controllo di rilascio usava la generazione richiesta anche
come minimo, consentendo potenzialmente il replay di una vecchia coppia
`generazione + firma` valida: ora il quarto input è obbligatorio per `armed`
e il confronto avviene **prima di qualunque I/O provider**. Un solo input
configurato, un minimo mancante o un pin inferiore al minimo fermano il rilascio;
la fase `inert` continua senza questi quattro input.
Custodire fuori da GitHub la chiave privata, il registro monotono originale
e le evidenze di recupero. Una variabile GitHub contenente una **copia** del
minimo non dimostra da sola provenienza, aggiornamento o persistenza
anti-rollback del registro originale: la conferma del custode è un gate
organizzativo separato. Non ricavare i valori da Cloudflare. Da quel momento
il gate richiede `armed`, firma valida, entrambe le versioni al 100% con pin
e flag attesi e D1 Recovery `open` alla generazione approvata. Il preflight
API può vedere la versione legale precedente prevista mantenendo pin, flag e
UUID D1 rigorosi.

Per il confine account v2, il gate di rilascio richiede inoltre una configurazione esplicita indipendente `LOGBOOK_PUBLIC_FITNESS_ADMISSION=enabled` (variabile GitHub); è ammessa solo nella fase `armed` con pin firmato e minimo separato. Il readback deve vedere `CF07_PUBLIC_FITNESS_ACCESS=enabled` su entrambe le versioni attive al 100% di API e AuthGate, senza vecchi flag owner-only. Configurazione mista o inattesa blocca il rilascio. La stessa aspettativa può essere passata ai controlli operatore della fase armed. Ometterla conserva il percorso chiuso. Non è un'abilitazione del frontend né autorizza a scrivere variabili o aprire Recovery.

Input parziali, una fase intermedia o uno stato incoerente fermano il rilascio.
Durante B/C usare i readback dell'operatore con i permessi specifici della
fase. Un normale rilascio conserva pin e flag esterni. L'unseal e il
passaggio da una fase all'altra restano passaggi operativi distinti. Il controllo non sostituisce le prove di custodia, ripristino o GO.

## Preparazione offline del pin da parte del custode

Il verificatore di rilascio non genera firme o chiavi. Per produrre il
documento JSON nel formato già verificato, il custode può usare
`scripts/prepare-cloudflare-recovery-pin.mjs` su una copia verificata del
repository, in un ambiente offline. Il programma non ha accesso ai provider e
non legge la chiave privata: il firmatario esterno riceve soltanto il messaggio
canonico e restituisce la firma Ed25519 binaria (64 byte). Usare una chiave
Ed25519 dedicata al pin, non la KEK. Autenticare la chiave pubblica DER/SPKI
separatamente e mantenere il minimo monotono originale fuori da D1, GitHub e
Cloudflare. Non prendere il valore del minimo dal documento firmato.

Esempio puramente illustrativo per una prima generazione approvata `2`, con
minimo indipendente `2`, in una shell POSIX. I percorsi di esempio sono
privati, esterni al repository; sostituirli con quelli custoditi. Non inviare
la chiave privata in chat, nei log o in CI. Il custode può usare un firmatario
hardware equivalente invece di OpenSSL.

```sh
node scripts/prepare-cloudflare-recovery-pin.mjs message 2 2 > /private/pin-message.bin
openssl pkeyutl -sign -inkey /private/pin-ed25519.pem -rawin \
  -in /private/pin-message.bin -out /private/pin-signature.bin
node scripts/prepare-cloudflare-recovery-pin.mjs assemble 2 2 \
  /private/pin-signature.bin /private/trusted-pin-public.der
```

L'ultimo comando emette esclusivamente il JSON verificato con la chiave
pubblica fornita indipendentemente; conservarlo nel luogo approvato (non
nel repository). Se manca un input, il minimo è superiore alla generazione,
la firma è errata o la chiave pubblica non corrisponde, il comando fallisce
senza emettere un documento. Il formato del messaggio e del JSON è lo stesso
già consumato dai gate di fase e di rilascio. Il comando è registrato anche
come `npm run recovery:pin:prepare -- <argomenti>`; usare direttamente Node
per l'output binario.

La procedura non inizializza una chiave, non modifica il minimo custodito,
non attesta la sua provenienza, non apre il registro e non configura i
Worker. L'originale del minimo deve essere avanzato e custodito prima di
abilitare la nuova generazione, senza ricavarlo da uno stato D1 ripristinato.
La corrispondenza della firma resta distinta da custodia, recuperabilità e
autorizzazione specifica all'attivazione.

## Controllo combinato della fase attiva, senza operazioni live

Il comando read-only `node scripts/check-cloudflare-recovery-phase-d1.mjs
<fase>` (sostituire `<fase>` con `inert`, `pinned`,
`auth-gate-only`, `armed`, senza spazi) confronta la D1 Recovery
**Production** con le versioni attive di AuthGate e Kinde. Richiede
`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (sola lettura Worker),
`CLOUDFLARE_D1_READ_TOKEN` (sola lettura D1) e, per ogni fase diversa
da `inert`, `LOGBOOK_EXPECTED_RECOVERY_GENERATION` fornito da
una **fonte esterna al database/Worker**. Prima di interrogare Cloudflare, il
CLI richiede inoltre un'attestazione firmata offline
(`LOGBOOK_RECOVERY_PIN_ATTESTATION_FILE`), la chiave pubblica Ed25519 SPKI
precedentemente autenticata (`LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI`, DER base64)
e il minimo monotono mantenuto fuori dalla D1
(`LOGBOOK_RECOVERY_MINIMUM_GENERATION`). La firma deve essere quella
dell'attestazione operativa approvata, non generata dal verificatore.
La chiave privata di firma non va inserita in repository, CI, provider o chat.
Non ricavare pin, chiave pubblica o minimo leggendo la stessa D1.
La verifica della firma prova soltanto la corrispondenza a **quella**
chiave pubblica: fonte, controllo degli accessi e persistenza anti-rollback
della chiave pubblica e del minimo richiedono evidenze indipendenti.
La fase `inert` non richiede né genera una firma.

Per `inert` sono richiesti `sealed/generation=1` e l'assenza del valore
di generazione atteso, nonché il runner CF-06 già provisionato e dormiente (soli binding D1 attesi, nessun cron, route, flag o secret). Per le fasi successive sono richiesti `open`,
generazione esatta e avanzata rispetto alla baseline `sealed/1`. Il programma
effettua una `SELECT` prima delle prove Worker e un'altra `SELECT` dopo.
Ciascuna lettura include, nella stessa istruzione SQL, modalità/generazione,
conteggio dei proprietari, somma delle revisioni monotone `change_seq`,
conteggi dei cutoff e di quelli finalizzati e conteggio dei deny account.
Una decisione che modifica questi aggregati tra le due letture causa **STOP**,
anche se la generazione rimane identica. Divergenze, errori provider o versioni
Worker non attese fermano il controllo. L'esito resta soltanto
`consistent-identity-recovery-readback-only` con
`operationalReadiness=not-attested`. Servono due credenziali **distinte**:
Worker sola lettura e D1 sola lettura; la loro differenza non attesta da sola
scopes/IAM, da verificare separatamente. Nessun update, INSERT, pin, unseal,
restore o modifica a segreti.

**Limiti:** due letture non formano una transazione atomica cross-D1,
non impediscono un cambiamento ABA tra osservazioni, non autenticano
l'origine del pin indipendente e non attestano completezza backup, sicurezza
IAM, continuità del consenso o GO fitness. Il comando
`npm run verify:cloudflare:identity-recovery -- <fase>` usa direttamente
il verificatore combinato D1/Worker e, per le fasi aperte, il pin firmato.
Il vecchio controllo solo Worker è ritirato. Il programma rimane diagnostico:
integrità, custodia del pin/KEK, continuità essenziale e GO specifico
precedono le rispettive attivazioni. La copia locale cifrata è differita;
vedere il [runbook di recupero](cloudflare-d1-recovery.md) per i limiti.

## Gate indipendenti prima di qualsiasi modifica

1. **Codice e rilascio.** Verificare SHA reali `main`/PR, AGENTS e ruleset, CI exact-SHA PR, CodeQL, gate di rilascio pertinente, assenza di PR in conflitto. Le modifiche private auto-deploy dopo merge `main`: un merge è già un possibile cambio Production e richiede mandato. Verificare modalità pubblica selezionata: identity nega fitness, fitness richiede ammissione v2 e policy server-side; preservare logout/CSRF e rate limit.
2. **Registro, isolamento e recuperabilità essenziale.** Leggere metadata D1 Production (UUID, `jurisdiction=eu`, schema/ledger, bookmark PITR), `mode`, `generation`, conteggi owner/deny e invarianti monotoni; no UID, email o dati sanitari. Dimostrare custodia e recuperabilità indipendente delle chiavi, anti-rollback, pin della generazione **fuori** dalla D1 ripristinabile e continuità essenziale; non anticipare la copia cifrata locale differita. Il solo `sealed/1` o schema presente non dimostra cold-restore.
3. **Worker e IAM.** Inventariare binding, segreti per nome/tipo, routes, domains, preview, schedules e trigger su Kinde/AuthGate/API. Confermare che `DB` e `RECOVERY_DB` differiscano, con ownership e IAM documentate. D1 binding ha potere di accesso del Worker: estenderlo agli ingressi Auth richiede una valutazione esplicita del privilegio e delle mitigazioni, non un semplice cambio testuale. Cloudflare documenta che il binding D1 permette al codice Worker di eseguire SQL, incluse scritture: https://developers.cloudflare.com/d1/worker-api/.
4. **Contratti delle nuove sessioni e cancellazione.** Il guard identità è già armato; non introdurre migrazioni pre-lancio o ripetere l'arming. Il fresh start non autorizza cancellazioni degli archivi post-cutover. Verificare comunque che la protezione valga per ogni UID, inclusa una sessione già presente, e che nessun deny sia ignorato. L'assenza del target cifrato nell'account di prova non certifica la cancellazione account completa; il percorso CF-06 richiede una propria prova di enrollment sotto callback Kinde firmato e keyring erasure verificato, con GO distinto. Non scrivere backfill o cancellare account per soddisfare il preflight.
5. **Dipendenze e margini.** Verificare limiti Free/429, configurazione Kinde Production, OAuth callback first-party, email/password e Google, privacy/log e disponibilità. Il registro Recovery aperto e la flag non bastano a concedere consenso o accesso ai dati salute.

## Sequenza di rilascio possibile, solo con GO specifici

**Fase A — binding inerte (distribuita).** I due manifest Kinde/AuthGate e l'API privata usano due D1 distinte. La catena automatica dopo merge procede API/AuthGate → Kinde → frontend e usa i verificatori strict in modalità inerte per il readback finale.

**Readback delle fasi B/C.** Eseguire `npm run verify:cloudflare:identity-recovery -- <fase>` con `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` di sola lettura per Worker e route e il distinto `CLOUDFLARE_D1_READ_TOKEN`. Per ogni fase successiva a `inert`, fornire `LOGBOOK_EXPECTED_RECOVERY_GENERATION`, `LOGBOOK_RECOVERY_PIN_ATTESTATION_FILE`, `LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI` e `LOGBOOK_RECOVERY_MINIMUM_GENERATION` dalla prova operativa esterna, secondo il runbook CF-08. La D1 deve corrispondere alla fase e i testimoni aggregati restare coerenti; le due letture della distribuzione attiva per i Worker interessati devono concordare e vedere una sola versione al 100%. Registrare fase e SHA, senza valori di secret.

| Fase attesa | AuthGate | Kinde HTTP |
| --- | --- | --- |
| `inert` | Binding Recovery | Binding Recovery |
| `pinned` | Binding Recovery + pin | Binding Recovery + pin |
| `auth-gate-only` | Binding Recovery + pin + flag | Binding Recovery + pin |
| `armed` | Binding Recovery + pin + flag | Binding Recovery + pin + flag |

Eseguire il readback dopo ogni passaggio. Uno stato parziale differente da quello atteso ferma la sequenza. Questa prova attesta il readback D1 e i binding richiesti nella fase. Schema completo, custodia, recuperabilità e IAM richiedono le prove indipendenti del preflight. Prima di armare il pin e l'opt-in verificare il gate e gli input indipendenti previsti per i successivi deploy Wrangler.

**Fase B — readiness monotona.** Solo dopo GO Recovery separato e prove di integrità, isolamento, custodia/pin e continuità essenziale, portare il registro in `open` mediante procedura monotona approvata; ricontrollare schema, generazione, deny e floor. Predisporre nei due Worker il medesimo `CF06_RECOVERY_GENERATION` canonico in configurazione esterna verificata. Non derivare un nuovo pin dalla D1 dopo un rollback; una generazione differente sospende il rollout.

**Fase C — enforcement coordinato.** Prima della prima attivazione ricontrollare che la D1 sia aperta al pin e che non siano iniziati job di cancellazione. Abilitare in sequenza controllata `CF08_IDENTITY_RECOVERY_FENCE=enabled` prima su **AuthGate** e poi su **Kinde HTTP**, con osservazione del risultato a ogni passaggio. Fino alla seconda attivazione l'enforcement non è completo: non autorizzare fitness, cancellazioni o nuove decisioni di erasure durante la finestra. Per ogni Worker verificare attivazione, pin, UUID D1, segreti, private URLs e assenza di cron; un controllo fallito blocca la prosecuzione.

**Fase D — smoke e abilitazioni separate.** Solo dopo readback su *entrambi* i Worker, eseguire un'unica prova non distruttiva di login/sessione già autorizzata, senza utenti fittizi o dati salute; verificare callback monouso, email verificata, logout, errore 503 con Recovery non disponibile in fixture e integrità del guest. Per consenso, keyring erasure, journal D1, secondo dispositivo, recuperabilità delle chiavi e dei dati, revoca e GO fitness servono gate e autorizzazioni **distinti**. Registrare SHA, ora, readback e residui nell'audit unico #1063.

## Rollback, pausa e criteri di NON successo

- **Prima di armare il registro o scrivere un deny:** è possibile annullare una preparazione puramente inerte, con nuova attestazione; ripristinare il login solo dopo aver verificato lo stesso stato di sicurezza.
- **Dopo qualunque deny, cutoff, revoca o altra decisione terminale:** **non rimuovere la flag o puntare a una Recovery vuota**. Disattivare il guard farebbe riapparire identità e sessioni restaurate. Mettere in pausa l'accesso (fail-closed), fermare nuovi job e riparare *in avanti* preservando prove indipendenti e pin. Un downgrade di sicurezza non è un rollback accettabile.
- Non considerare `200` da `/api/auth/session`, disponibilità Static Assets, CI verde o `open` da soli prova di cancellazione, consenso, cifratura, sync, secondo dispositivo o recuperabilità KEK.
- Nessun `reset` D1, eliminazione account, invio di email, accesso a dati personali, modifica IAM/secret, DNS o cron è autorizzato da questo file.

**Esito operativo 09/12/2026 (pin preparato, non attivo):** il custode ha generato localmente la chiave Ed25519 dedicata, verificato l'apertura della chiave privata cifrata e dichiarato di aver conservato chiavi e attestazione in custodia separata. Il fingerprint SHA-256 della SPKI e la firma del messaggio canonico per la generazione 2 sono stati verificati indipendentemente. Il minimo originale 2 deve essere registrato e custodito monotonicamente fuori dai provider; non inferirne la custodia dalla sola firma o dalla copia del JSON. Non rigenerare il materiale né richiedere nuovamente password, segreti, posizione di custodia o firma valida in assenza di eventi invalidanti. La KEK SEC-1C è distinta e non va ricollaudata per routine.

I due token account Cloudflare di lettura separati (Worker Scripts + Workers Routes limitato a `thelogbook.me`; D1 Read a livello account) sono stati osservati attivi; il PO ha confermato l'inserimento dei corrispondenti Secrets GitHub. L'uso dei Secrets è stato attestato dalla catena di rilascio della 2.988.0: il controllo combinato ha restituito `inert (recovery-d1-and-workers)`. Non ricreare token per routine. D1 Read a livello account non costituisce isolamento per singolo database. La lettura provider del 09/12 mostra Recovery `sealed/1`, senza owner, cutoff o deny. Le quattro variabili di pin devono essere configurate soltanto nella finestra coordinata B/C: anche una configurazione parziale blocca i rilasci ordinari.

**Priorità PO 10/12/2026:** concentrarsi sul rilascio funzionale, senza nuove sottoscrizioni (R2 escluso). Hardening e automazione aggiuntivi dopo il percorso utilizzabile; completare soltanto i prerequisiti essenziali della fase B/C, senza derogare alla continuità minima o alle protezioni già previste. Le verifiche amministrative aggiuntive non sono un sostituto della continuità del registro.

**Decisione PO successiva del 10/12/2026:** copia cifrata locale del registro, relativo strumento e collaudo del custode rinviati alla fase E della #1063, dopo l'apertura pubblica. Nessun nuovo backup obbligatorio per la baseline vuota. Non equivale a completamento della continuità essenziale.

**Gate residuo prima di abilitare writer irreversibili e fitness:** l'apertura autorizzata del registro vuoto per la sola identità non dimostra continuità delle future decisioni di sicurezza. Il precedente checkpoint di sola identità non rappresenta più la configurazione privata: l'11/12/2026 sono stati configurati enrollment/erasure/webhook, runner e admission privata, e il gate strict è riuscito. Il frontend fitness non è dimostrato distribuito da questi readback. Consultare lo stato CF-06 e i gate della guida corrente. Il pin non rileva da solo perdite nella stessa generazione. Preservare il registro e il pin attivi, vietare restore/ricostruzione e fermare i percorsi non attestabili. Prima di abilitare nuove decisioni irreversibili definire e verificare una strategia di continuità proporzionata, con custodia/isolamento e pausa fail-closed in caso di incertezza; nessun ritorno a rollback storico, export Production, nuovo servizio o costo implicito. Il fitness ha i propri gate in #1063. Evidenze e decisioni operative nel tracker, non archiviare i valori del pin o il materiale privato nel repository.
