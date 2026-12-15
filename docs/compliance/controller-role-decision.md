# Valutazione dei ruoli GDPR — TheLogBook

> Documento interno da validare professionalmente prima dell'accesso di utenti esterni. I ruoli dipendono dalle finalità e dai mezzi effettivi del trattamento; questa scheda non è una qualifica legale approvata.

## Modello di utilizzo da valutare

- TheLogBook è un progetto amatoriale gratuito gestito da Gerardo Califano, persona fisica (dichiarazione del product owner del 5 novembre 2026).
- È prevista la registrazione autonoma di altri utenti maggiorenni, principalmente residenti in Italia, per il diario individuale. La professione non limita l'accesso. Non sono offerti strumenti di gestione di archivi clienti/pazienti o DPA per uso professionale; valutare l'eventuale inserimento di informazioni su altre persone, art. 14, art. 6/9 e, se si agisce su istruzioni di un altro titolare, art. 28 GDPR. Il consenso dell'utente non legittima automaticamente dati salute di altri interessati; le clausole d'uso non trasferiscono al solo utente gli obblighi propri del gestore.
- Il gestore stabilisce il funzionamento dell'applicazione; Kinde/Google e Cloudflare sono i fornitori del target scelto. Ruoli, utilizzo effettivo, condizioni contrattuali ed eventuali obblighi residui non si deducono dal codice: vedere [registro fornitori](vendor-transfer-register.md).
- L'assenza di una società o di corrispettivi economici non esonera automaticamente dagli obblighi GDPR. Non dedurre i ruoli giuridici dalla sola architettura o dalla dichiarazione del gestore.

## Verifica fattuale

| Questione | Stato da documentare | Fonte |
|---|---|---|
| Chi determina le finalità del trattamento dei dati degli utenti? | `[DA VALIDARE]` | Funzioni del servizio, informativa e decisioni del gestore |
| Chi determina i mezzi essenziali del trattamento? | `[DA VALIDARE]` | Architettura, configurazioni, scelte di prodotto |
| Quali fornitori trattano dati personali per erogare i servizi tecnici? | `[DA VERIFICARE]` | [Registro fornitori](vendor-transfer-register.md), contratti e configurazioni live |
| Quali dati e metadati possono essere accessibili ai fornitori? | `[DA VERIFICARE]` | [Registro trattamenti](processing-record-template.md), [misure tecniche](technical-organizational-measures.md) |
| Quali accordi Art. 28 o altre garanzie sono applicabili ai fornitori? | `[DA VALIDARE]` | Termini e DPA effettivamente applicabili a Kinde/Google, Cloudflare e obblighi residui accertati nel registro fornitori |
| Esistono altre finalità autonome dei fornitori (es. log tecnici)? | `[DA VALIDARE]` | Informative, registro fornitori e [retention](retention-schedule.md) |

L'eventuale responsabilità del gestore come titolare va valutata per le finalità e i mezzi da lui determinati. La qualifica dei fornitori non si può dedurre automaticamente dal nome del servizio, dall'accesso amministrativo al backend o dalla cifratura.

## Istruttoria fattuale preliminare — separata dalla qualifica giuridica

| Soggetto / trattamento | Fatti oggi documentati | Ipotesi **da confermare** |
|---|---|---|
| Gestore della PWA verso utenti esterni | Decide finalità del diario personale, scelta di Kinde/Cloudflare, funzioni account/guest, vincoli maggiorenni, consenso, cifratura e durata dell'inattività | **Titolare per le finalità proprie del servizio** secondo i fatti dichiarati; qualificazione dei singoli trattamenti/ruoli ulteriori da validare. Una persona fisica può essere titolare senza società; il carattere gratuito non estende automaticamente l'eccezione domestica ai terzi. |
| Kinde per autenticazione | Tenant usato per identità, credenziali, Google Sign-In, verifica/reset e metadati sessione; scelte e DPA applicabili non tutti acquisiti | Ruolo di **responsabile** per attività delegate da accertare nel DPA; eventuali finalità autonome e provider AWS email richiedono separata qualificazione. |
| Cloudflare Workers / D1 | Gateway e infrastruttura; due D1 Production separate in jurisdiction EU (readback precedente); dati fitness account nel percorso v2 distribuito, senza accettazione funzionale completa | Qualificazione di **responsabile** per trattamenti per conto del gestore, mentre security/edge/log e attività proprie sono da valutare per finalità e contratto. |
| Google OAuth | Servizio opzionale di identità esterno a Kinde, scope minimi documentati al checkpoint | Ruoli e accessi specifici di Google come identity provider: **non** dedurre che il DPA Cloudflare/Kinde copra Google. |
| Gmail consumer casella privacy | Gestisce corrispondenza del titolare, con possibili contenuti sensibili; Google dichiara assenza di DPA processor consumer | **Da decidere con professionista** ruolo e idoneità del canale; non assimilare Gmail consumer a Google Workspace. |
| Guest locale | Archivio sul dispositivo senza cloud account, ma il sito e i metadati di rete sono erogati dal gestore | Separare operazioni sotto controllo del browser/utente e dati di rete del gestore; non presumere un unico ruolo/base per entrambi. |

Questa ricognizione **non** decide la titolarità congiunta, non sostituisce le [linee guida EDPB 07/2020](https://www.edpb.europa.eu/public-consultations/guidelines-072020-on-the-concepts-of-controller-and-processor-in-the-gdpr_it) o i contratti. Per la determinazione definitiva registrare chi stabilisce finalità e mezzi essenziali di ogni trattamento, chi agisce su istruzioni e le eventuali finalità proprie.

## Esito da approvare

- Ruolo del gestore rispetto alle attività rilevate: `[TITOLARE / ALTRO / DA VALIDARE]`.
- Motivazione, finalità e mezzi: `[FATTI E PROVE]`.
- Ruolo e garanzie per ciascun fornitore: `[FORNITORE / TRATTAMENTO / DOCUMENTO APPLICABILE]`.
- Impatto su informativa, registro trattamenti e trasferimenti: `[MODIFICHE NECESSARIE]`.
- Data, valutazione professionale e approvazione: `[DATA / RESPONSABILE / REVISORE]`.

Riesaminare la valutazione quando cambiano finalità, accessi ai dati, fornitori, condivisione o modalità effettive di trattamento. Non presentare i segnaposto come conclusioni già approvate.
