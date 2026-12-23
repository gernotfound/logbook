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
| Kinde per autenticazione | Tenant usato per identità, credenziali, Google Sign-In, verifica/reset e metadati sessione; scelte e DPA applicabili non tutti acquisiti | Ruolo di **responsabile** per attività delegate confermato dal supporto 15/12, DPA/SCC da acquisire e verificarne applicabilità e modalità di adesione. Verificare finalità di miglioramento servizio e altre finalità autonome, condizioni AWS email Australia e trasferimenti nella [due diligence](vendor-dpa-due-diligence.md). |
| Cloudflare Workers / D1 | Gateway e infrastruttura; due D1 Production separate in jurisdiction EU (readback precedente); dati fitness account nel percorso v2 distribuito, senza accettazione funzionale completa | Qualificazione di **responsabile** per trattamenti per conto del gestore, mentre security/edge/log e attività proprie sono da valutare per finalità e contratto. |
| Google OAuth | Servizio opzionale di identità esterno a Kinde, scope minimi documentati al checkpoint | Ruoli e accessi specifici di Google come identity provider: **non** dedurre che il DPA Cloudflare/Kinde copra Google. |
| Gmail consumer casella privacy | Gestisce corrispondenza del titolare, con possibili contenuti sensibili; Google dichiara assenza di DPA processor consumer | **Da decidere con professionista** ruolo e idoneità del canale; non assimilare Gmail consumer a Google Workspace. |
| Guest locale | Archivio sul dispositivo senza cloud account, ma il sito e i metadati di rete sono erogati dal gestore | Separare operazioni sotto controllo del browser/utente e dati di rete del gestore; non presumere un unico ruolo/base per entrambi. |

Questa ricognizione **non** decide la titolarità congiunta, non sostituisce le [linee guida EDPB 07/2020](https://www.edpb.europa.eu/public-consultations/guidelines-072020-on-the-concepts-of-controller-and-processor-in-the-gdpr_it) o i contratti. Per la determinazione definitiva registrare chi stabilisce finalità e mezzi essenziali di ogni trattamento, chi agisce su istruzioni e le eventuali finalità proprie.

## Qualificazione del servizio gratuito e tutele applicabili

Il modello definitivo non prevede corrispettivi, vendita dei dati o pubblicità personalizzata; il gestore è una persona fisica che offre un diario individuale non medico. La qualifica di professionista ai fini consumeristici è funzionale all'attività effettiva, non alla sola forma giuridica o alla presenza di un prezzo ([CGUE C-105/17, Kamenova](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A62017CJ0105), punti 35 e seguenti). Non attribuire automaticamente natura commerciale né esenzione.

La [direttiva 2019/770, art. 3(1)](https://eur-lex.europa.eu/eli/dir/2019/770/oj/ita), recepita dal [d.lgs. 173/2021](https://www.normattiva.it/eli/id/2021/11/26//21G00186/CONSOLIDATED) (Codice del consumo, art. 135-octies e seguenti), comprende in determinate condizioni servizi digitali forniti senza prezzo in cambio di dati personali. L'eccezione riguarda dati trattati esclusivamente per fornire il servizio o adempiere obblighi di legge. Verificare anche la disciplina dei contratti a distanza aggiornata dal d.lgs. 26/2023: finalità di statistiche native, sicurezza e ruoli autonomi dei provider non consentono di dare per acquisita l'eccezione. Valutare distintamente qualifica del gestore, controparte e finalità effettive. Non dichiarare i dati sanitari un corrispettivo commerciale.

I Termini devono preservare comunque obblighi e rimedi inderogabili, incluse responsabilità GDPR, dolo/colpa grave (art. 1229 c.c.), buona fede, eventuali norme consumeristiche, foro inderogabile e diritto di ricorso. Avvertenze su perdita dati o assenza di SLA non esonerano da obblighi legali di sicurezza, diligenza o risarcimento. Sospensione e cessazione devono essere proporzionate e rispettare i diritti applicabili; nessuna rinuncia generale ai diritti o foro esclusivo del gestore.

Il [DSA, regolamento 2022/2065](https://eur-lex.europa.eu/eli/reg/2022/2065/oj/ita) distingue servizi intermediari di hosting e piattaforme che diffondono informazioni al pubblico. Il diario privato senza pubblicazione pubblica non è, per tale solo trattamento, una piattaforma online; ciò non esclude automaticamente hosting o altri obblighi qualora ricorrano i presupposti di servizio della società dell'informazione e di intermediazione. Da verificare sul modello non economico e sulle funzioni effettive. Non imporre procedure da social network senza presupposto.

**Progetto personale e dimensioni (ricerca 23/12/2026, da validare):** essere un privato o un progetto amatoriale non esclude il GDPR. L'eccezione personale/domestica (art. 2(2)(c), considerando 18) non copre chi fornisce ad altri i mezzi del trattamento; [Lindqvist C-101/01](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:62001CJ0101) la limita alla vita privata o familiare. La dimensione incide sulla proporzionalità delle misure (artt. 24 e 32), sul DPO e sul registro (art. 30(5)): l'innalzamento della soglia a 1.000 addetti, adottato dal Consiglio l'11/12/2026, al 14/12 attendeva la [pubblicazione](https://pitch.law/academy/news/2026-12-omnibus-iv-gdpr-records-exemption) e non esonera i trattamenti a rischio elevato. Decisione PO: registrazioni aperte e avviso «progetto personale» in Privacy e Termini. L'avviso informa, non esonera: art. 1229 c.c. e art. 82 GDPR restano fermi.

Conclusione preliminare: non risultano dimostrati obblighi di un servizio commerciale a pagamento; mantenere le tutele generali e risolvere la qualificazione in sede di revisione giuridica. Nessuna nuova funzionalità, costo o modifica del modello è autorizzata da questa valutazione.

## Esito da approvare

- Ruolo del gestore rispetto alle attività rilevate: `[TITOLARE / ALTRO / DA VALIDARE]`.
- Motivazione, finalità e mezzi: `[FATTI E PROVE]`.
- Ruolo e garanzie per ciascun fornitore: `[FORNITORE / TRATTAMENTO / DOCUMENTO APPLICABILE]`.
- Impatto su informativa, registro trattamenti e trasferimenti: `[MODIFICHE NECESSARIE]`.
- Data, valutazione professionale e approvazione: `[DATA / RESPONSABILE / REVISORE]`.

Riesaminare la valutazione quando cambiano finalità, accessi ai dati, fornitori, condivisione o modalità effettive di trattamento. Non presentare i segnaposto come conclusioni già approvate.
