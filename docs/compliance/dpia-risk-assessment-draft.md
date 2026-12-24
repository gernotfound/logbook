# DPIA — valutazione del rischio del prodotto definitivo

> **Bozza preparatoria ai sensi dell'art. 35(7) GDPR; NON una DPIA approvata o conclusa.** Ricognizione iniziale 1 dicembre 2026; approfondimento 15–16 dicembre sul modello definitivo e sulle prove documentali, senza dipendenza da un branch applicativo specifico. Nessun dato di utenti, test Production o decisione formale del titolare è inserito. La [scheda di screening](dpia-screening-template.md) è distinta da questa valutazione di progetto.

## 1. Oggetto, soggetti, limiti (art. 35(7)(a))

- **Titolare proposto**: persona fisica che eroga la PWA a terzi, ruolo ancora da convalidare nel [documento sui ruoli](controller-role-decision.md). Solo maggiorenni per autodichiarazione separata; scala reale non osservata per fitness esterno.
- **Modello definitivo**: account online (senza rete solo la sessione di allenamento), sessione unica (più schede dello stesso browser), recupero dei salvataggi interrotti sotto autorizzazione corrente, guest offline, D1 applicativa/Recovery separate. Le evidenze tecniche e il cutover sono registrati in #1063 e non equivalgono ad approvazione DPIA; le misure effettive vanno verificate prima della pubblicazione.
- **Dati**: email/sessione/identificativi, IP e log infrastrutturali, dichiarazione 18+, allenamento, nutrizione, misure e note che possono rivelare salute, journal/ACK, marker consenso, ricevute, log, export in chiaro e richieste inviate alla casella Gmail consumer.
- **Flussi progettati**: (1) dispositivo/guest locale; (2) account → Kinde/Google opzionale; (3) dispositivo cifrato → Worker API → D1 app/Recovery separate; (4) scelta/revoca → Worker trusted → job e prove terminali; (5) backup esportato dall'interessato; (6) metadata/log/copie provider; (7) esercizio diritti → casella privacy.
- **Confini**: dati fitness ciphertext sul server, ma gestione trusted delle chiavi server-side; **non chiamare E2EE**. Nessun accesso dedicato coach/palestra o condivisione cross-owner; nessuna esclusione per professione. Eventuale trattamento di dati altrui richiede valutazione art. 6/9/14/28 e non eredita il consenso dell'owner. Solo statistiche native aggregate, no beacon o profilazione. D1 EU non garantisce localizzazione di edge, OAuth, email, log o supporto tecnico.
- **Fornitori**: [registro](vendor-transfer-register.md) e [due diligence](vendor-dpa-due-diligence.md), documenti contrattuali tenant-specific **non tutti acquisiti**.

## 2. Screening concreto del rischio elevato (art. 35(1), criteri WP248 / Garante)

I criteri sono **indizi**, non un punteggio numerico che da solo sostituisce la valutazione del contesto o l'elenco dell'Autorità italiana. Il Garante indica che la concomitanza di **due o più** criteri è indice di rischio elevato; l'art. 35(1) può applicarsi anche indipendentemente da un conteggio meccanico.

| Criterio | Evidenza sul progetto e controevidenza | Esito dell'istruttoria |
|---|---|---|
| 1. Valutazione / scoring / previsione | Tracciamento personale, ma nessun scoring del gestore o decisione profilante dichiarata | **Non previsto nel contratto attuale**, verificare codice finale |
| 2. Decisioni automatizzate significative | Erasure automatica per inattività configurata in Production (readback 16/12): può **produrre perdita di accesso e dati**; la qualificazione giuridica dell'effetto non è determinata dalla finalità tecnica | **Da approfondire:** qualificazione e impatto del processo di cancellazione, senza assimilarlo automaticamente all'art. 22 |
| 3. Monitoraggio sistematico degli interessati | Dati immessi dall'utente, non telemetria di comportamento del gestore; login, sicurezza e statistiche native aggregate sono flussi separati; nessun Web Analytics/RUM previsto | **Da verificare** livello di osservazione/identificabilità effettivo |
| 4. Dati sensibili / molto personali | Cronologie salute, dolore, sonno, misure corporee e inferenze possibili | **Presente** |
| 5. Larga scala | Nessuna misura affidabile del numero di interessati fitness esterni, scala geografica/durata/volume; scenari 100/500/1.000 non sono utenti osservati | **Non dimostrato**; rivalutare prima del GO e alla crescita |
| 6. Matching/combination di dataset | Dati personali di fitness/nutrizione/misure integrati nello stesso archivio; non risultano data brokerage o dataset terzi | **Possibile / da motivare** se la correlazione interna crea nuovi rischi |
| 7. Soggetti vulnerabili | Utenti teoricamente adulti; autodichiarazione non è identificazione forte; i dati relativi alla salute aumentano vulnerabilità contestuale | **Da valutare**, non marcare assenza certa |
| 8. Tecnologia/soluzione innovativa | Guest offline, account online-only con recupero degli intenti durevoli e multi-device, chiavi/cloud e recovery distribuito; innovazione giuridicamente rilevante non automaticamente dimostrata | **Da valutare** con misure e alternative |
| 9. Ostacolo a diritto/contratto/servizio | Revoca blocca fitness, cancellazione per inattività senza email, dispositivi sempre offline e potenziale perdita irreversibile | **Potenzialmente presente**, richiede esame delle garanzie e conseguenze |

**Esito precauzionale:** **redigere e validare DPIA completa prima del GO fitness esterno**; non dichiararne l'obbligatorietà giuridica già accertata per ogni configurazione. Se dopo misure idonee resta rischio elevato residuo, il titolare deve procedere alla consultazione preventiva ai sensi dell'art. 36 prima del trattamento interessato.

## 3. Necessità e proporzionalità (art. 35(7)(b))

| Domanda | Elemento da produrre e criterio di verifica |
|---|---|
| Le finalità sono determinate e lecite? | [Istruttoria basi](legal-basis-assessment.md) approvata per account, fitness, sicurezza, marker, analytics e diritti; nessuna base unica per tutto. |
| Si minimizzano i dati e i destinatari? | Inventario dei campi D1/Kinde/URL/Worker/log; scope Google; niente salute plaintext nei log; nessuna funzione di accesso di terzi. |
| Gli interessati comprendono e controllano il trattamento? | Informative vere per il runtime, 18+ e consenso sanitario separati, diritti e revoca verificati; nessun consenso guest trasferito all'account. |
| È necessario il cloud? | Motivare quali trattamenti riguardano il solo account e quali possono restare locali; non imporre per analogia cloud ai guest. |
| Cosa rimane dopo revoca/erasure? | Minimizzazione e condizione giuridica per proof/epoch/deny, TTL distinti, backup Time Travel, dispositivo offline e copie esportate. |
| Quali fornitori/regioni sono necessari? | DPA, servizi/paesi/subprocessori e trasferimenti per Kinde/AWS email, Cloudflare Workers/D1, Google OAuth e Gmail consumer. |
| Quali alternative riducono il danno? | Valutare protezioni su sessioni, chiavi e backup, trattenimento minimo, non usare D1 Production per prove distruttive e possibilità di risposta diritti senza diffondere plaintext in email. |

## 4. Scenari di danno e misure (art. 35(7)(c)-(d))

**Non attribuire probabilità, gravità o rischio residuo con numeri arbitrari.** `P`, `G` e `R` devono essere valutati **prima e dopo** le misure con criterio omogeneo, contesto d'uso e prove concrete. Le righe seguenti identificano minacce realistiche, non vulnerabilità già dimostrate.

| ID / scenario | Danno per l'interessato | Misura richiesta / owner tecnico | Evidenza necessaria per rivalutare P/G/R |
|---|---|---|---|
| D1 — Accesso tra proprietari o errore Auth/epoch | Rivelazione di salute, furto identità | Autorizzazione trusted owner-scoped, session fencing, CSRF, denies fail-closed; CF-03/05 | Test cross-owner, token scaduti, owner A→B→A, log e runtime |
| D2 — Esposizione o perdita della chiave cloud | Decifratura o indisponibilità definitiva di intere cronologie | KEK in custodia indipendente, versioning, recovery affidabile, nessuna E2EE promessa; CF-05/08 | Preflight KEK, cold-restore autorizzato, segreti mai in issue o export |
| D3 — Lost ACK, crash, offline e multitab | Dati persi/duplicati o journal altrui | Journal durevole prima della rete, ACK reali, lock, isolamento device; CF-04/09 | Prove di failure/ripresa, Safari/iOS, dati sintetici e multi-device |
| D10 — Sessione di allenamento dell’account aperta senza rete | Chi usa il browser sbloccato vede schede, storico e dati della seduta; revoca o uscita da un altro dispositivo non ancora note | Permesso locale legato a sessione, consenso e scadenza, solo per la seduta; cancellato su rifiuto del server, uscita, revoca o purge locale; archivio cifrato | Prove di scadenza, revoca, cambio sessione e riavvio senza rete; iPhone reale |
| D4 — Revoca sanitaria fallita o replay dopo erasure | Trattamento senza consenso, ripristino di dati eliminati | Marker staged/pending e conferma trusted; D1 app+Recovery anti-resurrection, lease e receipt; CF-05/08 | Intento, offline, ACK perso, rollback e prova terminale |
| D5 — Cancellazione account erronea per inattività | Perdita irreversibile di contenuti in caso di attività non osservata, copie precedenti offline o errore di selezione | Clock UTC, prova di attività online valida, fence e revisione della decisione 12 mesi; CF-06 | Verifica data iniziale, consultazione online, multi-device, anomalie clock, job e richiesta di accesso prima della scadenza |
| D6 — Log/analytics/email e trasferimenti | Correlazione sensibile, accesso terzi non necessario | Minimo IP/URL/log, no beacon non revisionato, DPA/transfer, casella diritti sicura; CF-07/LEGAL-3 | Provider/tenant, RUM, flussi reali e contratti |
| D7 — Copie obsolete, perdita/corruzione del database o incidente provider | Reintroduzione di dati cancellati, perdita di tracciabilità o indisponibilità definitiva | Rollback storico non supportato (PO 06/12/2026), salvo il ripristino d’emergenza (PO 23/12/2026), Recovery separata e anti-resurrection, custodia/rotazione chiavi, disponibilità e recuperabilità essenziale; CF-08 | Readback app+Recovery, prove di fail-closed e recuperabilità effettiva, valutazione art. 32, RPO/RTO e rischio residuo; nessuna accettazione implicita |
| D8 — Richiesta diritti gestita male | Divulgazione a terzo, diniego o mancato rispetto termini | Presidio canale, identità proporzionata, case file minimizzato, risposta sicura; LEGAL-5 | Procedura organizzativa operativa, evidenza risposte e retention |
| D9 — Incidente provider non rilevato | Ritardo di contenimento/notifica, esposizione prolungata | IAM/MFA e runbook art. 33/34, responsabilità e contatti provider; LEGAL-3/5 | Presidio incidenti, prove delle notifiche e test tabletop non distruttivo |

### Gravità potenziale e criteri di valutazione residua

Metodo qualitativo proposto: gravità moderata = disagio o danno reversibile circoscritto; grave = perdita significativa di controllo, indisponibilità o divulgazione personale; molto grave = esposizione di cronologie sanitarie, danno irreversibile o discriminazione plausibile. Probabilità da motivare con esposizione, frequenza, accessi, scala, incidenti, ripetibilità e prove delle misure; non inferire una probabilità bassa dal solo uso della cifratura. Un'incertezza materiale non equivale a rischio basso.

| Scenario | Gravità potenziale prima delle misure | Condizione per stimare il rischio residuo |
|---|---|---|
| D1 accesso tra proprietari | Molto grave | Isolamento osservato in tutti gli ingressi, compresi cambio sessione e risposte tardive. |
| D2 chiavi | Molto grave | Prova di protezione, custodia, recuperabilità e distruzione autorizzata. |
| D3 salvataggi interrotti | Grave; molto grave per perdita irreversibile estesa | Continuità dei dati autorizzati e failure/recovery reali, compresi dispositivi diversi. |
| D4 revoca e ripristino indebito | Molto grave | Blocco immediato, erasure verificata, minimizzazione e base per prove residue; verificare anche backup. |
| D5 inattività | Grave; molto grave se perdita irreversibile di archivio esteso | Accuratezza della decisione e garanzie giuridiche art. 22 ove applicabile, inclusa contestazione. |
| D6 metadati, trasferimenti e posta | Grave; molto grave se correlabili alla salute | DPA, ruolo, paesi, minimizzazione e retention effettivi; valutazione del canale email. |
| D7 perdita e ripristino | Molto grave | Recovery verificato senza ripristinare dati eliminati; capacità di ripresa e limiti espliciti. |
| D8 diritti | Grave; molto grave in caso di consegna di dati salute alla persona sbagliata | Identificazione proporzionata, canale adeguato, esercitazione e rispetto scadenze. |
| D9 incidenti | Grave o molto grave secondo dati/esposizione | Presidio delle notifiche, capacità di contenimento e procedura provata. |

La gravità indicata è una valutazione prudenziale delle conseguenze plausibili, non una vulnerabilità accertata. Per la probabilità distinguere: *bassa* solo se misure pertinenti dimostrate rendono lo scenario poco plausibile nel contesto d'uso; *significativa* se esiste un percorso credibile di guasto/esposizione non sufficientemente controllato; *alta* se il percorso è ricorrente o facilmente attivabile; *non determinabile* se mancano elementi materiali. La combinazione con la gravità richiede motivazione, non un punteggio aritmetico. Anche una probabilità bassa con conseguenze molto gravi può essere inaccettabile. Non attribuire credito a misure solo previste: descrivere quelle esistenti, provate e ancora necessarie separatamente, prima e dopo l'intervento.

**Priorità prima del GO:** D1–D5 e D7 richiedono le prove tecniche del candidato e del runtime già previste; D6 richiede anche contratti e misure dei fornitori. In D5/D8 è individuato un requisito specifico: l'enqueue inattività non consulta una richiesta di accesso ricevuta via email; verificare il [percorso concorrente](data-subject-rights-procedure.md#richiesta-di-accesso-contemporanea-a-scadenza-o-cancellazione). Per D8–D9 la procedura scritta e la simulazione documentale non compensano l'assenza di un presidio, di un canale sicuro verificato o di una prova operativa. Questi sono gate materiali non soddisfatti, non incidenti osservati. Per tutti gli scenari probabilità e rischio residuo restano non conclusi dove mancano prove; l'incertezza giustifica il NO-GO precauzionale ma non è da sola una conclusione giuridica di rischio elevato residuo. La DPIA non è approvata. Se la valutazione conclude per rischio elevato residuo non mitigabile, la consultazione preventiva art. 36 è necessaria prima del trattamento interessato, non sostituibile da un semplice GO.

## 5. Evidenze, decisione e riesame

- [ ] Documentare descrizione sistematica dei dati e dei flussi effettivi, incluse finalità, responsabili, eventuali portatori di interesse e diritto applicabile.
- [ ] Valutare, ove appropriato ai sensi dell'art. 35(9), il punto di vista degli interessati o dei loro rappresentanti; motivare modalità o non applicabilità. Non inventare consultazioni o utenti né utilizzare dati reali per questo scopo senza mandato.
- [ ] Approvare con professionista [basi/consenso](legal-basis-assessment.md), [retention](retention-schedule.md), [ruoli](controller-role-decision.md), DPA/trasferimenti e procedura diritti.
- [ ] Acquisire le prove di ogni misura tecnica dai [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti), senza prove distruttive su Production non autorizzate.
- [ ] Valutare rischi iniziali/residui e misure ulteriori, decidere se la DPIA è obbligatoria sul trattamento concreto, motivare la scelta e valutare art. 36 se resta rischio elevato.
- [ ] Registrare: titolare `[RESPONSABILE]`, professionista `[NOME/RUOLO]`, data `[UTC]`, SHA/release e provider `[EVIDENZE]`, decisione `[GO/NO-GO]` e successiva data/evento di riesame. **Nessuna approvazione o GO acquisito.**

**Fonti ufficiali:** [GDPR artt. 25, 32, 35–36](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679), [Garante elenco e criteri WP248](https://www.garanteprivacy.it/home/docweb/-/docweb-display/docweb/9058979), [Garante valutazione impatto](https://www.garanteprivacy.it/valutazione-d-impatto-della-protezione-dei-dati-dpia-), [EDPB art. 25 privacy by design](https://www.edpb.europa.eu/documents/guideline/guidelines-42019-on-article-25-data-protection-by-design-and-by-default_it).
