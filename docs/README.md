# TheLogBook — indice documentazione

Questo file è la **mappa dei documenti**; non è un contratto di esecuzione né una prova dello stato Production. I contratti operativi hanno un solo punto di ingresso in AGENTS; le guide sotto non ne ampliano il mandato.

## Inventario e responsabilità delle fonti

L'inventario va ricavato dall'albero GitHub di `main` a ogni audit, includendo i documenti fuori da `docs/`. Questa mappa collega le **famiglie di fonti**, non è un censimento statico di tutti i filename; la ricerca di riferimenti deve includere anche file non indicizzati.

| Famiglia | Dove iniziare | Ruolo e limite |
|---|---|---|
| Istruzioni e contratti normativi | [`AGENTS.md`](../AGENTS.md), [`.agents/rules/`](../.agents/rules/account-lifecycle.md) tramite la mappa in AGENTS | Processo e invarianti, non prove di implementazione |
| Architettura e operazioni | [ADR](architecture/cloudflare-provider-seams.md), [guida corrente](operations/current-guide.md), [registri storici](operations/cloudflare-current-state.md) | Decisioni tecniche vs checkpoint datati; il provider live resta indipendente |
| Contratti dei Worker e dei prototipi | [API privata](../cloudflare/api/README.md), [job CF-06](../cloudflare/jobs/README.md), [banco CF-00](../cloudflare/cf00/README.md) | Specifiche del candidato e test, non permessi di esercizio |
| Compliance e testi pubblici | [indice completo del dossier](compliance/README.md), [confronto informative/runtime](compliance/public-notice-runtime-reconciliation.md) | Bozze e decisioni da approvare; pagine pubbliche verificate nel codice e runtime |
| Test, PR, issue e automazioni | [indice test](../tests/README.md), [template PR](../.github/pull_request_template.md), [template issue](../.github/ISSUE_TEMPLATE/ai-ready.md), [#1063](https://github.com/gernotfound/logbook/issues/1063) | Contratti di prova e stato GitHub, non dimostrazione di deploy |
| Manifesti eseguibili | `package.json`, `package-lock.json`, `.github/workflows/`, `cloudflare/**/wrangler*.jsonc`, [inventario D1](operations/cloudflare-d1-data-inventory.json) | Fonte tecnica di versioni, comandi e configurazione dichiarata; verificare il provider per il live |

## Gerarchia e uso corretto

1. **Istruzioni per agenti:** [`AGENTS.md`](../AGENTS.md) è il file comandante e contiene la mappa dei [contratti specialistici](../.agents/rules/), da aprire esplicitamente secondo il task. I sottofile specializzano, senza contraddire o ampliare il mandato.
2. **Implementazione:** codice, tipi, test e workflow al vero HEAD GitHub di `main` definiscono il comportamento verificabile; indagare divergenze con le istruzioni, non ignorarle.
3. **Provider esterni:** stato live di Firebase, Google Cloud, GitHub e altri va verificato nel provider, mai dedotto dai documenti. Il progetto Vercel `logbook` è stato eliminato l'08/12/2026 (PO e readback del suo ID `404`); restano soltanto riferimenti/guardrail storici nel repository.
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
| [ADR-1: identità stabile Kinde](architecture/kinde-owner-identity.md) | Decisione tecnica adottata nei candidati Workers/D1; gate fitness aperti | UID per owner, sessioni, cifratura e cancellazione account |
| [ADR-2: confini di fiducia Cloudflare](architecture/cloudflare-trust-boundaries.md) | Matrice architetturale del candidato; prove runtime e GO ancora aperti | Autorizzazioni, Rules→Worker/SQL, crypto, recovery e minacce |
| [ADR-3: contratti e compatibilità Cloudflare](architecture/cloudflare-contract-evolution.md) | Decisione di evoluzione della baseline candidata; GO ancora aperto | Versioni, sessione, DTO, ACK, expand/contract e rollback sicuro |
| [ADR-4: separazione dominio/provider](architecture/cloudflare-provider-seams.md) | Mappa dei confini e [censimento dei residui storici](architecture/cloudflare-provider-seams.md#inventario-dei-residui-storici--gruppo-i-codice-github-05122026); nessun cutover | Adapter, chiamanti legacy, script ancora usati e condizioni per la rimozione sicura |

## Operazioni e configurazioni esterne

| Documento | Stato | Per quale attività |
|---|---|---|
| [Registro servizi esterni](operations/external-services-register.md) | Evidenze storiche dei fornitori, con checkpoint 0022 superato; **non** dashboard provider | Decisioni datate, senza duplicare il rilascio corrente |
| [Setup Kinde](operations/kinde-auth-setup.md) | Procedure di onboarding e checkpoint datati; non prova del tenant corrente | Configurazione provider, previa verifica live |
| [Guida operativa breve](operations/current-guide.md) | Ingresso corrente, fonti di prova e controlli minimi prima di agire | Piano e accettazione unici #1063 |
| [Checkpoint Cloudflare](operations/cloudflare-current-state.md) | Registro storico fermo alla 0022; la 0023 risulta applicata nel readback del 04/12/2026, riportato nella guida corrente | Ricostruzione delle prove senza confondere le date con lo stato presente |
| [Inventario dati D1](operations/cloudflare-d1-data-inventory.json) | Classificazione tecnica verificata dallo schema sintetico; retention legale e provider separati | Cancellazione, inventario e Recovery (#1063) |
| [Decisione e prove di recupero D1](operations/cloudflare-d1-recovery.md) | Guida di sicurezza e matrice di prove, nessun restore autorizzato | Restore sicuro e chiavi (#1063) |
| [Archivio migrazione Cloudflare](operations/cloudflare-workers-migration.md) | Checkpoint e procedure datate **non operative**; non usarli come guida corrente o SQL da ripetere | Consultare solo per ricostruire motivazioni e failure path; per le operazioni leggere la guida corrente e i contratti specialistici |
| [Collaudi E2E e affidabilità](operations/e2e-reliability.md) | Guida con matrice G52–G56: test Chromium con due build dello stesso candidato, WebKit simulato; collaudi Safari/iOS fisici separati | UI pubblica/candidata, PWA update, accessibilità, browser e multi-dispositivo |
| [Fattibilità piani Free](operations/cf00-free-capacity.md) | Modello e quote a checkpoint datato; capacità del fitness da dimostrare | Workers/D1/Kinde Free e gate B1–B5 |
| [Rollout Recovery/identità](operations/cf03-recovery-identity-rollout.md) | Piano e condizioni di apertura del registro; non autorizzazione al rilascio | Preflight CF-03/08 e arresto sicuro |
| [Riconciliazione erasure CF-06](operations/cf06-deletion-receipt-and-reconciliation.md) | Preflight aggiornato al ledger 23/5; nessun GO per cancellazioni live | Ricevute, retry e recupero dopo errori |
| [Audit sicurezza edge CF-07](operations/cf07-edge-security-audit-20261130.md) | Audit datato, non prova dell'attuale configurazione Cloudflare | Protezioni e limiti del gateway |

## Diagnostica

| Documento | Stato | Per quale attività |
|---|---|---|
| [Debug ripresa sincronizzazione](BACKGROUND_SYNC_DEBUG.md) | Diagnostica del trasporto Firebase legacy, non replica account pubblica | Replay journal, online/foreground, compatibilità browser |

## Privacy, dati salute e accesso di utenti esterni

La tabella seguente evidenzia **solo i principali punti di ingresso**, non è il catalogo completo: il [pacchetto compliance](compliance/README.md#documenti) indicizza anche istruttoria sulle basi giuridiche, valutazione DPIA estesa, due diligence DPA, presidio privacy e confronto informative/runtime. Il pacchetto distingue l'uso personale del progetto dalla prevista apertura gratuita ad altri utenti maggiorenni. **Il gate per l'accesso di utenti esterni con dati reali è ancora NO-GO**, anche senza accordi commerciali: prima dell'apertura restano da chiudere le verifiche tecniche, privacy e legali indicate nel dossier. Il pacchetto **non certifica conformità GDPR** e richiede revisione professionale.

| Documento | Stato | Per quale attività |
|---|---|---|
| [Pacchetto compliance / utenti esterni](compliance/README.md) | Gate pre-utenti esterni NO-GO | Requisiti tecnici, privacy e legali prima di qualsiasi apertura a terzi |
| [Ruolo privacy del gestore e dei fornitori](compliance/controller-role-decision.md) | Valutazione da validare | Finalità, ruoli e fornitori tecnici |
| [Procedura diritti interessati](compliance/data-subject-rights-procedure.md) | Procedura interna da completare | Accesso, portabilità, rettifica, cancellazione |
| [Screening DPIA](compliance/dpia-screening-template.md) | Template da completare | Screening dei rischi e decisione DPIA |
| [Valutazione DPO](compliance/dpo-assessment-template.md) | Template da completare | Obbligo di nomina |
| [Consenso salute: decisione e gate](compliance/health-consent-release-gate.md) | Revoca implementata nel percorso Firebase legacy; Cloudflare candidato e gate legale aperti | Revoca, diritti ed eventuale riaccettazione |
| [Consenso salute: protocollo](compliance/health-consent-technical-protocol.md) | Protocollo Firebase legacy; parità Workers/D1 e gate legale non provati | Fence, journal, offline e cross-device |
| [Runbook incidenti / breach](compliance/incident-breach-runbook.md) | Procedura da assegnare e provare | Gestione, escalation e notifiche |
| [Registro trattamenti](compliance/processing-record-template.md) | Template Art. 30 da completare | Attività e finalità del trattamento |
| [Retention schedule](compliance/retention-schedule.md) | Policy da approvare e verificare | Conservazione e cancellazioni |
| [Misure tecniche/organizzative](compliance/technical-organizational-measures.md) | Scheda da verificare sul live | Sicurezza tecnica vs provider |
| [Fornitori e trasferimenti](compliance/vendor-transfer-register.md) | Registro da validare | Ruoli fornitori e trasferimenti |

## Guide delle suite

Le guide [tests/README.md](../tests/README.md), [fuzz](../tests/fuzz/README.md), [recovery](../tests/recovery/README.md), [GC](../tests/gc/README.md) e [hardening](../tests/hardening/README.md) spiegano suite e oracle. I comandi `verify:m2`–`verify:m5` restano sottogate diagnostici inclusi nella catena corrente: non sostituiscono `verify:m8` o la CI equivalente exact-SHA.

## Regole per la manutenzione

- Aggiornare i collegamenti quando cambia un percorso documentale e cercare prima tutti i riferimenti da `AGENTS.md`, `.agents/rules/`, README, codice, test e workflow. Preferire **link e indici** a spostamenti non necessari.
- **Link locali e frammenti Markdown:** il gate `test:repo-hygiene` (`scripts/check-repo-hygiene.mjs` con `scripts/markdown-links-regressions.mjs`) verifica destinazioni e ancore dei Markdown tracciati. Non certifica URL esterni, significato dei riferimenti, completezza dell'indice o assenza di documenti orfani: verificarli con evidenze pertinenti.
- Ogni nuovo documento deve dichiarare scopo, stato (attivo, storico, proposta o bozza) e limiti delle verifiche. Non confondere evidenze di un commit storico con lo stato corrente del runtime.
- Aggiornare il relativo contratto specialistico solo se muta davvero una regola. Gli indici facilitano la scoperta, non sono automaticamente caricati dall'AI.
- Non aggiungere credenziali, dati personali né report task-specific temporanei. Questi ultimi restano normalmente nella cronologia Git/PR.

## Attività pianificate

Le attività future si gestiscono in [GitHub Issues](https://github.com/gernotfound/logbook/issues), non in file `ToDo.md` della root. L'ambiente remoto Test separato è stato **dismesso il 18 ottobre 2026**: la [issue #426](https://github.com/gernotfound/logbook/issues/426) è chiusa come non pianificata. Restano attivi i test locali/CI; non programmare collaudi cloud distruttivi su Production.
