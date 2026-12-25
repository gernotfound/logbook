# Screening DPIA — TheLogBook

**Oggetto:** PWA personale di allenamento, nutrizione e misure corporee, con uso come ospite locale oppure account e sincronizzazione cifrata. Screening secondo l'art. 35 GDPR, svolto sul modello di servizio previsto; non equivale a valutazione di impatto completa né a certificazione di conformità.

**Data ricognizione:** 30 novembre 2026. **Evidenze:** [registro fornitori](vendor-transfer-register.md), [conservazione](retention-schedule.md), [consenso salute](health-consent-release-gate.md), [cifratura](../../.agents/rules/secure-storage.md), [cancellazione](../../.agents/rules/account-cf06-erasure.md). Configurazioni Kinde e Cloudflare lette direttamente dal provider; esecuzione end-to-end del servizio fitness pubblico non attestata.

## Contesto del trattamento

- **Interessati:** persone maggiorenni, principalmente residenti in Italia; nessun blocco geografico. Non è previsto l'uso da parte di minori; numeri, geografie e volumi del futuro servizio non sono ancora misurabili con evidenze di produzione fitness.
- **Categorie:** credenziali e identità, profilo e preferenze, allenamento, alimentazione, peso e altre misure. In base al contenuto, alcuni dati possono rivelare informazioni sulla salute (art. 9 GDPR).
- **Finalità:** registrazione volontaria di attività personali, consultazione, sincronizzazione, esportazione, recupero e protezione contro accessi e ripristini impropri. Il contratto di prodotto esclude pubblicità personalizzata, vendita dati, profilazione commerciale, addestramento IA e raccolta statistica aggiuntiva; solo aggregati nativi Cloudflare/Kinde. L'inattività automatica richiede la valutazione separata indicata sotto.
- **Architettura:** dispositivo con conservazione cifrata e journal durevole; ospite offline, account online con recupero delle interruzioni e sessione unica (senza rete solo la sessione di allenamento, con permesso locale a scadenza); Kinde per identità (tenant Europa–Irlanda confermato); Workers per front-end/API; due D1 in giurisdizione UE, dati fitness cifrati sul server, Recovery separata. Cifratura trusted con chiave cloud gestita server-side: **non dichiarare E2EE**. Google è accesso opzionale. Casella privacy Gmail consumer distinta da Google Sign-In.
- **Confine reale:** il cutover fitness v2 è registrato in #1063; non costituisce GO legale o accettazione del rischio residuo. Un test o una configurazione futura non è prova dell'esecuzione in produzione.

## Indicatori di rischio elevato

| Indicatore | Esito motivato |
|---|---|
| Dati particolari o altamente personali | **Presente.** Cronologia longitudinale di misure, alimentazione e allenamenti può rivelare salute e abitudini intime |
| Volume, scala, frequenza e durata | **Da definire sulla crescita effettiva.** Non attribuire automaticamente «larga scala» a una PWA individuale senza volumi; la persistenza longitudinale aumenta comunque l'impatto di una violazione |
| Monitoraggio sistematico o profilazione del gestore | **Non previsto come finalità.** L'utente registra le proprie informazioni; rivalutare se si aggiungono analisi del gestore, scoring o telemetria associabile all'utente |
| Decisioni automatizzate significative | **Da valutare** per la cancellazione deterministica per inattività: non è scoring, ma perdita di accesso/dati può essere significativa; documentare art. 22 e garanzie prima del GO |
| Soggetti vulnerabili | **Non previsti come target**; l'esclusione dei minori non elimina la sensibilità dei dati sulla salute |
| Incroci di dataset o nuovi usi | **Non previsti** brokerage, dataset terzi, advertising e modelli AI su dati dell'utente; modifiche richiedono nuovo screening |
| Infrastruttura e trasferimenti | **Da presidiare.** D1 UE non implica Worker, email, metadati e log solo UE. Kinde usa il tenant Irlanda e il mittente email predefinito, con AWS Australia dichiarata per tale funzione |
| Diritti e accessibilità del servizio | **Critico per il protocollo.** Consenso sanitario revocabile, offline/multi-device, cancellazione, backup e anti-resurrection devono funzionare anche con crash e richieste concorrenti |

## Scenari di danno e misure da dimostrare

1. **Divulgazione o correlazione di informazioni sulla salute:** isolamento per owner, crittografia locale/cloud, gestione distinta delle chiavi, TLS, minimizzazione dei log, assenza di plaintext nei Worker/storage, controllo di accessi e error path.
2. **Furto di sessione, replay o cambio proprietario:** rotazione/revoca, binding di sessione/epoch, protezione cross-account, fail-closed delle API e difese contro sincronizzazione di dati dell'owner precedente.
3. **Perdita di integrità offline o duplicazione multi-dispositivo:** journal locale durevole, ACK dimostrabili, idempotenza, lock/lease, gestione di offline, Safari/iOS, crash e recupero.
4. **Revoca del consenso o cancellazione incompleta:** stop ai trattamenti sanitari, purge locale owner-scoped, cancellazione cloud e Recovery anti-resurrection, verifica delle copie, Kinde rimosso per ultimo e niente successo apparente con esito ambiguo.
5. **Perdita della chiave cloud, backup invalido o restore da epoca precedente:** prove di custodia, ripristino indipendente delle chiavi e protezione da resurrezione; la cifratura non elimina il rischio di perdita definitiva.
6. **Fornitori e trasferimenti non adeguatamente governati:** DPA/ruoli, subprocessori, giurisdizioni, durate backup e log, eventuali trasferimenti extra SEE, autorizzazione minima e procedure d'incidente.
7. **Richieste privacy via email consumer:** esposizione di identità e contenuti al provider della casella; limitare informazioni richieste, accessi, conservazione e inoltri.

## Istruttoria dettagliata e distinzione dai criteri del Garante

La [bozza DPIA completa di matrice dei rischi](dpia-risk-assessment-draft.md) applica singolarmente i **nove criteri WP248 richiamati dal Garante** e documenta segnali, controevidenze, misure e prove mancanti. Non dedurre «assenza di rischio elevato» dalla mancata dimostrazione di larga scala o dall'assenza di profilazione. La presenza di più indizi e dei rischi su revoca, erasure e utenti offline giustifica **cautelativamente la preparazione** della DPIA, la cui conclusione giuridica compete al titolare/revisore. Fonti: [elenco Garante art. 35(4)](https://www.garanteprivacy.it/home/docweb/-/docweb-display/docweb/9058979) e [Garante DPIA](https://www.garanteprivacy.it/valutazione-d-impatto-della-protezione-dei-dati-dpia-).

## Esito dello screening

**Decisione cautelativa di progetto: predisporre una DPIA completa prima di rendere disponibili le funzioni fitness a utenti esterni.** L'esito è motivato dalla combinazione di cronologie sanitarie potenzialmente dettagliate, account/cloud, sincronizzazione multi-dispositivo e complessità di revoca/cancellazione. Non costituisce l'affermazione che ogni app di fitness sia automaticamente soggetta a DPIA obbligatoria: la qualificazione giuridica finale, la probabilità e gravità dei rischi residui e l'eventuale necessità di consultazione preventiva vanno decise sul trattamento effettivo.

La DPIA dovrà documentare necessità/proporzionalità, flussi e basi giuridiche, destinatari e paesi, minacce, misure già provate, probabilità/gravità prima e dopo le misure, interessati e responsabilità, trattamenti residui e decisione del titolare. **Il solo superamento di CI e CodeQL non convalida queste misure in produzione.**

**Elementi indispensabili per chiuderla:**
- prove funzionali di cifratura, custodia/recovery delle chiavi, consenso/revoca, logout, import/export, cancellazione e inattività 12 mesi, inclusi restore, crash, concorrenza, offline e dispositivi fuori controllo;
- DPA/trasferimenti per Kinde e Cloudflare, retention effettiva delle copie, trattamento Kinde email AWS Australia, log/metadata Workers e idoneità della casella Gmail consumer;
- piano di incident response e gestione accessi, verifica backup/restore e attivazione dei servizi effettivamente destinati al pubblico;
- valutazione delle condizioni reali alla data del GO e validazione giuridica professionale come richiesto dal titolare.

**Riesame:** prima del GO fitness e dopo modifiche sostanziali di finalità, tipi di dati, scala, categorie di interessati, provider/regioni, analisi automatizzate, telemetry, trasferimenti o incidenti rilevanti. La decisione finale spetta al titolare, sulla base della DPIA e della revisione professionale.

**Riferimenti ufficiali:** [GDPR art. 35 (EUR-Lex)](https://eur-lex.europa.eu/eli/reg/2016/679/oj), [Garante — valutazione d'impatto](https://www.garanteprivacy.it/valutazione-d-impatto-della-protezione-dei-dati-dpia-), [EDPB — panoramica e orientamenti DPIA](https://www.edpb.europa.eu/topics/accountability-and-compliance-tools/data-protection-impact-assessment_en).
