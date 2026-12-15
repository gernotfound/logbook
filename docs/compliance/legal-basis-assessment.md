# Basi giuridiche e libertà del consenso — istruttoria T3 / LEGAL-1

> **Bozza di valutazione, non un parere né una scelta di basi giuridiche definitive.** Ricognizione 1 dicembre 2026, baseline GitHub `main` `fdf8dcf833c4ffd4ed6e633240b483800c3aeab7`. Il cutover fitness v2 è avvenuto secondo le evidenze storiche in #1063; account online-only e sessione unica sono il contratto corrente. Il rilascio tecnico non equivale a GO legale per utenti esterni. Prima di firmare, aggiornare fatti e provider sullo SHA/release e sulla configurazione live. Nessuna frase di questa scheda autorizza una diversa forma di consenso o l'uso dei dati salute.

## Metodo di selezione e questioni trasversali

1. Definire **finalità specifica, dataset minimo, soggetti che ricevono i dati, durata e diritti**. Ogni finalità richiede una base art. 6; i dati che rivelano salute richiedono **anche** una condizione art. 9(2). Non trasformare il consenso art. 9 in una base art. 6 implicita.
2. **Art. 6(1)(b)**: motivare perché ciascun elemento è *oggettivamente necessario* per fornire il servizio richiesto, non semplicemente presente nei Termini o tecnicamente comodo. Funzioni accessorie e statistiche facoltative non ereditano automaticamente questa base.
3. **Art. 6(1)(c)**: citare per iscritto l'obbligo giuridico UE/italiano effettivamente applicabile. Non qualificare ogni ricevuta, ogni log o ogni backup come «obbligo legale» senza norma e necessità specifiche.
4. **Art. 6(1)(f)**: identificare l'interesse legittimo concreto, verificarne liceità, necessità e bilanciamento rispetto a diritti, aspettative e vulnerabilità, valutando alternative meno invasive. Una LIA non autorizza il trattamento di categorie particolari senza autonoma condizione art. 9. Applicare le [Linee guida EDPB 1/2024, v2 del 10/11/2026](https://www.edpb.europa.eu/documents/guideline/guidelines-12024-on-processing-of-personal-data-based-on-article-61f-gdpr_en).
5. **Art. 6(1)(a) / art. 9(2)(a)**: se si sceglie il consenso, provare che sia informato, specifico, esplicito ove richiesto, dimostrabile, separato e revocabile, e che il diniego non comporti conseguenze sproporzionate. Non inventare un consenso unico cumulativo per Termini, maggiore età, salute e analytics.
6. Valutare caso per caso il **guest locale**: non assumere automaticamente che qualsiasi dato conservato su un dispositivo sia trattato sul server o sia soggetto a un'identica finalità del gestore. La visita al sito produce comunque metadati di rete distinti.
7. Prima di usare contenuti o motivazioni nei testi pubblici, sottoporre la matrice al titolare e a un professionista e coordinare con il referente tecnico incaricato le versioni Privacy/Termini frontend/Worker e l'effettivo enforcement della scelta.

## Matrice delle ipotesi da vagliare — non basi approvate

| Finalità / flusso | Art. 6 **da confermare** | Art. 9 da valutare | Condizione decisiva, controevidenza e prova mancante |
|---|---|---|---|
| Pagine pubbliche e risposta HTTP essenziale | Necessità strettamente tecnica del servizio richiesto: esaminare art. 6(1)(b) o, per sicurezza separata, (f) | Normalmente no, ma verificare URL/referrer e contenuti accidentali | Documentare IP, cookie, caching, log, necessità effettiva e durata; la sola visita non implica accettazione Termini. |
| Registrazione Kinde email/password, verifica, reset, login | (b) candidato per accesso richiesto | Nessuna per l'identità ordinaria, salvo dati inattesi da minimizzare | Verificare attributi minimi, informazioni obbligatorie e ruoli Kinde; sicurezza/accessi del provider sono finalità distinte. |
| Google Sign-In facoltativo | (b) per scelta tecnica opzionale nell'accesso, da motivare | Di regola no per attributi essenziali, salvo scope anomali | Documentare esattamente claim/scope richiesti e trattamenti Google; non dedurre autorizzazione a Gmail/Drive. |
| Sessioni, antifrode, rate limiting e log | (b) solo per il minimo necessario al login; (f) candidato per tutela del servizio previa LIA; (c) solo con norma specifica | Verificare informazioni salute deducibili da URL/eventi | Documentare interesse, dati, conservazione, destinatari, incidenti e alternative più minimizzate. |
| Dichiarazione 18+ e versioni Termini | (b)/(f) candidati da motivare in relazione all'accesso e all'accountability | No per sola dichiarazione di maggiore età | Nessun documento o data di nascita raccolti sistematicamente; autodichiarazione non verifica anagrafica forte. |
| Allenamento, nutrizione, misure, sonno e dolore dell'account | (b) candidato per le funzioni strettamente richieste; valutare se (a) sia necessario per trattamenti non essenziali | **9(2)(a) esplicito** quale ipotesi di progetto da verificare su libertà e revoca | La salute può essere dedotta anche dalle cronologie e dai metadati; verificare se mancanza di modalità ridotta e cancellazione conseguente alla revoca siano lecite e proporzionate. |
| Consenso guest e archivio solo-device | Qualifica del trattamento e del ruolo del gestore **da accertare**, senza presumere replica cloud | Eventuali dati salute nel vault locale, relazione art. 9 da definire | Nessun trasferimento automatico di dati/consenso guest a Kinde; verificare che la UI pubblica sia realmente disponibile. |
| Replica, ACK, journal e recupero | (b) se realmente indispensabili alle funzioni richieste; (f) solo per sicurezza distinta e LIA | Può rivelare salute anche senza plaintext | Prove di owner, epoch, anti-replay, minimizzazione dei marker, necessità e termini distinti dal payload. |
| Revoca, prova consenso, deny/Recovery e ricevute di cancellazione | (c) solo quando è identificato uno specifico obbligo; (f) possibile per difesa da replay/contestazioni, previa LIA | **Rischio art. 9 residuo** se i marker indicano un rapporto sanitario; esaminare condizione idonea anche dopo revoca | Non conservare automaticamente tutti i metadata «per sicurezza»: ridurre campi, identificabilità, destinatari e durata alla necessità dimostrata. |
| Cancellazione per inattività 12 mesi | (b) o (f) secondo giustificazione concreta; non assumere (c) | Possibile inferenza su uso fitness nei marker | La soglia è **decisione di prodotto**, non imposta dal GDPR, e il job Kinde/D1 non è provato attivo; verificare il rischio di cancellazione per errore, la trasparenza senza email preventiva e l'effettivo funzionamento online-only. |
| Richieste diritti / incidenti / corrispondenza privacy | (c) ove il GDPR impone risposta/registrazione; per contenzioso eventuale ulteriore base valutata | Possibile ricezione incidentale di dati salute | Casella consumer Gmail senza DPA; minimizzare allegati e contenuti; retention e accessi da approvare. |
| Statistiche native Cloudflare/Kinde | Art. 6(1)(f) candidato per i trattamenti personali sottostanti imputabili al gestore; soli aggregati nel pannello | Nessuna salute, nessun incrocio con diario o account individuale | No Web Analytics/RUM, tracciamento client o cookie statistici (PO 15/12). Verificare dati sottostanti, scopi/ruoli, accessi e retention dei provider; consultazione di aggregati non equivale a liceità automatica della raccolta |

## LIA — verifica ripetibile per ogni riga con art. 6(1)(f)

Compilare **prima** dell'eventuale attivazione; non basta una conclusione «legittimo interesse» generica.

| Passaggio | Verifica richiesta e prova |
|---|---|
| 1. Interesse specifico | Quale rischio reale si mitiga? Chi ne beneficia? È lecito, definito e attuale? `[FINALITÀ / EVIDENZA]` |
| 2. Necessità | Il trattamento selezionato serve allo scopo? Riduzione di IP, retention, campo, precisione, accesso o alternativa locale consentono lo stesso risultato? `[ALTERNATIVE / MOTIVAZIONE]` |
| 3. Bilanciamento | Cosa si aspetta l'interessato? Salute, rischio di correlazione, minori esclusi mediante sola autodichiarazione, danni da esposizione, frequenza/scala, controllo effettivo sui dati? `[RISCHI / GARANZIE]` |
| 4. Salvaguardie e trasparenza | Restrizioni IAM, cifratura, scadenze, opzione di opposizione art. 21, documentazione del trattamento e informativa. `[PROVA TECNICA / TESTO]` |
| 5. Conclusione del titolare | `[INTERESSE VALIDO / NON SUFFICIENTE / DA APPROFONDIRE]`, data, revisore, norma e ragioni. **Nessuna approvazione oggi registrata.** |

**Aggiornamenti legali:** preservare le prove di consenso e non richiedere la revoca o la cancellazione dei dati per accettare nuove versioni; [contratto consenso](../../.agents/rules/health-consent.md).

## Problema del consenso sanitario da sottoporre espressamente al revisore

La scelta di prodotto prevede una **sola esperienza fitness**, senza versione ridotta dopo il rifiuto/revoca del consenso sanitario; il backup è facoltativo *prima* della revoca e l'account Kinde resta. Questa è una specifica UX, **non** prova che l'art. 7 sia soddisfatto. Valutare se il trattamento dei dati sanitari sia strettamente necessario per le funzioni richieste e se il consenso esplicito sia effettivamente libero; esaminare alternative realistiche, possibilità di accedere alla sola identità, conseguenze della revoca, proporzionalità dell'erasure e trasparenza. Non inventare soluzioni UX o basi giuridiche in assenza di valutazione competente. L'assenza di un PIN aggiuntivo non altera questa analisi.

Per informazioni eventualmente riferite a terzi, il solo consenso dell'owner non è consenso di quegli interessati. Valutare qualificazione dei ruoli, informazione art. 14, art. 6 e, per la salute, art. 9; non dichiarare supporto a trattamenti professionali per conto terzi senza garanzie art. 28 e verifica competente.

Per le **prove residue dopo revoca** il revisore deve considerare separatamente base art. 6 e condizione art. 9, minimizzazione e i limiti anti-resurrection: eliminare marker troppo presto potrebbe consentire il ripristino illecito, conservarli indefinitamente potrebbe violare minimizzazione. Nessuna soglia è qui dichiarata giuridicamente approvata.

## Validazione richiesta

- [ ] Titolare e professionista qualificano trattamento guest e ruolo per ogni flusso.
- [ ] Art. 6 selezionata e motivata per finalità, con riferimento alla singola necessità o norma; LIA firmata per tutte le righe (f).
- [ ] Condizione art. 9 e libertà del consenso salute verificate, inclusa conservazione residua dopo revoca e nessuna modalità fitness ridotta.
- [ ] Revisione di informative, Termini e possibilità di esercitare diritti; prove delle versioni e delle accettazioni tecniche coordinate con il referente tecnico incaricato.
- [ ] Esito `[DATA, PERSONA, VERSIONE, MOTIVAZIONE]` collegato al [registro Art. 30](processing-record-template.md), alla [DPIA](dpia-risk-assessment-draft.md) e alla [retention](retention-schedule.md).

**Fonti ufficiali:** [GDPR artt. 5–9](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679), [Commissione europea sulle basi giuridiche](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/legal-grounds-processing-data_en), [EDPB consenso 05/2020](https://www.edpb.europa.eu/documents/guideline/guidelines-052020-on-consent-under-regulation-2016679_it), [EDPB interesse legittimo 1/2024 v2 (10/11/2026)](https://www.edpb.europa.eu/documents/guideline/guidelines-12024-on-processing-of-personal-data-based-on-article-61f-gdpr_en).
