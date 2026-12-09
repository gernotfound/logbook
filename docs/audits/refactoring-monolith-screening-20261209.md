# Screening strutturale dei file di codice — REFR

> Audit incrementale, non contratto normativo. Fonte: albero GitHub ricorsivo non troncato del commit indicato. Nessun dato Production o provider analizzato.

- Repository: `gernotfound/logbook`
- Base verificata: `3a5d934f0beb095e0c3d45f32da92045a905f62a` (main, 9 dicembre 2026)
- File tracciati: 1808; file di codice considerati: 1664; candidati dimensionali (>= 12.000 byte): 353; >= 20.000 byte: 106; >= 40.000 byte: 8.

## Metodo e avvertenze

Un file >= 12 KB è una **voce di screening**, non automaticamente un monolite. La classificazione positiva richiede lettura integrale, distribuzione delle responsabilità, chiamanti, tipi, mock/fixture e runner. File < 12 KB **non sono esclusi** dal riesame; possibili monoliti minori, dipendenze condivise e configurazioni vanno considerati durante gli audit. Un file lungo ma coeso può restare invariato. L'elenco Markdown sottostante è una coda spuntabile, non un verdetto di refactoring.

## Prime analisi file per file

### 1. `src/lib/auth/kindeCandidateGuestTransferAccountEscrow.test.ts` — monolite di suite CONFERMATO

- 183.958 byte nell'albero GitHub, 3.514 righe, 117 dichiarazioni `it`/`it.each` in un solo `describe` da riga 519, con circa 500 righe iniziali di fixture, mock e setup.
- La suite attraversa escrow guest, cambio modalità, annullamento, journal IndexedDB, staging e commit D1, ACK/readback, prefissi multi-batch, recovery e finalizzazione. Ciò rende difficile isolare il failure path a partire dal nome della suite.
- La fixture globale prepara IndexedDB, vault, sessione e store; dividere il file copiando setup e mock rischia divergenze e alterazioni dei test normativi.
- **Intervento iniziale sul branch:** 117 dichiarazioni `it`/`it.each` preservate, riorganizzate da 1 a 9 blocchi `describe` distinti per fase (preparazione/escrow, annullamento, journal, staging D1, consegna/receipt, readback, multi-batch, orchestrazione e finalizzazione). Il setup globale resta condiviso e `readCompletionFixture` passa a scope di file. Controllo statico del numero di test riuscito; esecuzione Vitest, discovery e CI exact-SHA ancora da attestare.

### 2. `tests/cloudflare/cf06-kinde-erasure-target.node.mjs` — monolite di suite CONFERMATO

- 124.975 byte, 2.013 righe, 52 test nativi `node:test` e fixture comuni SQLite/D1.
- Copre insieme identità/codec erasure, migrazioni e tabelle, decisioni di cancellazione, scheduler e recupero dei lease/pin. I test combinano contratti distinti oltre alla sola forma di rappresentazione.
- Prima di una scissione occorre preservare lo schema applicativo e Recovery correnti e aggiornare **esplicitamente** `test:pwa:m7`, `test:discovery` e i controlli del runner; non duplicare fixture né usare D1 Production.

### 3. `src/lib/sync/domainOperations/reducer.ts` — monolite di responsabilità CONFERMATO

- 32.164 byte, 576 righe; `applyOne` da riga 94 a circa 560 gestisce 53 `case`, dalla modifica profilo e nutrizione fino ad allenamenti, catalogo e consenso.
- Un solo switch attraversa più domini business. Esistono validazioni per operazione e validazione `UserDataSchema` alla fine: un'estrazione non deve saltare gli invarianti, mutare l'input o cambiare compiler/journal.
- Direzione: valutare handler coesi per gruppo di dominio senza nuovi livelli gratuiti; confrontare output e operazioni semantiche con le suite M8, compresi rifiuti e ordine di batch.

### 4. `src/lib/sync/cloudReplicaTransport.ts` — esaminato, NON confermato monolite

- 31.106 byte, 636 righe, molti DTO e un adapter di rete esplicitamente senza write IndexedDB o ACK locali. È plausibilmente coeso, sebbene contenga molti route/mutation/readback.
- Evitare di dividere solo per lunghezza. Verificare in seguito se il trasporto rights-only differisca per ciclo di vita, autorizzazioni e necessità di evoluzione.

### 5. `src/lib/healthConsent.ts` — esaminato, classificazione APERTA

- 29.775 byte, 583 righe; contiene stato cached/observer, validazione e richieste tramite identity/transport legacy.
- Serve un'analisi di chiamanti, sessione e fence prima di dichiarare morto il legacy: la presenza di riferimenti Firebase non dimostra l'inutilizzo dell'intera funzione e la revoca è CRITICAL.

### 6. `src/components/UI/BufferedInput.tsx` — esaminato, classificazione APERTA

- 21.217 byte, 458 righe; `useBufferedEditorDraft` da riga 113 a 387 concentra persistenza, recovery, evidence/session fencing e stato UI. Ci sono inoltre due componenti pubblici e percorsi scoped/fallback.
- Verificare `bufferedDraftWriterIntent`, IndexedDB, chiamanti workout e test di recovery prima di estrarre logiche o eliminare il fallback.

## Seconda passata — moduli e test (9 dicembre 2026)

### Refactoring CRITICAL: Domain Operations

- `src/lib/sync/domainOperations/reducer.ts`: dal file di 576 righe al dispatcher di 95 righe; `applyOne` continua a validare ogni operazione con `UserDataSchema.parse`, conservando l'ordine dei batch e il copy-on-write.
- `nutritionOperations.ts` (230 righe): nutrizione, misurazioni, attività, cardio, integratori e piano nutrizionale.
- `trainingOperations.ts` (261 righe): routine, cicli, storia e sessioni attive.
- `libraryCatalogOperations.ts` (125 righe): esercizi, alimenti personali e override/visibilità del catalogo. `profile.patch` e `legal-consent.set` restano nel dispatcher.
- **Confronto statico verificato con il `main` base:** le 53 varianti di `DomainOperation` restano nel dispatcher; i corpi delle 51 varianti estratte corrispondono byte per byte ai blocchi originali; parsing finale, branch default fail-closed e ordinamento dei batch sono conservati. Non si dichiara equivalenza runtime prima della CI exact-SHA.
- La quantità totale di righe è aumentata per interfacce/import e type guard, non per nuove funzionalità. Il guadagno atteso è separazione delle responsabilità e ownership; **nessun benchmark di prestazioni** eseguito.

### Refactoring della suite fitness account

- `tests/isolated/sync/kindeCandidateFitnessRealm.test.ts`: 1.407 righe originali e 37 casi `it`/`it.each`, con un unico `describe` e setup globale. Ora sei gruppi per bozza workout/ciclo, cardio/passi, draft editor, sync/offline, ACK/expiry, revoca/reload. I 37 casi e le relative asserzioni restano invariati. I hook top-level e le fixture non sono stati duplicati.
- Questa è una riorganizzazione *interna* per facilità di navigazione; non riduce il peso del singolo file né prova che eventuali future estrazioni siano sicure. La suite va verificata nel runner isolato e nel gate CI.

### Screening approfondito di altre suite voluminose

- `tests/isolated/sync/retiredReplicaRecoveryPreflight.test.ts`: 1.684 righe, 64 test e cinque blocchi `describe`. Già raggruppato per decisioni, coverage di trasferimento, bozze, handoff e preflight; non spezzare senza controllare fixture e oracle.
- `src/lib/auth/kindeCandidateGuestTransferSource.test.ts`: 1.350 righe, 62 test e quattro gruppi su source, preflight, OAuth e handoff. Confini già segnalati; da verificare se gli scenari condividano realmente fixture invarianti.
- `e2e/account/kinde-replica-recovery.spec.ts`: 1.189 righe e 25 test browser su replica, sincronizzazione e recupero; un eventuale spostamento deve preservare shard Playwright, test discovery ed esercizio degli stessi boundary.
- `tests/cloudflare/cf03-kinde-http-worker.node.mjs`: 1.170 righe, 35 test nativi su login, OAuth e cancellazione; candidato prioritario a separare i contratti, ma schema D1, fixture e runner esplicito richiedono analisi prima di modificare.
- `tests/cloudflare/cf02-api-isolation.node.mjs`: 684 righe, 24 test nativi che coprono anche la catena workflow/deploy; da considerare come suite di verifica dei confini CI, non come codice applicativo monolitico per sola lunghezza.

I numeri e i raggruppamenti di queste cinque suite derivano dalla lettura delle loro dichiarazioni di test, **non** equivalgono a un audit semantico completo di tutte le asserzioni.

### Stato dei gate

- Il commit candidato del primo refactoring test (SHA `c25ab18a373e83e46878de617b28776240138a52`) aveva `Milestone Verification = success` su GitHub.
- I commit successivi di questo branch (nuovi moduli reducer e riordino della suite fitness) **invalidano** quella verifica come prova sul candidato attuale: richiedono un nuovo esito CI exact-SHA, CodeQL e `Canonical Verification`.
- Nessun deploy o merge autorizzato; non modificare dati o provider reali.

## Elenco completo dei candidati dimensionali (inclusi i test)

Legenda: `[x]` = prima revisione strutturale effettuata; `[ ]` = audit semantico ancora da avviare. `CONFIRMATO` significa monolite strutturale riconosciuto; `RIESAMINATO` non significa modifica necessaria. Dimensione in byte da GitHub.

- [x] `src/lib/auth/kindeCandidateGuestTransferAccountEscrow.test.ts` — 183.958 B; test/fixture; **CONFIRMATO: suite multi-fase, 117 casi; fixture globale**
- [x] `tests/cloudflare/cf06-kinde-erasure-target.node.mjs` — 124.975 B; test/fixture; **CONFIRMATO: suite con 52 test su boundary distinti**
- [ ] `tests/isolated/sync/retiredReplicaRecoveryPreflight.test.ts` — 107.925 B; test/fixture
- [ ] `tests/isolated/sync/kindeCandidateFitnessRealm.test.ts` — 80.711 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateGuestTransferSource.test.ts` — 73.321 B; test/fixture
- [ ] `e2e/account/kinde-replica-recovery.spec.ts` — 69.103 B; test/fixture
- [ ] `tests/cloudflare/cf03-kinde-http-worker.node.mjs` — 61.888 B; test/fixture
- [ ] `tests/cloudflare/cf02-api-isolation.node.mjs` — 41.639 B; test/fixture
- [ ] `src/components/UI/KindeCandidateReplicaRegistryPanel.test.tsx` — 39.604 B; test/fixture
- [ ] `tests/cloudflare/cf06-health-erasure-runner.node.mjs` — 36.896 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateClient.test.ts` — 35.509 B; test/fixture
- [ ] `src/components/UI/KindeCandidateGuestTransitionGate.test.tsx` — 32.885 B; test/fixture
- [ ] `tests/isolated/account/kindeCandidateFitnessLifecycle.test.tsx` — 32.732 B; test/fixture
- [ ] `tests/cloudflare/cf02-adk-write-fence.node.mjs` — 32.349 B; test/fixture
- [ ] `tests/cloudflare/cf03-kinde-http-worker-integration.node.mjs` — 32.321 B; test/fixture
- [x] `src/lib/sync/domainOperations/reducer.ts` — 32.164 B; production/tooling; **CONFIRMATO: 53 varianti in un solo reducer**
- [ ] `tests/cloudflare/cf08-independent-owner-fence.node.mjs` — 31.844 B; test/fixture
- [ ] `tests/isolated/sync/candidateJournalRebaseCases.ts` — 31.670 B; test/fixture
- [ ] `tests/isolated/sync/cloudReplicaClaimRecovery_staging.test.ts` — 31.123 B; test/fixture
- [x] `src/lib/sync/cloudReplicaTransport.ts` — 31.106 B; production/tooling; **RIESAMINATO: boundary di rete esplicito, non classificare per sola dimensione**
- [ ] `tests/cloudflare/cf03-kinde-oauth-flow.node.mjs` — 30.351 B; test/fixture
- [x] `src/lib/healthConsent.ts` — 29.775 B; production/tooling; **RIESAMINATO: stato consenso + bridge legacy; verificare tutti i chiamanti**
- [ ] `scripts/check-ci-contract.mjs` — 29.435 B; production/tooling
- [ ] `tests/cloudflare/cf03-first-party-api-candidate.node.mjs` — 29.339 B; test/fixture
- [ ] `tests/isolated/account/kindeWithdrawalRights.test.ts` — 29.189 B; test/fixture
- [ ] `tests/emulator/firestore.test.ts` — 29.078 B; test/fixture
- [ ] `tests/cloudflare/cf02-isolated-d1-schema.node.mjs` — 29.029 B; test/fixture
- [ ] `tests/isolated/sync/kindeCandidateRetiredReplicaPreflight.test.ts` — 28.755 B; test/fixture
- [ ] `tests/isolated/sync/localReplicaCheckpoint.test.ts` — 28.340 B; test/fixture
- [ ] `tests/isolated/sync/cloudReplicaDurableDelivery.test.ts` — 28.255 B; test/fixture
- [ ] `tests/cloudflare/cf07-pilot-operation-fence.node.mjs` — 27.630 B; test/fixture
- [ ] `tests/cloudflare/cf06-kinde-inactivity.node.mjs` — 27.598 B; test/fixture
- [ ] `src/components/UI/KindeCandidateReplicaRegistryPanel.tsx` — 27.515 B; production/tooling
- [ ] `cloudflare/auth/kinde-oauth-flow.mjs` — 27.401 B; production/tooling
- [ ] `cloudflare/api/worker.mjs` — 27.377 B; production/tooling
- [ ] `tests/stress/analytics/challenger_empirical_adversarial.test.ts` — 27.228 B; test/fixture
- [ ] `tests/setup.tsx` — 27.194 B; test/fixture
- [ ] `scripts/quality-guardrail-regressions.mjs` — 27.130 B; test/fixture
- [ ] `scripts/test-discovery-regressions.mjs` — 26.778 B; test/fixture
- [ ] `tests/cloudflare/cf09-served-asset.node.mjs` — 26.748 B; test/fixture
- [ ] `tests/stress/catalog/challenger_2_m1_migration_and_overrides.test.ts` — 26.736 B; test/fixture
- [ ] `tests/training/sessions/workout_durable_completion_recovery.test.tsx` — 26.735 B; test/fixture
- [ ] `scripts/verify-cloudflare-isolated-d1-schema.mjs` — 26.153 B; production/tooling
- [ ] `src/lib/sync/workoutDeviceIntent.ts` — 26.150 B; production/tooling
- [ ] `tests/stress/ui/challenger_ui_ux_responsive_stress.test.tsx` — 25.850 B; test/fixture
- [ ] `tests/training/sessions/workout_exercise_identity_recovery.test.tsx` — 25.684 B; test/fixture
- [ ] `tests/stress/ui/challenger_react_hooks_memo_stress.test.tsx` — 25.454 B; test/fixture
- [ ] `src/store/slices/createSyncSlice.ts` — 25.162 B; production/tooling
- [ ] `tests/stress/health/challenger_m1_sleep_stress.test.tsx` — 24.812 B; test/fixture
- [ ] `tests/isolated/account/guestAuthIntentAttemptCleanup.test.tsx` — 24.455 B; test/fixture
- [ ] `tests/account/auth/logout_protection.test.ts` — 24.400 B; test/fixture
- [ ] `tests/cloudflare/cf03-auth-gate.node.mjs` — 24.383 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateGuestTransferAccountEscrow.ts` — 24.239 B; production/tooling
- [ ] `src/lib/sync/semanticProjection/apply.ts` — 24.084 B; production/tooling
- [ ] `tests/isolated/sync/kindeCandidateLifecycleJourney.test.ts` — 24.048 B; test/fixture
- [ ] `tests/cloudflare/cf03-kinde-login-proof.node.mjs` — 23.473 B; test/fixture
- [ ] `tests/cloudflare/cf02-documents-sync.node.mjs` — 23.279 B; test/fixture
- [ ] `tests/isolated/sync/localCloudHydration.test.ts` — 23.197 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateClient.ts` — 23.157 B; production/tooling
- [ ] `tests/analytics/analytics_worker_lifecycle.test.tsx` — 23.020 B; test/fixture
- [ ] `tests/stress/sync/challenger_cloud_replica_integrity.test.ts` — 22.946 B; test/fixture
- [ ] `tests/storage/drafts/restored_drafts_persistence.test.tsx` — 22.933 B; test/fixture
- [ ] `tests/training/sessions/workout_device_intent_multitab.test.ts` — 22.930 B; test/fixture
- [ ] `tests/isolated/storage/secureArchiveControlRecovery.test.ts` — 22.901 B; test/fixture
- [ ] `tests/training/sessions/workout_lifecycle_regressions.test.tsx` — 22.867 B; test/fixture
- [ ] `src/lib/sync/kindeCandidateGuestImportAtomic.test.ts` — 22.860 B; test/fixture
- [ ] `cloudflare/api/consent-worker.mjs` — 22.793 B; production/tooling
- [ ] `tests/storage/drafts/dated_draft_recovery.test.tsx` — 22.629 B; test/fixture
- [ ] `tests/isolated/sync/storeJournal.test.ts` — 22.570 B; test/fixture
- [ ] `tests/training/sessions/workout_session_preparation.test.ts` — 22.524 B; test/fixture
- [ ] `tests/account/auth/auth_startup_resilience.test.tsx` — 22.456 B; test/fixture
- [ ] `e2e/account/kindeReplicaFixture.ts` — 22.423 B; test/fixture
- [ ] `tests/fixtures/LegacyFirebaseAuthProvider.tsx` — 22.420 B; test/fixture
- [ ] `tests/isolated/domain/m8_domain_commit.test.ts` — 22.322 B; test/fixture
- [ ] `tests/storage/drafts/dated_draft_editors.test.tsx` — 22.236 B; test/fixture
- [ ] `cloudflare/jobs/health-erasure-worker.mjs` — 22.155 B; production/tooling
- [ ] `tests/cloudflare/cf08-recovery-phase-readback.node.mjs` — 22.073 B; test/fixture
- [ ] `tests/stress/ui/challenger_viewport_css_stress.test.ts` — 21.879 B; test/fixture
- [ ] `tests/fixtures/firebaseReplica/server/accountDeletion/jobStore.ts` — 21.733 B; test/fixture
- [ ] `src/components/UI/KindeCandidateGuestImportProgressGate.tsx` — 21.702 B; production/tooling
- [ ] `tests/isolated/storage/secureArchiveSession.test.ts` — 21.620 B; test/fixture
- [ ] `src/components/UI/KindeCandidateGuestImportProgressGate.test.tsx` — 21.579 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateFitnessRealm.ts` — 21.530 B; production/tooling
- [ ] `tests/isolated/sync/cloudReplicaRetirementRecovery.test.ts` — 21.386 B; test/fixture
- [ ] `tests/isolated/sync/localJournalAcknowledgement.test.ts` — 21.348 B; test/fixture
- [ ] `tests/cloudflare/cf05-cloud-key-http.node.mjs` — 21.275 B; test/fixture
- [x] `src/components/UI/BufferedInput.tsx` — 21.217 B; production/tooling; **RIESAMINATO: hook recovery + UI; verificare ownership e failure path**
- [ ] `tests/cloudflare/cf02-documents.node.mjs` — 21.210 B; test/fixture
- [ ] `src/components/UI/KindeAccountEntry.tsx` — 21.096 B; production/tooling
- [ ] `tests/isolated/sync/audit07_rootless_cloud_load.test.ts` — 21.087 B; test/fixture
- [ ] `src/components/UI/KindeAccountEntry_revocation.test.tsx` — 20.782 B; test/fixture
- [ ] `tests/cloudflare/cf06-atomic-erasure-finalization.node.mjs` — 20.765 B; test/fixture
- [ ] `tests/hardening/nutrition_guest_flow.test.tsx` — 20.730 B; test/fixture
- [ ] `tests/account/guest/guest_account_migration_v3.test.tsx` — 20.709 B; test/fixture
- [ ] `tests/training/sessions/training_session_ui_lifecycle.test.tsx` — 20.656 B; test/fixture
- [ ] `tests/storage/recovery/buffered_exercise_identity.test.tsx` — 20.650 B; test/fixture
- [ ] `src/lib/calc/progression-inputs.test.ts` — 20.643 B; test/fixture
- [ ] `tests/training/sessions/adhoc_exercise_enhancements.test.tsx` — 20.583 B; test/fixture
- [ ] `tests/cloudflare/cf02-provider-bindings.node.mjs` — 20.530 B; test/fixture
- [ ] `tests/account/guest/kinde_first_guest_provider.test.tsx` — 20.466 B; test/fixture
- [ ] `tests/training/cycles/training_planning_residuals.test.tsx` — 20.431 B; test/fixture
- [ ] `tests/training/sessions/workout_device_intent_recovery.test.ts` — 20.365 B; test/fixture
- [ ] `src/components/UI/KindeCandidateGuestTransitionGate.tsx` — 20.312 B; production/tooling
- [ ] `tests/stress/health/challenger_m1_adversarial_sleep.test.ts` — 20.294 B; test/fixture
- [ ] `tests/storage/archive/m3_persistence_delta.test.ts` — 20.251 B; test/fixture
- [ ] `tests/pwa/pwa_update_check.test.ts` — 20.164 B; test/fixture
- [ ] `tests/isolated/sync/publicFirebaseImportBoundary.test.ts` — 19.905 B; test/fixture
- [ ] `tests/isolated/firebase/firestoreProductionState.test.ts` — 19.608 B; test/fixture
- [ ] `tests/cloudflare/cf02-documents-security.node.mjs` — 19.599 B; test/fixture
- [ ] `tests/ui/lifecycle/error_boundary.test.tsx` — 19.574 B; test/fixture
- [ ] `src/lib/sync/cloudReplicaClaimRecovery.ts` — 19.496 B; production/tooling
- [ ] `tests/isolated/sync/cloudflareDomainRoundtrip.test.ts` — 19.463 B; test/fixture
- [ ] `tests/domain/m8_domain_mutations.test.ts` — 19.449 B; test/fixture
- [ ] `tests/isolated/health/localConsentReconciliation.test.ts` — 19.413 B; test/fixture
- [ ] `src/lib/merge.ts` — 19.331 B; production/tooling
- [ ] `tests/storage/archive/browser_storage_boundary.test.ts` — 19.281 B; test/fixture
- [ ] `tests/sync/semanticSyncReference.test.ts` — 19.185 B; test/fixture
- [ ] `tests/cloudflare/cf05-cloud-key-custody.node.mjs` — 19.123 B; test/fixture
- [ ] `tests/account/guest/guest_account_skip_policy.test.tsx` — 19.081 B; test/fixture
- [ ] `scripts/check-m7-pwa-contract.mjs` — 19.073 B; production/tooling
- [ ] `src/lib/auth/kindeCandidateGuestTransferD1Stage.ts` — 19.039 B; production/tooling
- [ ] `tests/isolated/sync/kindeCandidateRestore.test.ts` — 19.013 B; test/fixture
- [ ] `src/components/Training/training-session.css` — 18.961 B; production/tooling
- [ ] `src/lib/sync/localEnvelopeValidation.ts` — 18.756 B; production/tooling
- [ ] `tests/cloudflare/cf06-health-erasure-finalizer-worker.node.mjs` — 18.709 B; test/fixture
- [ ] `tests/storage/drafts/dated_draft_concurrency.test.tsx` — 18.614 B; test/fixture
- [ ] `tests/training/sessions/workout_device_intent_journal.test.ts` — 18.540 B; test/fixture
- [ ] `tests/isolated/storage/secure_archive_indexeddb.test.ts` — 18.395 B; test/fixture
- [ ] `tests/stress/training/challenger_cycle_editor_interaction.test.tsx` — 18.365 B; test/fixture
- [ ] `src/App.tsx` — 18.328 B; production/tooling
- [ ] `tests/schema/schema_resilience.test.ts` — 18.304 B; test/fixture
- [ ] `tests/isolated/storage/localRepository.hydration.test.ts` — 18.266 B; test/fixture
- [ ] `tests/training/sessions/readiness_checkin.test.tsx` — 18.183 B; test/fixture
- [ ] `tests/cloudflare/cf03-public-kinde-auth-gateway.node.mjs` — 18.140 B; test/fixture
- [ ] `tests/training/routines/exercise_search_dropdown.test.tsx` — 18.130 B; test/fixture
- [ ] `tests/stress/catalog/tier5_adversarial_guest_catalog_persistence.test.ts` — 18.098 B; test/fixture
- [ ] `tests/cloudflare/cf03-kinde-oauth-state-guards.node.mjs` — 18.063 B; test/fixture
- [ ] `tests/stress/schema/challenger_domain_parsers_stress.test.ts` — 18.010 B; test/fixture
- [ ] `tests/system/integration/training_cross_feature_scenarios.test.tsx` — 17.979 B; test/fixture
- [ ] `tests/fixtures/firebaseReplica/server/healthConsent/erasure.ts` — 17.960 B; test/fixture
- [ ] `src/lib/calc/analytics.boundaries.test.ts` — 17.938 B; test/fixture
- [ ] `tests/storage/recovery/audit18_device_persistence.test.tsx` — 17.903 B; test/fixture
- [ ] `src/lib/sync/retiredReplicaRecoveryPreflight.ts` — 17.810 B; production/tooling
- [ ] `src/components/Training/training-exercises.css` — 17.768 B; production/tooling
- [ ] `tests/training/sessions/rir_per_set.test.tsx` — 17.768 B; test/fixture
- [ ] `src/lib/export.ts` — 17.742 B; production/tooling
- [ ] `tests/account/guest/guest_catalog_tier4.test.ts` — 17.653 B; test/fixture
- [ ] `tests/cloudflare/cf05-sec1c-attestation.node.mjs` — 17.625 B; test/fixture
- [ ] `src/lib/sync/cloudReplicaDeliveryRecovery.ts` — 17.617 B; production/tooling
- [ ] `src/lib/calc/workoutReport.test.ts` — 17.608 B; test/fixture
- [ ] `src/components/UI/KindeAccountEntry_public.test.tsx` — 17.561 B; test/fixture
- [ ] `tests/storage/drafts/dated_drafts.test.tsx` — 17.494 B; test/fixture
- [ ] `tests/training/exercises/training_exercises_mutations.test.tsx` — 17.477 B; test/fixture
- [ ] `tests/training/sessions/workout_session_start_fencing.test.tsx` — 17.477 B; test/fixture
- [ ] `src/components/Training/WorkoutSessionEditor.tsx` — 17.476 B; production/tooling
- [ ] `e2e/account/kinde-pwa-account.spec.ts` — 17.434 B; test/fixture
- [ ] `tests/ui/lifecycle/reload_prompt_activation.test.tsx` — 17.379 B; test/fixture
- [ ] `tests/analytics/r2_workout_report_empirical_challenge.test.ts` — 17.369 B; test/fixture
- [ ] `tests/account/auth/auth_email_verification.test.tsx` — 17.323 B; test/fixture
- [ ] `tests/ui/navigation/tab_validation.test.tsx` — 17.294 B; test/fixture
- [ ] `cloudflare/recovery/independent-owner-fence.mjs` — 17.279 B; production/tooling
- [ ] `tests/ui/navigation/context_menu.test.tsx` — 17.268 B; test/fixture
- [ ] `tests/isolated/sync/localCloudIntegrity.test.ts` — 17.211 B; test/fixture
- [ ] `tests/ui/visual/ui_alignments_r3_r4.test.tsx` — 17.196 B; test/fixture
- [ ] `tests/isolated/sync/monthly_cloud_reads.test.ts` — 17.192 B; test/fixture
- [ ] `tests/stress/ui/challenger_m4_mobile_ux_adversarial.test.tsx` — 17.172 B; test/fixture
- [ ] `scripts/check-quality-guardrails.mjs` — 17.147 B; production/tooling
- [ ] `tests/isolated/sync/syncBatching.test.ts` — 17.126 B; test/fixture
- [ ] `tests/account/auth/sec02OwnerPurgeCases.ts` — 17.095 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateWithdrawal.ts` — 17.019 B; production/tooling
- [ ] `tests/ui/data/measurement_date_selector.test.tsx` — 17.002 B; test/fixture
- [ ] `tests/training/cycles/training_planning.test.tsx` — 16.926 B; test/fixture
- [ ] `tests/sync/semantic_v3_regression.test.ts` — 16.916 B; test/fixture
- [ ] `tests/account/auth/auth_redirect_recovery_unit.test.ts` — 16.907 B; test/fixture
- [ ] `tests/emulator/replicaFencing.test.ts` — 16.859 B; test/fixture
- [ ] `scripts/cloudflare-private-deploy-plan.mjs` — 16.772 B; production/tooling
- [ ] `tests/training/cycles/training_cycle_flexible_sessions.test.tsx` — 16.758 B; test/fixture
- [ ] `src/components/Training/planning/planning-redesign.css` — 16.751 B; production/tooling
- [ ] `scripts/check-cloudflare-config.mjs` — 16.713 B; production/tooling
- [ ] `tests/health/health_consent_client_withdrawal.test.ts` — 16.689 B; test/fixture
- [ ] `tests/health/risk02_consent.test.tsx` — 16.641 B; test/fixture
- [ ] `tests/ui/lifecycle/reload_prompt_registration.test.tsx` — 16.623 B; test/fixture
- [ ] `tests/cloudflare/cf05-cloud-key-http-guards.node.mjs` — 16.619 B; test/fixture
- [ ] `tests/system/integration/training_cross_feature_workloads.test.tsx` — 16.508 B; test/fixture
- [ ] `tests/training/cycles/cycle_end_date.test.tsx` — 16.446 B; test/fixture
- [ ] `tests/isolated/sync/lateCommit.test.ts` — 16.411 B; test/fixture
- [ ] `src/lib/backup.ts` — 16.310 B; production/tooling
- [ ] `tests/cloudflare/cf00-feasibility.node.mjs` — 16.232 B; test/fixture
- [ ] `tests/stress/pwa/challenger_m2_pwa_workout_adversarial.test.tsx` — 16.192 B; test/fixture
- [ ] `tests/isolated/storage/localRepository.test.ts` — 16.185 B; test/fixture
- [ ] `tests/cloudflare/cf07-webhook-read-budget.node.mjs` — 16.108 B; test/fixture
- [ ] `src/lib/calc/analytics.test.ts` — 16.100 B; test/fixture
- [ ] `src/hooks/workout/useWorkoutSetMutations.ts` — 16.071 B; production/tooling
- [ ] `tests/schema/zod_single_pass_regression.test.ts` — 15.982 B; test/fixture
- [ ] `src/lib/calc/analytics.combinations.test.ts` — 15.961 B; test/fixture
- [ ] `tests/isolated/health/localConsentJournalRecovery.test.ts` — 15.922 B; test/fixture
- [ ] `tests/isolated/sync/kindeCandidateOfflineReplicaJournal.test.ts` — 15.911 B; test/fixture
- [ ] `tests/account/guest/guest_merge_pipeline.test.ts` — 15.910 B; test/fixture
- [ ] `src/lib/logic.test.ts` — 15.876 B; test/fixture
- [ ] `src/pages/PrivacyPolicy.tsx` — 15.819 B; production/tooling
- [ ] `tests/emulator/transactionWriter.test.ts` — 15.721 B; test/fixture
- [ ] `tests/nutrition/nutrition_supplement_index.test.tsx` — 15.670 B; test/fixture
- [ ] `tests/training/sessions/workout_reorder_enhancements.test.tsx` — 15.631 B; test/fixture
- [ ] `tests/isolated/sync/kindeOwnerBootstrap_journal.test.ts` — 15.607 B; test/fixture
- [ ] `tests/training/routines/routine_search_enhancements.test.tsx` — 15.573 B; test/fixture
- [ ] `tests/health/health_consent_client_owner-epochs.test.ts` — 15.570 B; test/fixture
- [ ] `scripts/firestore-production-state.mjs` — 15.514 B; production/tooling
- [ ] `scripts/check-test-discovery.mjs` — 15.486 B; production/tooling
- [ ] `src/hooks/useDatedDraft.ts` — 15.473 B; production/tooling
- [ ] `src/lib/catalog/deltaResolver.ts` — 15.427 B; production/tooling
- [ ] `tests/training/shared/activity_tracking.test.tsx` — 15.400 B; test/fixture
- [ ] `tests/isolated/sync/candidateJournalDeliveryCases.ts` — 15.388 B; test/fixture
- [ ] `src/lib/sync/localDomainCommit.ts` — 15.367 B; production/tooling
- [ ] `tests/stress/account/challenger_guest_merge_stress.test.ts` — 15.324 B; test/fixture
- [ ] `src/components/Data/data-history.css` — 15.309 B; production/tooling
- [ ] `tests/sync/causalMerge.test.ts` — 15.300 B; test/fixture
- [ ] `tests/stress/sync/challenger_m1_projection_stress.test.ts` — 15.269 B; test/fixture
- [ ] `tests/schema/object_sanitization.test.ts` — 15.202 B; test/fixture
- [ ] `tests/isolated/sync/cloudKeyJournalRecovery.test.ts` — 15.198 B; test/fixture
- [ ] `src/lib/calc/analytics.regressions.test.ts` — 15.153 B; test/fixture
- [ ] `tests/stress/ui/challenger_viewport_overflow_adversarial.test.tsx` — 15.081 B; test/fixture
- [ ] `e2e/ui/redesign-ux.spec.ts` — 15.061 B; test/fixture
- [ ] `tests/storage/state/use_local_storage.test.tsx` — 15.058 B; test/fixture
- [ ] `tests/emulator/acknowledgeReconciliationFlow.test.ts` — 15.048 B; test/fixture
- [ ] `tests/isolated/sync/kindeOwnerBootstrap_rights.test.ts` — 14.984 B; test/fixture
- [ ] `tests/isolated/pwa/reloadBarrierUpdateCases.ts` — 14.964 B; test/fixture
- [ ] `src/components/UI/KindeCandidateFitnessPanel.test.tsx` — 14.905 B; test/fixture
- [ ] `tests/fixtures/firebaseAuth/loadAuthenticatedData.ts` — 14.884 B; test/fixture
- [ ] `tests/isolated/storage/localArchiveBootstrap.test.ts` — 14.884 B; test/fixture
- [ ] `tests/isolated/sync/kindeCandidateLocalReadiness.test.ts` — 14.844 B; test/fixture
- [ ] `tests/storage/recovery/bufferedWriterEvidence_concurrent.test.tsx` — 14.815 B; test/fixture
- [ ] `tests/firebase/firebase_config.test.ts` — 14.813 B; test/fixture
- [ ] `tests/health/m7_health_data_erasure_retention.test.ts` — 14.781 B; test/fixture
- [ ] `tests/ui/data/data_ui_redesign.test.tsx` — 14.771 B; test/fixture
- [ ] `tests/stress/account/challenger_guest_merge_determinism.test.ts` — 14.724 B; test/fixture
- [ ] `tests/ui/lifecycle/post_redesign_hardening.test.ts` — 14.688 B; test/fixture
- [ ] `e2e/storage/buffered-recovery-multitab.spec.ts` — 14.646 B; test/fixture
- [ ] `tests/isolated/sync/kindeCandidateMeasurements.test.ts` — 14.541 B; test/fixture
- [ ] `scripts/run-cf05-sec1c-ceremony.mjs` — 14.532 B; production/tooling
- [ ] `scripts/check-production-build-secrets-regressions.mjs` — 14.527 B; test/fixture
- [ ] `src/contexts/auth/useKindeCandidateFitnessLifecycle.ts` — 14.521 B; production/tooling
- [ ] `tests/nutrition/nutrition_style_refactor.test.tsx` — 14.512 B; test/fixture
- [ ] `tests/portability/export_json.test.ts` — 14.512 B; test/fixture
- [ ] `tests/training/sessions/live_exercise_library_sync_enhancements.test.tsx` — 14.472 B; test/fixture
- [ ] `src/lib/sync/kindeCandidateReplicaClaimBridge.test.ts` — 14.470 B; test/fixture
- [ ] `src/lib/logic.planning.test.ts` — 14.362 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateGuestTransferIntent.ts` — 14.348 B; production/tooling
- [ ] `scripts/check-cloudflare-recovery-writer-surface.mjs` — 14.331 B; production/tooling
- [ ] `tests/sync/fnc_merge_01.test.ts` — 14.322 B; test/fixture
- [ ] `src/components/Training/PreSessionCheckIn.tsx` — 14.268 B; production/tooling
- [ ] `tests/analytics/r1_tdee_empirical_challenge.test.ts` — 14.265 B; test/fixture
- [ ] `tests/fixtures/firebaseAuth/guestMigrationIntent.ts` — 14.211 B; test/fixture
- [ ] `tests/sync/causal_protocol_v3_regression.test.ts` — 14.199 B; test/fixture
- [ ] `src/lib/calc/progression.ts` — 14.197 B; production/tooling
- [ ] `src/hooks/useTrainingExercises.ts` — 14.192 B; production/tooling
- [ ] `tests/stress/ui/challenger_m1_layout_a11y_lifecycle.test.tsx` — 14.191 B; test/fixture
- [ ] `tests/firebase/appCheck_fallback.test.ts` — 14.155 B; test/fixture
- [ ] `tests/cloudflare/cf05-cloud-key-http-rights.node.mjs` — 14.129 B; test/fixture
- [ ] `tests/training/cycles/audit_training_planning_persistence.test.tsx` — 13.989 B; test/fixture
- [ ] `tests/fixtures/firebaseReplica/appCheck.ts` — 13.944 B; test/fixture
- [ ] `tests/stress/nutrition/challenger_nutrition_selectors_render_stress.test.tsx` — 13.893 B; test/fixture
- [ ] `tests/fixtures/firebaseReplica/sync/replicateJournal.ts` — 13.806 B; test/fixture
- [ ] `src/contexts/auth/useKindeAccountSession.ts` — 13.800 B; production/tooling
- [ ] `tests/nutrition/nutrition_identity_integrity.test.ts` — 13.797 B; test/fixture
- [ ] `src/styles/components.css` — 13.793 B; production/tooling
- [ ] `src/components/Training/KindeCandidateWorkout.tsx` — 13.770 B; production/tooling
- [ ] `e2e/ui/refactoring-surfaces.spec.ts` — 13.768 B; test/fixture
- [ ] `src/components/Training/planning/CycleEditor.tsx` — 13.754 B; production/tooling
- [ ] `tests/fuzz/semanticDistributedFuzz.test.ts` — 13.725 B; test/fixture
- [ ] `tests/isolated/storage/localRepositoryBootstrap.test.ts` — 13.682 B; test/fixture
- [ ] `tests/health/health_consent_client_verification.test.ts` — 13.626 B; test/fixture
- [ ] `tests/isolated/sync/kindeCandidateSleep.test.ts` — 13.625 B; test/fixture
- [ ] `tests/sync/pr4_conflict_ui.test.ts` — 13.622 B; test/fixture
- [ ] `tests/isolated/sync/journalRetry.test.ts` — 13.614 B; test/fixture
- [ ] `cloudflare/api/d1-document-store.mjs` — 13.613 B; production/tooling
- [ ] `src/lib/constants/muscles.ts` — 13.608 B; production/tooling
- [ ] `cloudflare/auth/kinde-http-worker.mjs` — 13.584 B; production/tooling
- [ ] `src/components/Training/TrainingSession.tsx` — 13.556 B; production/tooling
- [ ] `src/components/UI/useKindeReplicaRegistryPanelController.ts` — 13.553 B; production/tooling
- [ ] `tests/isolated/sync/cloudflareAccountKeyHttp.test.ts` — 13.551 B; test/fixture
- [ ] `tests/cloudflare/cf03-kinde-private-provider.node.mjs` — 13.548 B; test/fixture
- [ ] `tests/isolated/storage/secure_archive_device_snapshots.test.ts` — 13.545 B; test/fixture
- [ ] `tests/storage/recovery/buffered_recovery_mount_and_session.test.tsx` — 13.533 B; test/fixture
- [ ] `cloudflare/api/migrations/0012_kinde_erasure_decisions.sql` — 13.528 B; production/tooling
- [ ] `tests/fixtures/firebaseReplica/cloudPayloadLegacy.ts` — 13.513 B; test/fixture
- [ ] `tests/stress/storage/challenger_local_storage_schema.test.tsx` — 13.512 B; test/fixture
- [ ] `tests/training/sessions/workout_exercise_reorder_ui.test.tsx` — 13.510 B; test/fixture
- [ ] `tests/training/sessions/f006_active_workout_identity_integrity.test.ts` — 13.507 B; test/fixture
- [ ] `tests/account/deletion/m7_account_deletion_retention.test.ts` — 13.505 B; test/fixture
- [ ] `tests/stress/catalog/tier5_adversarial_guest_catalog_races.test.ts` — 13.484 B; test/fixture
- [ ] `tests/nutrition/numeric_and_search_boundary_regressions.test.tsx` — 13.475 B; test/fixture
- [ ] `src/hooks/useAnalyticsWorker.ts` — 13.445 B; production/tooling
- [ ] `tests/portability/csv_portability_contract.test.ts` — 13.385 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateGuestTransferD1Readback.ts` — 13.374 B; production/tooling
- [ ] `tests/account/guest/guest_catalog_tier3.test.ts` — 13.340 B; test/fixture
- [ ] `src/components/UI/KindeAccountEntry_liveWiring.test.tsx` — 13.339 B; test/fixture
- [ ] `src/store/slices/createDataSlice.ts` — 13.301 B; production/tooling
- [ ] `tests/fixtures/firebaseAuth/migrateGuestAccount.ts` — 13.297 B; test/fixture
- [ ] `src/components/Training/TrainingSessionSetupView.tsx` — 13.291 B; production/tooling
- [ ] `src/components/SettingsView.tsx` — 13.278 B; production/tooling
- [ ] `tests/cloudflare/cf06-erasure-worker-config.node.mjs` — 13.165 B; test/fixture
- [ ] `tests/cloudflare/cf03-guest-registration-recovery.node.mjs` — 13.114 B; test/fixture
- [ ] `tests/catalog/catalog_resolution_pipeline.test.ts` — 13.106 B; test/fixture
- [ ] `tests/training/sessions/training_session_ui_deletion-safety.test.tsx` — 13.087 B; test/fixture
- [ ] `tests/storage/archive/storage_bootstrap_integrity.test.ts` — 13.074 B; test/fixture
- [ ] `tests/storage/recovery/bufferedWriterEvidence_recovery.test.tsx` — 13.065 B; test/fixture
- [ ] `tests/sync/sync_ui_workloads.test.tsx` — 13.021 B; test/fixture
- [ ] `tests/analytics/analytics.test.ts` — 13.018 B; test/fixture
- [ ] `tests/stress/catalog/tier5_adversarial_guest_catalog_lifecycle.test.ts` — 12.973 B; test/fixture
- [ ] `tests/cloudflare/cf03-session-logout.node.mjs` — 12.963 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateGuestTransferD1Delivery.ts` — 12.952 B; production/tooling
- [ ] `src/hooks/workout/workoutSessionPreparation.ts` — 12.909 B; production/tooling
- [ ] `src/components/Training/planning/TrainingPlanning.tsx` — 12.897 B; production/tooling
- [ ] `tests/fixtures/firebaseReplica/db/db_account.ts` — 12.858 B; test/fixture
- [ ] `src/lib/sync/semanticProjection/metadata.ts` — 12.807 B; production/tooling
- [ ] `tests/isolated/portability/backup.test.ts` — 12.806 B; test/fixture
- [ ] `src/components/UI/KindeCandidateFitnessPanel.tsx` — 12.758 B; production/tooling
- [ ] `tests/isolated/catalog/catalogIntegrity.test.ts` — 12.750 B; test/fixture
- [ ] `e2e/account/guest-provisioning-interruption.spec.ts` — 12.738 B; test/fixture
- [ ] `tests/isolated/storage/transactionWriterRetry.test.ts` — 12.658 B; test/fixture
- [ ] `tests/isolated/sync/localPendingSequences.test.ts` — 12.644 B; test/fixture
- [ ] `tests/isolated/storage/secureArchiveRepository.test.ts` — 12.635 B; test/fixture
- [ ] `tests/isolated/sync/cloudReplicaTransport_claim.test.ts` — 12.631 B; test/fixture
- [ ] `tests/training/sessions/muscle_pain_tracking.test.tsx` — 12.611 B; test/fixture
- [ ] `tests/nutrition/nutrition_meal_editor_interactions.test.tsx` — 12.608 B; test/fixture
- [ ] `src/lib/auth/kindeCandidateGuestTransferHandoff.ts` — 12.569 B; production/tooling
- [ ] `tests/training/cycles/training_cycle_limits_regression.test.ts` — 12.555 B; test/fixture
- [ ] `tests/isolated/account/accountDeletion_encrypted_purge.test.ts` — 12.464 B; test/fixture
- [ ] `tests/emulator/transactionWriterIntegrity.test.ts` — 12.460 B; test/fixture
- [ ] `cloudflare/api/replica-maintenance.mjs` — 12.432 B; production/tooling
- [ ] `src/lib/sync/kindeCandidateOwnerBootstrap.ts` — 12.418 B; production/tooling
- [ ] `tests/portability/settings_backup_missing_local_source.test.tsx` — 12.412 B; test/fixture
- [ ] `src/components/Training/muscleModelPaths/FrontUpperPaths.tsx` — 12.379 B; production/tooling
- [ ] `src/components/Data/data-fields.css` — 12.375 B; production/tooling
- [ ] `tests/isolated/sync/cloudflareAccountKeyCandidate.test.ts` — 12.333 B; test/fixture
- [ ] `tests/cloudflare/cf06-production-d1-migration.node.mjs` — 12.331 B; test/fixture
- [ ] `src/contexts/auth/kindeCandidateReplicaSessionActions.ts` — 12.322 B; production/tooling
- [ ] `tests/isolated/sync/kindeCandidateStagedReceiptRecovery.test.ts` — 12.263 B; test/fixture
- [ ] `tests/cloudflare/cf02-documents-retirement.node.mjs` — 12.201 B; test/fixture
- [ ] `tests/account/guest/legacyGuestPurgeRecoveryCases.tsx` — 12.197 B; test/fixture
- [ ] `tests/isolated/health/consentEpochRecovery.test.ts` — 12.190 B; test/fixture
- [ ] `tests/training/sessions/session_set_menu_features.test.tsx` — 12.160 B; test/fixture
- [ ] `src/components/Training/ExerciseSearchDropdown.tsx` — 12.130 B; production/tooling
- [ ] `src/lib/auth/kindeCandidateGuestTransferCompletion.ts` — 12.127 B; production/tooling
- [ ] `e2e/pwa/offline.spec.ts` — 12.126 B; test/fixture
- [ ] `tests/ui/data/sleep_duration_enhancements.test.tsx` — 12.123 B; test/fixture
- [ ] `src/types.ts` — 12.121 B; production/tooling
- [ ] `tests/sync/sync_ui_toast.test.tsx` — 12.113 B; test/fixture
- [ ] `src/lib/sync/cloudReplicaRetirementRecovery.ts` — 12.099 B; production/tooling
- [ ] `tests/isolated/storage/secure_archive_migration.test.ts` — 12.082 B; test/fixture
- [ ] `tests/isolated/sync/kindeCandidateDeviceContinuity.test.ts` — 12.027 B; test/fixture
- [ ] `src/lib/sync/secureArchiveMigration.ts` — 12.020 B; production/tooling
- [ ] `tests/cloudflare/cf05-consent-status-gate.mjs` — 12.004 B; test/fixture

## Stato delle modifiche candidate

- Branch unico `REFR-monolith-audit-20261209`; nessun merge o deploy autorizzato.
- Refactoring incrementale della sola suite guest→Kinde; non considerare conclusa l'analisi di tutti i file.
- `package.json` e `package-lock.json`: incremento minor necessario per il gate candidato, a partire dalla versione base 2.974.0; rivalidare se `main` avanza.
- Le prime analisi delle sei voci non certificano la correttezza runtime: i risultati sono limitati all'esame del codice e ai conteggi indicati.

## Criteri di completamento

- [ ] Ispezionare semanticamente ciascun candidato, iniziando dai più rischiosi e impattanti, non semplicemente in ordine di byte.
- [ ] Esaminare anche i file sotto soglia e i chiamanti/contratti quando emergono segnali di monoliticità.
- [ ] Eseguire ogni refactoring solo dopo esame di comportamento esistente, failure path, runner, fixture e regressioni pertinenti.
- [ ] Bump semver richiesto prima di CI finale; controlli exact-SHA, `Canonical Verification`, CodeQL ed eventuale review secondo regole correnti.
- [ ] Nessun merge, deploy o intervento Production autorizzato da questo audit.
