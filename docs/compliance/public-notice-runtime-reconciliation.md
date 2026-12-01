# Riconciliazione tra informative pubbliche e runtime — handoff LEGAL-4 / T1

> **Bozza tecnica e redazionale interna, 1 dicembre 2026; non approvata legalmente.** Il repository osservato è `main` `fdf8dcf833c4ffd4ed6e633240b483800c3aeab7`; la PR T3 documentale non è pubblicata. I testi di questa scheda sono **proposte da verificare**, non informative pubblicate, nuove condizioni di prodotto o prove di attivazione Production. Prima di ogni modifica T1 deve rileggere il nuovo HEAD e il runtime dei provider.

## Problema dimostrato e fonti

Le coppie [Privacy statica](../../public/privacy.html) / [Privacy React](../../src/pages/PrivacyPolicy.tsx) e [Termini statici](../../public/terms.html) / [Termini React](../../src/pages/TermsAndConditions.tsx) sono coerenti nel raccontare un prodotto **completo**, ma il [contratto del repository](../../AGENTS.md) e il [quadro operativo](../operations/cloudflare-current-state.md) indicano il frontend pubblico ancora **identity-only** per l'account. Il codice dei componenti non prova quanto il sito sia raggiungibile o quali funzioni un utente reale possa effettivamente esercitare.

| Affermazione riscontrata nei testi | Evidenza contraria o mancante | Proposta da sottoporre a T1 e revisore legale |
|---|---|---|
| Privacy HTML: «i dati fitness supportati sono sincronizzati in forma cifrata»; React: «vengono sincronizzati» tramite Workers/D1 | Il percorso fitness Kinde/D1 è candidato e non esposto nel bootstrap pubblico autorizzato; D1 e binding presenti non provano consenso, ADK, sync o recupero. | Distinguere **funzioni disponibili ora** (identità Kinde e guest locale dove effettivamente verificato) da **funzioni fitness/cloud future**. Se si parla del futuro usare un tempo prospettico e dichiararne la non disponibilità; alla successiva apertura aggiornare entrambe le rappresentazioni con la funzionalità realmente collaudata. |
| Privacy HTML: «Cloudflare Web Analytics fornisce statistiche»; React: «è utilizzato» | [Regola telemetria](../../.agents/rules/telemetry-and-privacy.md): integrazione approvata ma futura, senza beacon automatico; readback precedente: `rum=manual`, `auto_install=false`, ruleset disabilitato. Non è stato eseguito qui un readback live del beacon o della dashboard. | Non descrivere Analytics come **attualmente utilizzato** senza prova browser/asset/provider; trattare separatamente i log tecnici obbligatori. Se abilitato in futuro, controllare dati/URL inviati e requisiti ePrivacy e riallineare prima il testo pubblico. |
| Privacy e Termini, HTML e React: «gli account cloud sono eliminati dopo 12 mesi» | La durata è **scelta di prodotto**, ma il cron Kinde/D1 e la cancellazione account completa non hanno prova di attivazione Production (CF-06). | Non dichiarare una cancellazione automatica già funzionante senza prova. Conservare nel dossier la scelta «12 mesi UTC di attività autenticata online, senza email», il rischio per chi usa solo offline e il necessario vaglio legale; concordare il testo al momento della reale attivazione. |
| Termini, HTML e React: revoca «da Impostazioni → Privacy» e cancellazione cloud al momento della revoca | Il flusso trusted Kinde/D1, rights-only e la UI fitness non sono ancora in esercizio nel confine pubblico identity-only. Il contratto Firebase legacy non ne certifica la parità. | Verificare che ogni pulsante e stato citato sia disponibile nella release destinata al pubblico; non trasformare una revoca `staged/pending` in prova di erasure e non confondere revoca sanitaria con eliminazione dell'identità. |
| Entrambe le informative: basi giuridiche, destinatari, dati salute, tempi di conservazione e trasferimenti | [Registro trattamenti](processing-record-template.md), [fornitori](vendor-transfer-register.md), [retention](retention-schedule.md) e [DPIA](dpia-screening-template.md) riportano basi/art. 9, DPA, copia dei provider e valutazioni **ancora da validare**. | Approvazione competente prima di dichiarazioni definitive: fornitori effettivi, scopo di ogni trattamento, cookie/ePrivacy, retention e condizioni dei diritti, distinte dall'accesso tecnico disponibile. |

## Bozze *non pubblicabili* di formulazione intermedia

Da usare soltanto per una revisione coordinata, **se** T1 conferma ancora il confine identity-only:

- **Funzioni cloud:** «Attualmente l'accesso con account è disponibile per registrazione e autenticazione. La sincronizzazione cloud dei dati fitness dell'account e le relative funzioni di consenso e cancellazione non sono ancora disponibili nel servizio pubblico. I dati della modalità ospite, se utilizzata, rimangono sul dispositivo.»
- **Statistiche:** «Il servizio può trattare metadati tecnici necessari all'erogazione e alla sicurezza tramite i suoi fornitori. L'eventuale attivazione di Cloudflare Web Analytics sarà descritta nell'informativa applicabile prima del suo utilizzo.»
- **Inattività:** «È prevista una regola di cancellazione dell'account dopo 12 mesi senza attività autenticata osservata online, anche per chi continui a usare l'app soltanto offline; la sua attivazione è subordinata a verifiche tecniche e legali. Attualmente non va considerata un processo automatico già operativo.»

Le formule potrebbero non essere idonee per la versione pubblica; il professionista deve valutarne completezza, esattezza, basi e compatibilità con il funzionamento reale. **Non introdurre formule di futuro che nascondano trattamenti già attivi.**

## Sequenza di integrazione che compete a T1

1. **Rileggere HEAD e provider** (Worker frontend e privati, pagina effettivamente servita, RUM, disponibilità account/guest, job e cron) senza usare Production come sandbox.
2. **Confermare le dichiarazioni vere per la release corrente** e far revisionare le nuove formulazioni. Non dedurre l'assenza di log o altri trattamenti dall'assenza di Web Analytics.
3. **Modificare insieme le coppie HTML/React Privacy e Termini**, senza cambiare unilateralmente il comportamento degli account o dei dati salute. Rileggere anche le pagine di accesso/consenso e i link `/privacy`, `/terms`, `/about`.
4. Se la modifica è materiale, **coordinare versione Privacy e/o Termini** da [`src/lib/legalVersions.ts`](../../src/lib/legalVersions.ts) ai boundary Worker `CONSENT_PRIVACY_VERSION`, fixture e test; verificare i casi di riaccettazione ed enforcement. Un bump della sola PWA non sostituisce la versione legale.
5. Ottenere **exact-SHA CI/CodeQL, revisione competente, GO del proprietario, deployment e smoke** come evidenze distinte. La PR documentale T3 non autorizza nessuna di queste azioni.

**Ownership:** LEGAL-4 e revisione contenuti [#824](https://github.com/gernotfound/logbook/issues/824); modifiche tecniche e coordinamento sul branch T1 [#1053](https://github.com/gernotfound/logbook/issues/1053); collaudo integrato [#1063](https://github.com/gernotfound/logbook/issues/1063). Non aprire un secondo programma di test o una PR concorrente sul codice di T1.

**Fonte normativa di trasparenza:** [GDPR, artt. 5(1)(a), 12–14](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX:32016R0679). Questa scheda non equivale a verifica giuridica, firma del titolare né osservazione diretta del sito.
