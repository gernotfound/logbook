# TheLogBook — compliance per l'accesso di utenti esterni

> Stato: struttura operativa per eventuali utenti esterni, da completare e far revisionare prima del loro primo utilizzo reale.
> Dossier per la baseline Kinde/Workers/D1: collaudi e validazione privacy prima degli utenti esterni ancora aperti. Leggere solo per incarichi di compliance, privacy, diritti o decisioni di rilascio pertinenti.
> Questo pacchetto non certifica conformità GDPR e non sostituisce consulenza legale, privacy o fiscale.
>
> Navigazione: [indice documentazione](../README.md). I contratti AI restano in [`AGENTS.md`](../../AGENTS.md) e i relativi contratti specialistici: [Consenso salute](../../.agents/rules/health-consent.md), [Portabilità](../../.agents/rules/backup-and-portability.md), [Ciclo account](../../.agents/rules/account-lifecycle.md), [Cifratura](../../.agents/rules/secure-storage.md) e [Telemetria](../../.agents/rules/telemetry-and-privacy.md).

## Obiettivo

Questa cartella raccoglie i documenti operativi che servono per trasformare le scelte tecniche di TheLogBook in un processo dimostrabile: registro dei trattamenti, screening DPIA, retention, incident response, fornitori/trasferimenti, misure tecniche e organizzative, gestione dei diritti.

La fonte di verità tecnica è il repository corrente. Configurazioni di Cloudflare (Workers/D1/DNS), Kinde/Google OAuth/email, GitHub e account amministrativi vanno verificate nel provider prima dell'apertura. Eventuali obblighi relativi ai servizi precedenti sono trattati esclusivamente nel [registro fornitori](vendor-transfer-register.md). Il fresh start non trasferisce account o dati pre-lancio; verificare i flussi del nuovo servizio, inclusi log, email e giurisdizioni.

## Modello di utilizzo deciso dal product owner

TheLogBook è, allo stato dichiarato, un **progetto amatoriale**, non erogato attraverso un'impresa o società. Il product owner **intende permettere anche ad altre persone di creare un account e registrare i propri dati**, senza un modello di distribuzione commerciale. Questa è una decisione per l'utilizzo previsto, **non una prova che altri utenti siano già iscritti**. Non attribuire al progetto ragione sociale, partita IVA, forma societaria o finalità commerciali inesistenti.

**Identità e contatto comunicati dal product owner:** Gerardo Califano (persona fisica), thelogbook.privacy@gmail.com. **Il product owner ha confermato il 5 novembre 2026 che la casella funziona**; questa è un'attestazione dell'interessato, non un test indipendente né una verifica del suo monitoraggio continuativo. Rimane da valutare un recapito postale appropriato, se richiesto per il modello di comunicazione adottato.

La natura amatoriale o gratuita **non determina un'esenzione GDPR**: l'art. 2, par. 2, lett. c e il considerando 18 delimitano l'eccezione alle attività esclusivamente personali o domestiche. **Dato il previsto accesso di utenti esterni, non assumere l'applicabilità di tale eccezione per erogare la PWA**. Una persona fisica può essere titolare del trattamento anche senza società, ma identità, recapiti, basi giuridiche, misure e obblighi applicabili devono essere determinati prima di acquisire dati reali di altri utenti. Riferimenti: [Regolamento UE 2016/679, art. 2 e considerando 18](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679) e [Commissione europea — ambito di applicazione del GDPR](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/application-gdpr_en).

**Decisioni di prodotto confermate il 15/12/2026:**

- Servizio attualmente interamente gratuito, gestito da Gerardo Califano come persona fisica, non attraverso impresa o società dichiarata. Nessun abbonamento, acquisto, pubblicità personalizzata, profilazione commerciale, vendita dati o uso dei dati personali per addestrare IA; non anticipare una futura monetizzazione né promettere gratuità perpetua.
- Pubblico principalmente residente in Italia, senza geobloccare l'accesso dall'estero; lingua italiana, maggiorenni (18+) e autodichiarazione separata. Il solo accesso dall'estero non equivale a targeting internazionale né esclude leggi inderogabili applicabili.
- Diario individuale di registrazione e tracciamento, senza finalità mediche, diagnostiche, terapeutiche o di consulenza sanitaria. Nessuna limitazione per professione o motivazione lecita; non sono offerti archivi professionali di clienti/pazienti né accordi di trattamento conto terzi. L'uso di informazioni altrui richiede liceità, condizioni art. 9 se applicabili e valutazione dei ruoli/obblighi; la libertà d'uso non autorizza il trattamento sanitario di altre persone con il solo consenso dell'owner. Vedere [ruoli](controller-role-decision.md).
- Guest locale/offline; account online-only e sessione unica; mantenere consenso esplicito, cifratura, recupero, export e cancellazione secondo i contratti specialistici. Statistiche: soltanto report aggregati nativi Cloudflare/Kinde, nessun Web Analytics/RUM, SDK analytics, cookie statistico o strumento di tracciamento aggiuntivo. [Telemetria](../../.agents/rules/telemetry-and-privacy.md).
- Contatto/assistenza via `thelogbook.privacy@gmail.com` (già dichiarato); gestione personale, nessun SLA tecnico ordinario, rispetto delle scadenze di legge e percorsi self-service. Non garantire disponibilità o assenza di guasti/perdite di dati; raccomandare copie esportate, senza escludere responsabilità inderogabili.
- Inattività: 12 mesi senza attività autenticata online, dalla creazione verificata se mai utilizzato o dall'ultimo uso rilevato; nessun preavviso email. Distinguere cessazione del servizio: tentare preavviso agli utenti e offrire recupero dati quando possibile, non prometterlo in caso di interruzione improvvisa. Nessuna cancellazione reale autorizzata da questa scelta.

Il cutover fitness pubblico del 12/12/2026 è distinto dall'accettazione legale e funzionale per utenti reali, tuttora aperta. Il PO ha dichiarato il 15/12/2026 che esiste soltanto il proprio account di test: non è un censimento del provider né un permesso di cancellazione. Per lo stato tecnico corrente consultare #1063 e la guida operativa; questo dossier non autorizza cambi di configurazione o chiusura delle registrazioni.

**Distinzione operativa:** l'accettazione legale ancora aperta non significa che la registrazione sia tecnicamente disabilitata o che il sito non sia raggiungibile. La presenza dei moduli di registrazione, dei testi legali nell'app o di una release Production non autorizza né attesta il trattamento di dati reali di utenti esterni. Prima di dichiarare GO occorre verificare separatamente l'esposizione effettiva della registrazione, la documentazione approvata e i controlli del runtime; non usare utenti reali per collaudi distruttivi.

## Gate legale prima del primo utilizzatore esterno

**Stato: NON PRONTO per trattare dati reali di terzi.** Questo gate riguarda anche una fase gratuita con una sola persona esterna. L'uso personale del product owner non dimostra che siano soddisfatti gli obblighi applicabili a un servizio offerto ad altre persone.

La PWA gestisce dati potenzialmente rientranti nelle categorie particolari dell'art. 9 GDPR. Il codice prova alcuni comportamenti tecnici; l'identità del titolare e il recapito email sono ora dichiarati dal product owner, mentre le basi giuridiche e la conservazione delle **prove residue** dopo revoca, nonché gli obblighi contrattuali, restano da accertare. Il percorso Kinde/D1 di cancellazione automatica alla revoca richiede ancora accettazione funzionale completa; il rilascio non ne prova l'esito su tutti i dispositivi. Non rimuovere i segnaposto pubblici sostituendoli con dati presunti e non definire una policy legale sulla sola base dei test.

| Blocco | Fonte interna | Evidenza necessaria per la chiusura |
|---|---|---|
| Identità e recapiti del soggetto che eroga il servizio | `public/privacy.html`, `public/terms.html`, `src/pages/PrivacyPolicy.tsx`, `src/pages/TermsAndConditions.tsx` | Il titolare persona fisica è identificato dal product owner come **Gerardo Califano**, con contatto dichiarato **thelogbook.privacy@gmail.com**. Ricezione email confermata dal product owner il 5 novembre 2026; restano da verificare monitoraggio operativo, eventuale recapito postale appropriato, ruolo e informazioni obbligatorie |
| Gate 18+ prima della registrazione account | `src/components/UI/KindeAccountEntry.tsx`, `src/components/UI/KindeInitialConsentForm.tsx` | Il branch candidato introduce checkbox 18+ obbligatoria all'avvio di `register` e la ripropone al consenso fitness come scelta indipendente. Non prova applicazione su Production, enforcement Kinde hosted o attestazione dell'età lato server: verifiche ancora richieste prima degli utenti esterni. |
| Finalità e basi giuridiche per ogni trattamento, inclusi dati salute | `processing-record-template.md`, `health-consent-release-gate.md`, `src/pages/PrivacyPolicy.tsx` | L'informativa nel codice **indica già** art. 6(1)(b) per il servizio e art. 9(2)(a) per i dati salute; la presenza di queste affermazioni non è una validazione legale. Documentare e far revisionare per ogni finalità la base Art. 6, la condizione Art. 9 e la libertà del consenso, poi allineare i testi pubblici e le versioni legali |
| Dati trattenuti dopo revoca del consenso | `retention-schedule.md`, `data-subject-rights-procedure.md`, `health-consent-technical-protocol.md` | Nel target Kinde/D1 verificare prima del GO la revoca trusted e il completamento su entrambe le D1, giustificando marker, ricevute, identità e copie provider con base, durata, accessi e meccanismo di cancellazione |
| Periodi di conservazione, log e copie dei fornitori | `retention-schedule.md`, `vendor-transfer-register.md` | Durate reali, configurazioni, eventuali backup, localizzazioni e limiti delle cancellazioni verificati nei provider; non assimilare la retention tecnica delle ricevute alla giustificazione giuridica |
| Ruoli, fornitori e trasferimenti internazionali | `controller-role-decision.md`, `vendor-transfer-register.md` | Identificazione dei ruoli fattuali, DPA quando richiesti, elenco fornitori e verifica dei meccanismi applicabili ai trasferimenti |
| Valutazioni e procedure organizzative | `dpia-screening-template.md`, `dpo-assessment-template.md`, `incident-breach-runbook.md` | Screening DPIA e DPO documentati, eventuali ulteriori adempimenti eseguiti, canale diritti e gestione incidenti assegnati |
| Consegna tecnica a utenti reali (beta gratuita) | `health-consent-release-gate.md`, `technical-organizational-measures.md`, `../operations/e2e-reliability.md` | Collaudi autenticati autorizzati con dati sintetici, evidenze Production distinte dalla CI e decisione GO documentata |
| Possibile cancellazione per inattività | `retention-schedule.md`, `.agents/rules/account-cf06-erasure.md`, `docs/operations/cf06-deletion-receipt-and-reconciliation.md` | Decisione prodotto: 12 mesi UTC di attività autenticata online senza email. La decorrenza è la creazione verificata se mai utilizzato, altrimenti l'ultima attività autenticata rilevata. Il solo rilascio dello scheduler non prova una cancellazione effettiva. Restano revisione legale, verifica del ciclo e proporzionalità; vedere la scheda retention |

**Regola di chiusura:** i segnaposto e le annotazioni di lavoro restano nella documentazione interna, non nei testi pubblicati nella PWA. I componenti pubblici attuali contengono già identità del titolare, contatto e dichiarazioni sulle basi giuridiche: **la pubblicazione non equivale all'approvazione professionale**. Prima dei primi utenti esterni completare e validare tutte le informazioni mancanti, adeguare il comportamento tecnico dove necessario e incrementare le versioni legali applicabili in `src/lib/legalVersions.ts` se cambiano i testi. La rimozione dei segnaposto pubblici non rende conforme il trattamento né sana una retention priva di giustificazione. La decisione GO/NO-GO per terzi va registrata con chi l'ha approvata e le prove pertinenti. Per la revoca consultare [il protocollo tecnico](health-consent-technical-protocol.md) e [la procedura per i diritti](data-subject-rights-procedure.md).

**Fonti istituzionali per la revisione:** [GDPR, artt. 6, 7, 9, 13, 17 e 35 (EUR-Lex)](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679), [Garante — informativa agli interessati](https://www.garanteprivacy.it/web/guest/home/docweb/-/docweb-display/docweb/8981258), [EDPB — Linee guida 05/2020 sul consenso](https://www.edpb.europa.eu/documents/guideline/guidelines-052020-on-consent-under-regulation-2016679_it).

## Perimetro dell'integrazione documentale

Le decisioni del PO, le istruzioni interne, le istruttorie e la regressione negativa sul consenso attivo possono essere integrate indipendentemente dal rilascio dei testi pubblici. La [PR #1846](https://github.com/gernotfound/logbook/pull/1846) contiene i testi candidati, **non** le versioni legali definitive pubblicate. Mantenerla separata finché non sono risolti garanzie dei fornitori, basi e conservazione, rinnovo non distruttivo e allineamento al protocollo P4 (#1844). I testi già serviti devono essere riconciliati con la release effettiva; una CI verde non approva legalmente i contenuti. La pubblicazione automatica da main non deve esporre un testo materialmente nuovo sotto la stessa versione legale.

Per le verifiche di applicabilità oltre al GDPR (servizio gratuito, responsabilità civile, accessibilità, software non medico, licenze e aggiornamenti normativi), usare [perimetro legale del servizio](service-legal-scope.md). Le firme/revisioni previste dal dossier sono modalità di accountability e gate prudenziali del progetto; non presumere un obbligo generale di incaricare un avvocato, nominare un DPO o acquisire una firma cartacea per ogni documento.

## Documenti

| File | Scopo | Stato prima dell'apertura a utenti esterni |
|---|---|---|
| [`service-legal-scope.md`](service-legal-scope.md) | Screening obblighi ulteriori, titolarità codice/licenze e criteri GO | Istruttoria aggiornata; evidenze e verifiche condizionate indicate per riga |
| [`processing-record-template.md`](processing-record-template.md) | Registro trattamenti / RoPA | Matrice compilata; garanzie, durate e approvazione da completare |
| [`legal-basis-assessment.md`](legal-basis-assessment.md) | Istruttoria per art. 6, art. 9, consenso salute e LIA | Ipotesi documentate; basi e libertà consenso da validare |
| [`controller-role-decision.md`](controller-role-decision.md) | Ruoli e prime evidenze fattuali per gestore e fornitori | Istruttoria tecnica compilata; validazione giuridica mancante |
| [`dpia-screening-template.md`](dpia-screening-template.md) | Screening Art. 35 e decisione DPIA | Completare e firmare |
| [`dpia-risk-assessment-draft.md`](dpia-risk-assessment-draft.md) | Istruttoria Art. 35(7), criteri Garante, necessità/proporzionalità e scenari di danno | Rischi residui da valutare e decisione formale da approvare |
| [`retention-schedule.md`](retention-schedule.md) | Durate, trigger di cancellazione e verifiche | Approvare e allineare al runtime |
| [`incident-breach-runbook.md`](incident-breach-runbook.md) | Gestione incidenti, notifiche provider e data breach | Percorso integrato; contatti, canali e tabletop da approvare |
| [`vendor-transfer-register.md`](vendor-transfer-register.md) | Fornitori, subprocessori e trasferimenti | Verificare contratti e localizzazioni |
| [`vendor-dpa-due-diligence.md`](vendor-dpa-due-diligence.md) | Matrice contrattuale Cloudflare, Kinde, Google OAuth e Gmail consumer | Applicabilità DPA/trasferimenti al tenant da dimostrare |
| [`technical-organizational-measures.md`](technical-organizational-measures.md) | TOM / misure Art. 32 | Verificare elementi esterni |
| [`dpo-assessment-template.md`](dpo-assessment-template.md) | Valutazione obbligo DPO | Valutazione iniziale presente; nessun obbligo dimostrato, approvazione e riesame scala |
| [`data-subject-rights-procedure.md`](data-subject-rights-procedure.md) | Accesso, rettifica, portabilità, cancellazione, revoche | Gmail scelto dal PO; sicurezza, presidio, gestione effettiva da provare |
| [`privacy-operations-playbook.md`](privacy-operations-playbook.md) | Presidio organizzativo, ruoli, continuità, scadenze, eccezioni e incidenti | Solo bozza, senza personale/accessi/retention approvati |
| [`public-notice-runtime-reconciliation.md`](public-notice-runtime-reconciliation.md) | Handoff per coerenza Privacy/Termini pubblici e funzioni realmente abilitate | **Bozza interna** per referente tecnico incaricato e revisore; nessuna modifica a pagine pubbliche o versioni legali; LEGAL-4 ancora aperta |
| [`health-consent-release-gate.md`](health-consent-release-gate.md) | Decisione prodotto e gate Kinde/D1 | Accettazione per utenti reali aperta; prova integrata, documenti/versioni coerenti e validazione legale |
| [`health-consent-technical-protocol.md`](health-consent-technical-protocol.md) | Matrice revoca/riaccettazione candidata Kinde/D1 | Server, offline/ACK perso, erasure e diritti da dimostrare sul runtime target |

## Regola di aggiornamento

Quando cambia un flusso dati, un fornitore, una base giuridica, una retention, un accesso amministrativo o una funzione di condivisione, aggiornare almeno il registro trattamenti, il registro fornitori/trasferimenti, lo screening DPIA e la documentazione pubblica interessata.

## Riferimenti normativi da usare nella revisione

- GDPR: artt. 5, 6, 9, 12–22, 24, 25, 28, 30, 32–35, 44 e seguenti.
- Linee guida EDPB 07/2020 sui concetti di titolare e responsabile.
- Indicazioni del Garante italiano su registro dei trattamenti, DPIA e data breach.

Verificare sempre le fonti ufficiali correnti prima della firma.
