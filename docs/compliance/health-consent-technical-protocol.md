# Revoca consenso salute — protocollo tecnico distribuito, gate legale pre-utenti esterni aperto

**Fonte normativa tecnica:** [AGENTS](../../AGENTS.md), [Consenso salute](../../.agents/rules/health-consent.md), [CF-05](../../.agents/rules/health-cloudflare-candidate.md) e [CF-06](../../.agents/rules/account-cf06-erasure.md). L'indice compliance mantiene separate approvazione legale e verifiche tecniche.

**Perimetro:** Kinde/Workers/D1 con fitness pubblico dal cutover del 12/12/2026; accettazione legale e funzionale per utenti reali ancora aperta. Binding, test e deploy non attestano da soli il ciclo di revoca e cancellazione. Verificare [guida operativa](../operations/current-guide.md) e provider.

Nessun fallback verso endpoint ritirati; nessun consenso o erasure dedotti dalla sola presenza del codice.

## Percorso di revoca sanitaria Kinde/D1

| Fase | Invariante richiesto al candidato | Prova non ancora sostituibile da CI |
|---|---|---|
| Primo uso fitness | Identità Kinde e owner/epoch verificati dal Worker; autodichiarazione 18+ distinta da Termini e consenso esplicito salute; nessun consenso guest ereditato. Dati sanitari del target soltanto cifrati sul server, custodia device/cloud indipendente. | Consenso trusted D1, key issuance e apertura del vault su dispositivo reale autorizzato; libertà e basi giuridiche da validare. |
| Scelta prima della revoca | Offrire backup JSON **facoltativo prima** del gesto distruttivo, senza far dipendere la revoca dalla riuscita del download. Conferma separata della volontà di revocare e avviare erasure. | UI/gesti, accessibilità, browser iOS e gestione download in failure path. |
| Intento e rete | Registrare prima un marker locale owner-scoped bloccante (`staged`); passare a `pending` prima del primo POST esplicito, con sessione/CSRF/owner/epoch e lock validi. Offline, crash o errore non autorizzano un secondo POST automatico. Una distinta nuova conferma può riprendere la stessa revoca della revisione dispari corrente con marker e identità correnti; nessuna riattivazione o nuovo job per un'altra revisione. | Riconciliazione read-only dopo ACK perso, multitab, secondo device e collisioni; nessun falso success. |
| Revoca trusted | Worker/D1 primaria decide revoca/revisione, blocca fitness e nuovi writer; il registro Recovery indipendente impedisce ripristini o replay incompatibili. La semplice sospensione locale non attesta revoca server. | Prova coerente di entrambe le D1, fence e perdita della risposta; isolamento degli altri owner. |
| Cancellazione sanitaria | Job riprendibile e verifica terminale prima dell'erasure della chiave cloud; stato `pending/processing/failed` non equivale a completamento. Archivi e journal locali si purgano soltanto con prova trusted owner-scoped e lock valido. | Lease, timeout, crash, recuperabilità delle chiavi e assenza di resurrection su nuovo/vecchio dispositivo; prove negative su stato obsoleto, non rollback storico D1. |
| Diritti dopo la revoca | L'export rights-only è un percorso distinto, eventualmente **parziale** e limitato ai ciphertext ancora disponibili durante il job: non sostituisce un backup completo locale/cloud. | Scope, AEAD, paginazione bounded e informazioni dovute per art. 15; no plaintext in log/email. |
| Nuovo consenso e account deletion | Riaccettazione soltanto dopo erasure terminale pari, con nuova epoca/revisione dispari, witness indipendente, nuova autenticazione, nuova ADK e preparazione esplicita del dispositivo; nessun riuso di dati o journal precedenti; l'identità Kinde **non** è cancellata dalla sola revoca sanitaria. Cancellazione completa account è percorso separato Kinde-last, con prova app + Recovery. | Flussi distinti, sessioni cambiate, recovery e conferma della cancellazione Kinde. |

La decisione del product owner resta: **nessuna modalità fitness ridotta dopo la revoca**; i dispositivi sempre offline e i file esportati non sono cancellabili da remoto. L'inattività a **12 mesi di calendario UTC**, senza preavviso email, decorre dalla creazione verificata se non è mai stato osservato un utilizzo, altrimenti dall'ultima attività autenticata online. È una scelta del servizio da validare giuridicamente; per prove e configurazione del ciclo vedere la scheda retention. Per termini, eccezioni e limitazioni dei diritti usare [procedura interessati](data-subject-rights-procedure.md); per conservazione e provider consultare [retention](retention-schedule.md) e [fornitori](vendor-transfer-register.md). Il collaudo integrato compete ai [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti); le valutazioni normative sono documentate nel [dossier compliance](README.md).

## Export dei diritti dopo revoca

Il backup volontario prima della revoca (`kindeCandidatePortableBackup.ts`) e il JSON rights-only dopo la revoca (`kindeCandidateRightsExport.ts`) sono diversi. Il secondo può includere solo ciphertext ancora disponibili durante la cancellazione, autenticati tramite AEAD in browser, e dichiara `not-proven-after-withdrawal`: non include automaticamente journal/device e non è un backup di ripristino. Nessun download o checkpoint parziale può essere presentato come copia completa. L'export non riabilita fitness, non interrompe la revoca e non crea una nuova ADK. Il backup facoltativo non condiziona il diritto a revocare.

## Cancellazione automatica e fence delle generazioni

Seguire CF-05/06 per stati, cutoff, revoca trusted, ricevute, retry e retention effettivi. La revoca confermata avvia l'erasure, distinta dalla cancellazione dell'identità. Durante l'erasure non è consentita una nuova accettazione. Ricevuta parziale, perdita di risposta, solo marker locale o chiave assente non costituiscono completamento. Il purge locale richiede prova terminale trusted, owner e revisione verificati sotto lock, preservando il fence e gli originali quando fallisce. Dispositivi offline possono conservare copie: impedirne la ripubblicazione, non promettere la cancellazione universale.

## Quarantena non distruttiva del journal locale

La revisione locale e il marker revoca partecipano al guard di sessione: cambiamenti fra schede invalidano scritture in volo. Non rietichettare pending precedenti né ripristinare dati cancellati. Una generazione coperta da un cutoff trusted di erasure non è eleggibile per recovery, replay o ripristino; il recupero esplicito può riguardare soltanto revisioni non cancellate, con nuove prove server. Logout e purge preservano gli intenti non riconciliati secondo i rispettivi contratti; l'account deletion usa un percorso distinto con prova server-complete.

## Ospite (solo dispositivo)

Il marker `logbook:v2:guest:health-consent-withdrawal` è durevole, blocca mutazioni e fitness e invalida le sessioni delle altre schede. Revoca guest: purge protetto, fine sessione e nuovo consenso soltanto a un nuovo ingresso con nuova generazione. Nessuna chiamata cloud.

## Divieto di ripresa delle generazioni cancellate

Non riprodurre journal o ciphertext di generazioni coperte da un cutoff trusted, neppure dopo riaccettazione. Purge owner-scoped soltanto con prova terminale e lock. Non confondere diritti, backup e ripristino del fitness.

## Concorrenza fra revoca e nuove scelte

Il backend controlla revisione, owner, sessione e fence indipendente nei propri boundary transazionali. Risposte stantie non sovrascrivono scelte più recenti. Conflitti, sessioni cambiate e perdita della risposta richiedono riconciliazione, non retry cieco o consenso implicito. Prima del GO verificare multi-device, runtime autenticato, accessibilità/UI e validazione legale.

## Revoca offline e nuovo consenso

La revoca offline registra l'intento sul dispositivo e sospende immediatamente le scritture fitness. Una nuova accettazione **non può riattivare i dati precedenti né localmente né nel cloud** mentre la revoca o la cancellazione automatica sono pendenti. Non è supportato il precedente percorso di riaccettazione solo-dispositivo con marker `offline-reaccepted`.

Alla riconnessione, riconciliare in sola lettura la revoca pendente secondo CF-05; un intento mai inviato richiede il gesto esplicito previsto dal contratto. Nessun replay automatico dopo esito ambiguo. Il job autorizzato prosegue fino al completamento verificato. La nuova accettazione è consentita soltanto dopo la prova trusted del completamento e la pulizia protetta dell'archivio locale della generazione cancellata. Gli archivi vecchi non vengono riprodotti nel journal di una nuova generazione. Stato non verificabile, errori di rete, vault bloccato o cancellazione interrotta non equivalgono ad autorizzazione.

La PWA offre sempre l'esportazione **facoltativa prima della revoca**. Per eventuali dispositivi offline, copie esterne e backup di fornitori valgono i limiti nell'informativa. Questa sezione sostituisce il precedente protocollo di riaccettazione offline, non introduce supporto per installazioni pre-lancio.
