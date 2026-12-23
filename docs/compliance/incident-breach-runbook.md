# Incident & personal data breach runbook — TheLogBook

> Procedura operativa. Assegnare persone/canali reali e provarla prima dell'accesso di utenti esterni.

## 1. Attivazione

Aprire un incidente quando esiste o è ragionevole sospettare:

- accesso non autorizzato a dati utenti;
- leakage fra account/dispositivi;
- perdita, corruzione o cancellazione non intenzionale di dati;
- compromissione credenziali/segreti;
- sessioni Kinde, API Workers, binding D1/Recovery, IAM o altri controlli di accesso pertinenti configurati in modo da ampliare accessi;
- esposizione di log/telemetria con dati personali;
- violazione presso un fornitore che coinvolga TheLogBook.

Incident ID: `INC-[YYYY]-[NNN]`.

## 2. Prime azioni

1. Registrare ora UTC del primo segnale, chi lo ha rilevato e avviare subito l'accertamento; distinguere il sospetto dalla conoscenza della violazione (§2-bis).
2. Preservare evidenze senza copiare inutilmente dati personali.
3. Contenere il rischio con la misura meno distruttiva possibile.
4. Non cancellare log/evidenze necessari all'analisi salvo rischio attivo.
5. Identificare sistemi, utenti potenzialmente coinvolti, categorie dati e intervallo temporale.
6. Verificare se il problema è ancora attivo.
7. Avvisare `[INCIDENT_OWNER]` e `[PRIVACY_OWNER]`.

## 2-bis. Notifiche dai fornitori e momento di conoscenza

Quando Cloudflare, Kinde, Google o un altro fornitore comunica un incidente, acquisire **ora UTC di ricezione, mittente/canale, sistemi e informazioni disponibili** senza copiare segreti, UID o interi dataset sanitari in strumenti non autorizzati. Verificare che il messaggio sia autentico prima di seguire link o richieste di accesso; un avviso di sicurezza generico **non** è automaticamente una violazione di dati personali di TheLogBook.

- **Se il fornitore agisce da responsabile per quel trattamento**, l'art. 33(2) prevede notifica al titolare *senza ingiustificato ritardo* dalla conoscenza della violazione. Controllare nel DPA applicabile **canale, tempi, contenuti, cooperazione e subresponsabili**; non presumerli dalle policy pubbliche.
- **Per il titolare**, registrare separatamente primo segnale interno, quando si è acquisita ragionevole conoscenza della violazione e quando il fornitore ha informato il titolare. Secondo l'EDPB il titolare è *in linea di principio* consapevole quando il responsabile lo informa; non rinviare artificialmente la decorrenza delle 72 ore aspettando una root cause definitiva, un rapporto finale o una comunicazione del provider se la conoscenza è già stata acquisita.
- Per un fornitore che tratti dati per **finalità autonome**, la qualificazione dei ruoli e dei distinti obblighi va verificata. L'esistenza di un alert, un attacco bloccato o un guasto di disponibilità non giustifica da sola né esclude una notifica: documentare rischio e conseguenze per le persone.
- Conservare nel fascicolo riservato la cronologia minima e le decisioni **anche quando il caso viene qualificato come non notificabile**. Chiedere tempestivamente al fornitore solo informazioni necessarie; nessuna richiesta di log contenenti dati personali reali o nuova configurazione Production è autorizzata da questo runbook.

Fonte: [EDPB, linee guida 9/2022 sulla notifica dei data breach](https://www.edpb.europa.eu/documents/guideline/guidelines-92022-on-personal-data-breach-notification-under-gdpr_en) e [GDPR art. 33(2)](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679).

## 3. Scheda incidente

| Campo | Valore |
|---|---|
| ID | `[INC_ID]` |
| Primo segnale e fonte | `[UTC_TIMESTAMP / SOURCE]` |
| Conoscenza qualificata del titolare | `[UTC_TIMESTAMP / ELEMENTI_NOTI]` |
| Avviso provider e ruolo | `[UTC_TIMESTAMP / PROVIDER / PROCESSOR_O_TITOLARE_DA_VERIFICARE]` |
| Sistemi | `[SYSTEMS]` |
| Descrizione fattuale | `[FACTS]` |
| Dati coinvolti | `[DATA_CATEGORIES]` |
| Dati salute | `[YES/NO/UNKNOWN]` |
| N. interessati e registrazioni | `[STIMA/SCONOSCIUTO, separatamente]` |
| Stato contenimento | `[STATUS]` |
| Causa radice | `[ROOT_CAUSE/UNKNOWN]` |
| Evidenze | `[REFERENCES]` |

## 4. Valutazione privacy

Determinare e documentare:

- se si è verificata una violazione di sicurezza che comporta distruzione, perdita, modifica, divulgazione non autorizzata o accesso a dati personali;
- probabilità e gravità del rischio per diritti e libertà;
- natura/sensibilità dei dati, inclusi eventuali dati salute;
- volume, durata, reversibilità, cifratura/pseudonimizzazione e facilità di identificazione;
- conseguenze realistiche e misure già applicate.

Decisione: `[NOT_A_BREACH / BREACH_NO_NOTIFICATION / NOTIFY_AUTHORITY / NOTIFY_AUTHORITY_AND_USERS]`.

## 5. Scadenze e notifiche

Se TheLogBook agisce come **titolare** del trattamento, notificare all'autorità competente senza ingiustificato ritardo e, ove possibile, entro 72 ore dalla conoscenza della violazione, salvo che sia improbabile un rischio per i diritti e le libertà. Motivare l'eventuale decisione di non notificare: non basta l'assenza di prove di abuso. Per la scadenza operativa usare 72 ore consecutive dall'istante di conoscenza in UTC, senza proroga automatica per sabato, domenica o festivi; non attendere la scadenza se è possibile notificare prima. Quando il rischio è elevato, comunicare la violazione agli interessati senza ingiustificato ritardo, salvo le eccezioni dell'art. 34, par. 3, da documentare.

Se la notifica al Garante è necessaria ma alcuni dettagli non sono ancora disponibili, inviare nei termini le informazioni già accertate e integrarle successivamente senza ulteriore ingiustificato ritardo (art. 33, par. 4). Una notifica oltre le 72 ore deve spiegare i motivi del ritardo. Registrare gli orari delle decisioni, delle notifiche e delle integrazioni; **non** far decorrere il termine dall'ultimazione dell'indagine tecnica.

Riferimenti: [Garante — Data breach](https://www.garanteprivacy.it/data-breach); [EDPB — Linee guida 9/2022, versione finale](https://www.edpb.europa.eu/documents/guideline/guidelines-92022-on-personal-data-breach-notification-under-gdpr_en).

- Ora conoscenza: `[UTC]`
- Deadline 72h di riferimento: `[UTC]`
- Autorità: Garante per la protezione dei dati personali `[VERIFY_COMPETENCE]`
- Interessati da informare: `[YES/NO/WHY]`

### Contenuto minimo e prova della notifica

Art. 33(3): descrivere natura della violazione, categorie e quantità approssimative di interessati e registrazioni coinvolte (quando possibile), contatto del DPO o altro punto di contatto, conseguenze probabili e misure adottate/proposte. Art. 34(2): comunicazione agli interessati con linguaggio chiaro, natura, contatto, conseguenze e misure pertinenti. Non allegare archivi sanitari, segreti o identificativi eccedenti.

Usare la [procedura telematica ufficiale del Garante](https://servizi.gpdp.it/databreach/s/), indicata nella [pagina istituzionale data breach](https://www.garanteprivacy.it/data-breach), verificando competenza e modalità corrente al momento dell'evento. Il facsimile pubblicato serve solo a preparare i contenuti, non a notificare; conservare ricevuta/riferimento dell'invio effettivo e delle integrazioni. Non attendere la notifica all'autorità per comunicare agli interessati quando l'art. 34 lo richiede. Per ogni violazione, anche non notificata, conservare il registro essenziale art. 33(5), con motivazione, effetti e rimedi, secondo la [retention](retention-schedule.md). La cifratura non esclude automaticamente una violazione: valutare anche perdita di disponibilità e compromissione delle chiavi; le eccezioni dell'art. 34(3) vanno giustificate.

## 6. Contenimento e recovery

- revoca/rotazione delle credenziali coinvolte; per una chiave di cifratura non sovrascrivere o dismettere l'unica chiave esistente: preservare materiale ed evidenze, contenere gli accessi e seguire il processo versionato di rewrap/verifica di [Cifratura](../../.agents/rules/secure-storage.md); la rotazione di credenziali Auth non equivale alla rotazione di `CLOUD_ACCOUNT_KEK_V1`;
- chiusura accessi non necessari;
- correzione root cause via branch/PR/CI, senza bypass dei guardrail;
- verifica post-fix sui provider pertinenti realmente in uso (GitHub, Cloudflare Workers/D1, Kinde/Google OAuth e gli eventuali servizi residui pertinenti; verificare log o copie di fornitori dismessi solo se rilevanti all'incidente), distinguendo codice, configurazione live, log e dati;
- restore solo se supportato, autorizzato e verificato; per la D1 applicativa esiste solo il [ripristino d’emergenza](../operations/cloudflare-d1-recovery.md#ripristino-demergenza-della-d1-applicativa) con GO specifico, nessun restore di prova Production. Prima di ogni ripresa dimostrare la continuità delle prove di cancellazione e dei deny/epoch Recovery, senza reintrodurre dati eliminati;
- smoke test su isolamento account, sync, deletion e accessi interessati.

## 7. Chiusura

Un incidente si chiude solo con:

- root cause identificata o rischio residuo esplicitamente accettato;
- contenimento verificato;
- notifiche/decisioni documentate;
- azioni correttive assegnate;
- aggiornamento TOM/DPIA/RoPA se necessario;
- retrospettiva e test di regressione quando applicabili.

Conservare il registro incidente anche quando si decide di non notificare, con motivazione della valutazione.
