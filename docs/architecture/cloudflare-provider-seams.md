# CF-01 / ADR-4 — confini fra dominio, vault e provider

**Autorità:** [AGENTS.md](../../AGENTS.md) e contratti specialistici. Questa decisione architetturale non attesta il runtime o autorizza il fitness pubblico. Per priorità, readiness e GO usare la [guida operativa](../operations/current-guide.md) e i [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti).

## Struttura approvata, minima e incrementale

1. **Dominio:** un'unica implementazione di operazioni business, proiezione, schema, clock causali, AEAD e parsing, senza dipendenze da UI, rete o provider. `npm run test:domain-boundary:m8` verifica la direzione degli import (`src/lib` e store mai verso la UI, moduli di calcolo e schemi senza React o persistenza) e l'assenza di cicli.
2. **Vault:** archivio owner-scoped, chiave device indipendente e journal IndexedDB durevole, con lock/replay/ACK transazionale. Non sostituire owner o chiavi a seguito di errori.
3. **Porte per responsabilità:** sessione e consenso, ADK effimera, lettura alla revisione corrente, commit e ricevuta P4, diritti/erasure e catalogo. Niente adapter generici opzionali o fallback fra provider.
4. **Composizione:** guest locale e account Kinde verificato hanno capability distinte; un toggle UI non concede grant o chiave. Nessun doppio writer.
5. **Manutenzione:** conservare formati realmente supportati e regressioni pertinenti. Rimuovere dipendenze o suite solo con censimento di chiamanti, import dinamici, workflow e prova di copertura equivalente; nessuna compatibilità pre-lancio.

## Censimento: comportamento osservabile e sostituibilità

| Responsabilità | Percorso corrente o candidato | Invariante |
| --- | --- | --- |
| UI / principal | [main.tsx](../../src/main.tsx), [App.tsx](../../src/App.tsx), [lifecycle fitness](../../src/contexts/auth/useKindeCandidateFitnessLifecycle.ts) | Guest e account Kinde fitness nella baseline aperta; modalità e ammissione v2 selezionate e verificate separatamente |
| Operazioni device | [realm](../../src/lib/auth/kindeCandidateFitnessRealm.ts), [writer](../../src/lib/auth/kindeCandidateDomainIntent.ts) | Guest offline; account online → transazione vault → pending di recupero per owner → ricevuta verificata; nessun writer offline account |
| Sincronizzazione account P4 | [trasporto](../../src/lib/sync/onlineSessionTransport.ts), [intenti locali V6](../../src/lib/sync/onlineSessionLocal.ts), [transazione D1](../../cloudflare/api/online-session-store.mjs) | Scansione completa con revisione verificata, controllo atomico della revisione e ricevuta vincolata al singolo intento |
| Chiavi e consenso | [accesso ADK](../../src/lib/sync/cloudflareAccountKeyCandidate.ts), [Worker chiavi](../../cloudflare/api/cloud-key-worker.mjs), [session gate](../../cloudflare/auth/session-gate.mjs) | Sessione, CSRF, generazione, consenso; ADK account online distinta dalla chiave device, non persistita in singleton/IndexedDB/DTO |
| Autorizzazione, erasure, Recovery | [route policy](../../cloudflare/api-route-policy.mjs), [Worker SQL](../../cloudflare/api/worker.mjs), [registro indipendente](../../cloudflare/recovery/), [job](../../cloudflare/jobs/) | Enforcement Worker+SQL, recovery anti-resurrection indipendente; nessun cron o DELETE Production senza mandato e prove |
| Catalogo, hydration e portabilità | [catalogo statico](../../src/lib/catalog/staticCatalogAdapter.ts), [backup device](../../src/lib/db/deviceBackupSnapshot.ts), [backup account](../../src/lib/auth/kindeCandidatePortableBackup.ts) | Reader espliciti, copertura e provenienza dichiarate; dati corrotti/incompleti non equivalgono a archivio vuoto |

## Continuità della shell approvata (28/11, decisione PO 12/12/2026)

Preservare la presentazione e l'UX pre-migrazione secondo il [Design System](../../.agents/rules/design-system.md). Riutilizzare le viste originali e il dominio per guest/account, con adapter owner-scoped distinti per lettura e scrittura. Un confine di sicurezza non richiede un'interfaccia grafica alternativa; i prototipi isolati di migrazione non sono il design finale. La navigazione Allenamento / Nutrizione / Dati non deve perdere draft o timer; durante recheck i dati restano invisibili, i componenti che non devono trattenere stati obsoleti vengono rimontati, e alla perdita della sessione/owner il realm è smontato. Verificare il comportamento sullo SHA effettivo: parità di navigazione non equivale a readiness.

## Confine recupero errori del frontend pubblico

`ErrorBoundary` usa il purge locale guest con conferma, sessione/epoch, lock, revoca e verifica dei byte rimossi. Il reset account richiede l'adapter esplicito `purgeAuthenticatedLocalData`; in sua assenza fallisce preservando i dati. Nessun trasporto estraneo al realm è caricato come fallback. Verificare closure degli import eager e differiti, bundle e runtime separatamente.

## Confine impostazioni pubbliche

`useGuestSettings` e `GuestHealthConsentSuspended` trattano solo guest. `useArchiveTransfers` riceve un reader esplicito, per guest esclusivamente `collectDeviceBackupSnapshot`; rifiutare richieste cloud prima dell'import. Il candidato account gestisce sessione, consenso, diritti, logout, erasure e backup con capability dedicate. Preservare owner/epoch dopo ogni attesa, nessuna riaccettazione automatica.

## Matrice di prove e ordine di lavoro

- [Import boundary](../../tests/isolated/sync/kindeCandidateImportBoundary.test.ts) e [guest journal](../../tests/isolated/sync/guestJournalTransportBoundary.test.ts): confinamento, anche dei chunk asincroni. Distinguere grafo sorgente, bundle effettivo e comportamento distribuito.
- [Archivio e intenti P4](../../tests/isolated/sync/onlineSessionLocal.test.ts) e [Worker P4](../../tests/cloudflare/cf02-online-session-candidate.mjs): revisione, commit atomico, risposta persa e sicurezza di sessione.
- [ADR-2](cloudflare-trust-boundaries.md): rifiuti server, race A→B→A, revoca, diritti, cancellazione e Recovery.
- Esercitare Kinde → consenso → vault/ADK → intento V6 → commit D1 → ricevuta e rilettura. Verificare che un login da un secondo dispositivo sostituisca la sessione precedente. Usare fixture locali/CI e le verifiche di rilascio indicate nella guida operativa.

Preservare tutti i gate obbligatori, inclusi il controllo anti-reintroduzione delle sorgenti dismesse, il prototipo CF-00 locale e i controlli analytics/privacy. Nessun ripristino di ambienti remoti di test, seed o deploy automatico di risorse. Le informative e l'effettiva configurazione di Web Analytics vanno allineate nel percorso compliance dedicato. Per manutenzione delle verifiche residue leggere il contratto specialistico **solo se pertinente al mandato**, non per il normale sviluppo. Lo storico è già in Git; non recuperarlo per ricostruire il piano corrente.

[Guida operativa](../operations/current-guide.md).
