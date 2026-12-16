# Riconciliazione tra informative pubbliche e prodotto definitivo — revisione legale separata

**Mandato PO 15/12/2026:** redigere una sola versione definitiva di Privacy, Termini e informative sul consenso; niente testi intermedi pubblicati, riferimenti allo sviluppo, migrazioni, protocolli o limiti temporanei. Non creare dossier aggiuntivi. La redazione è autonoma dai lavori applicativi, non subordinata a una specifica PR; il rilascio richiede invece la corrispondenza effettiva tra testi, servizio e contratti. Il referente legale modifica esclusivamente contenuti legali e documentazione pertinente, non logiche applicative, provider o dati utente. Decisioni di prodotto nel [README compliance](README.md); invarianti tecnici in [AGENTS.md](../../AGENTS.md).

## Requisiti redazionali del prodotto definitivo

- Modalità ospite locale/offline; account online-only con una sola sessione applicativa per account (più schede dello stesso browser). Recupero dei salvataggi interrotti solo dopo verifica delle autorizzazioni; distinguere dati confermati e copie non ancora confermate. Non promettere il recupero di ogni dato, cancellazione a distanza delle copie autonome o cifratura end-to-end.
- Dichiarazione 18+, Termini e consenso esplicito salute distinti; consenso guest non trasferito automaticamente all'account. Non descrivere una verifica anagrafica forte se è prevista solo autodichiarazione.
- Revoca salute: sospensione fitness immediata sul dispositivo, cancellazione cloud avviata dopo comunicazione al server; ospite con cancellazione locale. Export facoltativo prima della revoca, identità account separata. Richiesta acquisita non equivale a cancellazione completata.
- Inattività: 12 mesi senza attività autenticata rilevata online, dalla creazione verificata se mai utilizzato, altrimenti ultimo uso osservato; niente email preventiva, ospiti esclusi. Non confondere policy e completamento di ogni ciclo di cancellazione. Vedere [retention](retention-schedule.md) per scadenze, marker, prove e valutazione giuridica.
- Solo statistiche aggregate native Cloudflare/Kinde; niente Web Analytics/RUM, tracking aggiuntivo, cookie statistici, profilazione commerciale, pubblicità personalizzata, vendita dati o addestramento IA da parte del gestore. Distinguere le finalità proprie dei fornitori dai trattamenti del gestore; non dedurre assenza di log dall'assenza di beacon.
- Servizio gratuito, maggiorenni, diario non medico, pubblico principalmente italiano senza geoblocchi; uso lecito indipendente dalla professione, senza promettere strumenti di gestione per conto di clienti o pazienti.
- Informazioni comprensibili su assistenza, perdita accidentale di dati anche già salvati, esportazioni in chiaro, interruzione e cessazione. Nessuna esclusione di responsabilità inderogabile.

## Completezza dell'informativa (art. 13 GDPR)

La presenza di un testo nel codice non prova liceità, attivazione o comportamento del servizio. Redigere ora sul modello definitivo; verificare i fatti materiali prima di pubblicare. L'integrazione dei documenti interni non è pubblicazione delle informative: mantenere separata la redazione candidata di HTML/React (e delle relative stringhe e regressioni testuali) finché il referente applicativo non abbia verificato il rinnovo non distruttivo e le versioni legali coerenti. Non cambiare logiche, versioni legali o consensi nell'incarico esclusivamente documentale.

| Contenuto richiesto, quando applicabile | Evidenza da chiudere |
|---|---|
| Identità e contatti del titolare, eventuale rappresentante/DPO | Persona fisica ed email dichiarate; verificare contatto adeguato, presidio, eventuale recapito ulteriore e DPO. |
| Finalità, base per ogni trattamento e interesse specifico ex art. 6(1)(f) | [Basi giuridiche](legal-basis-assessment.md), necessità contrattuale, consenso libero e specifico, LIA, distinzione guest/identità/fitness/sicurezza/statistiche. |
| Destinatari, trasferimenti extra SEE e garanzie | [Due diligence](vendor-dpa-due-diligence.md) e [registro fornitori](vendor-transfer-register.md): identificare garanzie specifiche e modalità per ottenerne copia. Citare Australia o SCC generiche non prova il meccanismo applicabile. |
| Durate o criteri per categoria | [Retention](retention-schedule.md): account, contenuti fitness, log, copie provider, ricevute, marker dopo revoca e corrispondenza; motivazioni e limiti. |
| Diritti, revoca, reclamo e modalità effettive | [Procedura diritti](data-subject-rights-procedure.md): accesso anche senza login, verifica proporzionata dell'identità, scadenze, opposizione distinta e gratuita salvo eccezioni legali. |
| Obbligatorietà del conferimento e decisioni automatizzate art. 22 | Conseguenze per singola funzione; valutazione della cancellazione deterministica per inattività e delle relative garanzie, anche senza profilazione. |
| Integrità/versioni e disponibilità del testo | Coppie HTML/React equivalenti e link accessibili prima dell'accettazione; versioni coerenti tra client e backend e rinnovo non distruttivo. |

## Separazione redazione e rilascio

1. Completare istruttoria normativa, contratti, registro dei trattamenti, retention, DPIA, screening DPO e procedure indispensabili nei documenti esistenti. Acquisire le risposte dei fornitori senza presumere esiti. Sottoporre solo decisioni effettive e lacune materiali al titolare/revisore.
2. Redigere insieme [Privacy HTML](../../public/privacy.html) / [Privacy React](../../src/pages/PrivacyPolicy.tsx), [Termini HTML](../../public/terms.html) / [Termini React](../../src/pages/TermsAndConditions.tsx) e testi di consenso. Mantenere una sola bozza; niente modifiche intermedie pubblicate.
3. Revisione critica finale e approvazione competente; definire i testi e le nuove versioni. Il referente applicativo implementa e verifica il rinnovo esplicito e non distruttivo secondo il [contratto consenso](../../.agents/rules/health-consent.md), coordinando client, Worker, manifest e test. Non pubblicare testi sostanzialmente nuovi con versioni già accettate; non incrementare versioni tecniche unilateralmente prima della disponibilità del rinnovo. Le prove originali, archivi, journal e chiavi restano preservati; nessuna revoca o erasure come requisito per rinnovare.
4. Prima della pubblicazione verificare HEAD, provider, pagine effettivamente servite, assenza di beacon, disponibilità e comportamento dei flussi dichiarati, età/consenso/diritti, revoca e inattività. Se una promessa non è vera, risolvere la divergenza con il referente competente; non pubblicare una variante descrittiva dello stato di sviluppo.
5. Gate exact-SHA, CodeQL, revisione competente, GO del proprietario, deployment e smoke sono evidenze distinte. La CI non dimostra conformità giuridica, runtime o autorizzazione alla pubblicazione.

**Prove storiche:** le ricognizioni del 1, 5 e 14 dicembre sono conservate nella [versione precedente di questa scheda](https://github.com/gernotfound/logbook/blob/36456c32e95c65c7d890f254f3056630ad852a2e/docs/compliance/public-notice-runtime-reconciliation.md), non sono istruzioni correnti né readback live. Stato e collaudi nel [piano unico #1063](https://github.com/gernotfound/logbook/issues/1063); non duplicarli.

**Fonti:** [GDPR artt. 5, 12–14, 21–22](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679), [Garante — informativa e doveri del titolare](https://www.garanteprivacy.it/home/docweb/-/docweb-display/docweb/8981258). Questa scheda non è un'attestazione di conformità o un'approvazione giuridica.
