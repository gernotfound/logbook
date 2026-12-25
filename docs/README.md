# TheLogBook — indice documentazione

Questo file è la **mappa dei documenti**; non è un contratto di esecuzione né una prova dello stato Production. I contratti operativi hanno un solo punto di ingresso in AGENTS; le guide sotto non ne ampliano il mandato.

## Inventario e responsabilità delle fonti

L'inventario va ricavato dall'albero GitHub di `main` a ogni audit, includendo i documenti fuori da `docs/`. Questa mappa collega le **famiglie di fonti**, non è un censimento statico di tutti i filename; la ricerca di riferimenti deve includere anche file non indicizzati.

| Famiglia | Dove iniziare | Ruolo e limite |
|---|---|---|
| Istruzioni e contratti normativi | [`AGENTS.md`](../AGENTS.md), [`.agents/rules/`](../.agents/rules/account-lifecycle.md) tramite la mappa in AGENTS | Processo e invarianti, non prove di implementazione |
| Pagine e funzioni dell'app | [mappa dell'app](product/app-map.md) | Funzioni volute dal PO; cambiano solo con il suo sì |
| Architettura e operazioni | [ADR](architecture/cloudflare-provider-seams.md), [guida corrente](operations/current-guide.md), [registro dei servizi](operations/external-services-register.md) | Decisioni tecniche vs checkpoint datati; il provider live resta indipendente |
| Contratti dei Worker e dei prototipi | [API privata](../cloudflare/api/README.md), [job CF-06](../cloudflare/jobs/README.md), [banco CF-00](../cloudflare/cf00/README.md) | Specifiche del candidato e test, non permessi di esercizio |
| Compliance e testi pubblici | [indice completo del dossier](compliance/README.md), [confronto informative/runtime](compliance/public-notice-runtime-reconciliation.md) | Bozze e decisioni da approvare; pagine pubbliche verificate nel codice e runtime |
| Test, PR, issue e automazioni | [indice test](../tests/README.md), [template PR](../.github/pull_request_template.md), [template issue](../.github/ISSUE_TEMPLATE/ai-ready.md) | Contratti di prova e stato GitHub, non dimostrazione di deploy |
| Manifesti eseguibili | `package.json`, `package-lock.json`, `.github/workflows/`, `cloudflare/**/wrangler*.jsonc`, [inventario D1](operations/cloudflare-d1-data-inventory.json) | Fonte tecnica di versioni, comandi e configurazione dichiarata; verificare il provider per il live |

## Gerarchia e uso corretto

1. **Istruzioni per agenti:** [`AGENTS.md`](../AGENTS.md) è il file comandante e contiene la mappa dei [contratti specialistici](../.agents/rules/), da aprire esplicitamente secondo il task. I sottofile specializzano, senza contraddire o ampliare il mandato.
2. **Implementazione:** codice, tipi, test e workflow al vero HEAD GitHub di `main` definiscono il comportamento verificabile; indagare divergenze con le istruzioni, non ignorarle.
3. **Provider esterni:** verificare lo stato live presso il servizio competente. Non recuperare la cronologia dei sistemi precedenti nei task ordinari.
4. **Questa cartella:** contiene decisioni di prodotto, guide, registri e documenti legali incompleti. Le etichette qui descrivono *lo stato del documento*, non certificano runtime, privacy o conformità legale.

Leggere **solo ciò che riguarda il task**; per cambi trasversali consultare tutti i riferimenti pertinenti. Una **PROPOSTA NON IMPLEMENTATA** non diventa un requisito corrente; un **template** non è approvato né firmato.

## Contratti e guide: quale fonte usare

La selezione completa dei contratti resta in [AGENTS](../AGENTS.md). Qui si indicano solo le relazioni fra guida e fonte normativa.

| Guida o attività | Contratto normativo |
|---|---|
| Archivio device e chiave cloud | [Archivio e cifratura](../.agents/rules/secure-storage.md) |
| Workout, editor e copie indipendenti | [Bozze e stato device](../.agents/rules/device-drafts.md) |
| Backup, import e CSV | [Portabilità](../.agents/rules/backup-and-portability.md) |
| Consenso, diritti e cancellazione soli dati | [Consenso salute](../.agents/rules/health-consent.md) |
| Gestione errori client e assenza di monitoraggio esterno | [Telemetria e privacy](../.agents/rules/telemetry-and-privacy.md) |
| CI e collaudi | [Verifica CI](../.agents/rules/ci-verification.md) |
| UI, temi, installazione e aggiornamento PWA | [Design system](../.agents/rules/design-system.md) e [Storage/reload](../.agents/rules/storage-and-sync.md) |

## Architettura

| Documento | Stato | Per quale attività |
|---|---|---|
| [Archivio locale cifrato](architecture/secure-local-archive-design.md) | Specifica approvata e rilasciata; smoke reali separati | Cifratura, migrazione, recovery, modello di minaccia |
| [ADR-1: identità stabile Kinde](architecture/kinde-owner-identity.md) | Decisione adottata nel percorso pubblico v2; collaudo residuo | UID per owner, sessioni, cifratura e cancellazione account |
| [ADR-2: confini di fiducia Cloudflare](architecture/cloudflare-trust-boundaries.md) | Matrice dei confini correnti; accettazione runtime parziale | Autorizzazioni Worker/SQL, crypto, recovery e minacce |
| [ADR-3: contratti e compatibilità Cloudflare](architecture/cloudflare-contract-evolution.md) | Contratto di evoluzione della baseline pubblica | Versioni, sessione, DTO, ACK, expand/contract e rollback sicuro |
| [ADR-4: separazione dominio/provider](architecture/cloudflare-provider-seams.md) | Mappa dei confini architetturali | Adapter, chiamanti, condizioni per la rimozione sicura |

## Operazioni e configurazioni esterne

| Documento | Stato | Per quale attività |
|---|---|---|
| [Registro servizi esterni](operations/external-services-register.md) | Perimetro e controlli stabili, non dashboard live | Dipendenze e fonti di verità dei provider |
| [Setup Kinde](operations/kinde-auth-setup.md) | Guida di configurazione e verifiche, senza diario dei deploy | OAuth, Google e password; stato live da verificare |
| [Guida operativa breve](operations/current-guide.md) | Ingresso corrente, fonti di prova e controlli minimi prima di agire | Lavori ancora aperti |
| [DNS, HSTS e recupero frontend](operations/dns-hsts-frontend.md) | Vincoli operativi stabili; ogni intervento richiede un GO specifico | DNSSEC, HSTS, ripristino di una versione del frontend |
| [Inventario dati D1](operations/cloudflare-d1-data-inventory.json) | Classificazione tecnica verificata dallo schema sintetico; retention legale e provider separati | Cancellazione, inventario e Recovery |
| [Continuità e Recovery D1](operations/cloudflare-d1-recovery.md) | Guida di sicurezza e matrice di prove; rollback storico D1 ritirato | Custodia chiavi, continuità e registro Recovery |
| [Collaudi E2E e affidabilità](operations/e2e-reliability.md) | Guida con matrice G52–G56: test Chromium con due build dello stesso candidato, WebKit simulato; collaudi Safari/iOS fisici separati | UI pubblica/candidata, PWA update, accessibilità, browser e multi-dispositivo |
| [Rollout Recovery/identità](operations/cf03-recovery-identity-rollout.md) | Registro già armed; controlli e procedura di incidente, non ripetere apertura | Preflight CF-03/08 e arresto sicuro |
| [Riconciliazione erasure CF-06](operations/cf06-deletion-receipt-and-reconciliation.md) | Runner e cron configurati; esito reale su due account di prova, residui nella guida operativa | Ricevute, retry e recupero dopo errori |

## Privacy, dati salute e accesso di utenti esterni

La tabella seguente evidenzia **solo i principali punti di ingresso**, non è il catalogo completo: il [pacchetto compliance](compliance/README.md#documenti) indicizza anche istruttoria sulle basi giuridiche, valutazione DPIA estesa, due diligence DPA, presidio privacy e confronto informative/runtime. Il pacchetto distingue l'uso personale del progetto dalla prevista apertura gratuita ad altri utenti maggiorenni. **Il cutover tecnico pubblico è avvenuto; il trattamento di dati reali di terzi e l'accettazione finale non sono per questo autorizzati.** La revisione legale è separata dai lavori tecnici e il dossier non è una lista di lavori di migrazione. Il pacchetto **non certifica conformità GDPR** e richiede revisione professionale.

| Documento | Stato | Per quale attività |
|---|---|---|
| [Pacchetto compliance / utenti esterni](compliance/README.md) | Dossier da sottoporre a revisione professionale | Requisiti per trattamento reale di terzi, non nuovo cutover tecnico |
| [Ruolo privacy del gestore e dei fornitori](compliance/controller-role-decision.md) | Valutazione da validare | Finalità, ruoli e fornitori tecnici |
| [Procedura diritti interessati](compliance/data-subject-rights-procedure.md) | Procedura interna da completare | Accesso, portabilità, rettifica, cancellazione |
| [Screening DPIA](compliance/dpia-screening-template.md) | Template da completare | Screening dei rischi e decisione DPIA |
| [Valutazione DPO](compliance/dpo-assessment-template.md) | Template da completare | Obbligo di nomina |
| [Consenso salute: decisione e gate](compliance/health-consent-release-gate.md) | Cloudflare candidato e gate legale aperti | Revoca, diritti ed eventuale riaccettazione |
| [Consenso salute: protocollo](compliance/health-consent-technical-protocol.md) | Contratto tecnico e gate legale | Fence, journal, offline e cross-device |
| [Runbook incidenti / breach](compliance/incident-breach-runbook.md) | Procedura da assegnare e provare | Gestione, escalation e notifiche |
| [Registro trattamenti](compliance/processing-record-template.md) | Template Art. 30 da completare | Attività e finalità del trattamento |
| [Retention schedule](compliance/retention-schedule.md) | Policy da approvare e verificare | Conservazione e cancellazioni |
| [Misure tecniche/organizzative](compliance/technical-organizational-measures.md) | Scheda da verificare sul live | Sicurezza tecnica vs provider |
| [Fornitori e trasferimenti](compliance/vendor-transfer-register.md) | Registro da validare | Ruoli fornitori e trasferimenti |

## Guide delle suite

Le guide [tests/README.md](../tests/README.md), [fuzz](../tests/fuzz/README.md) e [hardening](../tests/hardening/README.md) spiegano suite e oracle. I comandi `verify:m2`–`verify:m5` restano sottogate diagnostici inclusi nella catena corrente: non sostituiscono `verify:m8` o la CI equivalente exact-SHA.

## Regole per la manutenzione

- Aggiornare i collegamenti quando cambia un percorso documentale e cercare prima tutti i riferimenti da `AGENTS.md`, `.agents/rules/`, README, codice, test e workflow. Preferire **link e indici** a spostamenti non necessari.
- **Link locali e frammenti Markdown:** il gate `test:repo-hygiene` (`scripts/check-repo-hygiene.mjs` con `scripts/markdown-links-regressions.mjs`) verifica destinazioni e ancore dei Markdown tracciati. Non certifica URL esterni, significato dei riferimenti, completezza dell'indice o assenza di documenti orfani: verificarli con evidenze pertinenti.
- Ogni nuovo documento deve dichiarare scopo, stato (attivo, storico, proposta o bozza) e limiti delle verifiche. Non confondere evidenze di un commit storico con lo stato corrente del runtime.
- Aggiornare il relativo contratto specialistico solo se muta davvero una regola. Gli indici facilitano la scoperta, non sono automaticamente caricati dall'AI.
- Non aggiungere credenziali, dati personali né report task-specific temporanei. Questi ultimi restano normalmente nella cronologia Git/PR.

## Attività pianificate

I lavori aperti stanno nella [guida operativa](operations/current-guide.md#lavori-ancora-aperti); i promemoria con scadenza in `TODO/`. L'ambiente remoto Test separato è **dismesso**: restano attivi i test locali/CI; non programmare collaudi cloud distruttivi su Production.
