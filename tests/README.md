# Organizzazione delle suite di test

**Contratti:** [AGENTS.md](../AGENTS.md) e [Verifica CI](../.agents/rules/ci-verification.md). Il gate completo resta `npm run verify:m8` oppure la CI equivalente sullo SHA esatto; le suite isolate non sono sostituibili dai test jsdom.

## Dove collocare un test

La **responsabilità funzionale** determina la cartella, mentre il **runner** determina l'ambiente e il gate. Evitare una cartella per singolo test o per milestone temporanea. La sola presenza di fixture condivise non rende una suite trasversale: conta il contratto verificato dalle asserzioni.

| Area | Cartella | Responsabilità |
| --- | --- | --- |
| Account | `account/auth/`, `account/guest/`, `account/deletion/` | Accesso, guest, ciclo di vita e cancellazione |
| Analytics | `analytics/` | Calcoli, grafici e worker |
| Catalogo | `catalog/` | Catalogo, risoluzione e paginazione |
| Dominio | `domain/` | Operazioni business e invarianti |
| Consenso salute | `health/` | Autorizzazioni, revoca, diritti ed erasure |
| Portabilità | `portability/` | Backup, esportazione JSON/CSV e importazione |
| Schema | `schema/` | Validazione, compatibilità e sanitizzazione |
| Persistenza | `storage/` | IndexedDB, vault, bozze e recupero |
| Sincronizzazione | `sync/` | Merge fra schede ospite, conflitti e chiavi cloud |
| Integrazione trasversale | `system/` | Scenari che attraversano più aree funzionali |
| Ambiente test | `tooling/` | Isolamento e configurazione degli strumenti E2E |
| Nutrizione | `nutrition/` | Alimenti, pasti, pianificazione e UI |
| PWA | `pwa/` | Registrazione, aggiornamenti e lifecycle |
| Allenamento | `training/` | Cicli, esercizi, sessioni e pianificazione |
| Interfaccia | `ui/` | Navigazione, temi, accessibilità e impostazioni |
| Runner stress | `stress/` | Regole di stile ricavate dal sorgente, selezionate per nome |
| Runner specializzati | `isolated/`, `cloudflare/`, `fuzz/`, `hardening/` | Mantengono i propri setup e criteri di discovery |

La radice di `tests/` contiene soltanto fixture e setup condivisi: **nessun file `.test.*` o `.spec.*` deve essere collocato direttamente qui**. `test:discovery` verifica anche questo vincolo. I test co-locati in `src/` restano vicini al modulo quando utile. I test browser sono organizzati per funzionalità in `e2e/`; le fixture condivise restano alla radice della stessa directory.


## Sottocartelle per i gruppi numerosi

- `training/`: `cycles/`, `sessions/`, `routines/`, `exercises/`, `history/` e `shared/`.
- `ui/`: `navigation/`, `home/`, `data/`, `history/`, `settings/`, `visual/` e `lifecycle/`.
- `storage/`: `archive/`, `drafts/`, `recovery/`, `sync/` e `state/`.
- `system/`: solo `integration/`, con i flussi che attraversano più domini e le viste comuni senza dati; i test di una sola funzionalità appartengono al dominio corrispondente.
- `isolated/` e `stress/` conservano i runner specializzati, ma distinguono anche i domini funzionali nelle sottocartelle. In `stress/` resta solo `stress/ui/`: le altre prove sono diventate casi mirati nelle cartelle della rispettiva funzionalità, dove vanno aggiunti anche i nuovi casi limite. I test `.tsx` isolati continuano a usare jsdom; le suite `.ts` Node mantengono il proprio setup.
- Un file prende il nome da ciò che prova, non dal lavoro che lo ha introdotto (milestone, audit, redesign, sigle di correzioni). Fanno eccezione i file `m7_*`, `m8_*` e `cfNN-*` citati uno per uno dai comandi obbligatori.
- `e2e/`: `account/`, `health/`, `storage/`, `pwa/` e `ui/`. `fixtures.ts`, `pwa-upgrade-fixtures.ts`, `guest-onboarding.ts` e `storage-write-barrier.ts` restano condivisi nella radice di `e2e/`.

Le suite native Cloudflare `cf02-documents*.node.mjs` separano ricevute, commit/documenti, validazione HTTP/SQL e confini di autorizzazione. La fixture `cf02-documents-fixture.mjs` applica **tutte le migrazioni correnti** di D1 applicativa e del registro indipendente a database sintetici; una regressione verifica anche i trigger di revoca preliminare (`0003`) e cutoff di cancellazione (`0004`): non va sostituita con uno schema ridotto. Ogni file `.node.mjs` deve comparire in `test:pwa:m7`, così `test:discovery` ne verifica l'assegnazione e nessun gruppo viene omesso dal runner.

Per l'erasure Kinde CF-06, le suite native `cf06-kinde-erasure-{target,sweep,provider,enqueue}.node.mjs` suddividono le responsabilità mantenendo il medesimo boundary di produzione. La fixture `cf06-kinde-erasure-fixture.mjs` usa lo schema D1 applicativo e Recovery **canonico completo**, inclusi i trigger, senza sostituire i vincoli SQL con mock permissivi. Tutti e quattro i file di test devono restare esplicitamente registrati in `test:pwa:m7`; la fixture non è una suite indipendente.

`test:discovery` verifica le assegnazioni ai runner, il posizionamento delle suite numerose e i percorsi reali delle 24 diagnostiche Stryker. Per le prove reali di aggiornamento PWA, la discovery richiede un solo shard per caso: Chromium per ospite, Chromium e WebKit mobile per P4. In locale il runner compila le build extra solo se `--list` trova i casi pertinenti; in CI le riusa dall'artefatto exact-SHA. Un elenco illeggibile blocca la prova. Le suite di calcolo puro selezionate in `tests/analytics/`, `src/lib/calc/` e `src/lib/utils/` sono assegnate al runner Node `test:isolated` per evitare il setup del runner jsdom con dipendenze provider; `test:discovery` ne blocca la duplicazione o la ricaduta nel runner generale. La selezione è esplicita: aggiungere una suite richiede verifica delle dipendenze indirette prima di cambiarne il runner. La CI esegue `test:isolated` nello shard dedicato `isolated`, distinto dal job `core` e dai quattro shard Vitest generalisti. L'aggregato `Canonical Verification` ne richiede comunque il successo. La discovery Vitest/Playwright verifica ogni runner con concorrenza limitata e rifiuta omissioni, errori e assegnazioni multiple.

## Invarianti degli spostamenti

- Spostare gruppi funzionali, aggiornando **tutti** gli import relativi, i mock e i percorsi citati in script, configurazioni e documentazione.
- Preservare i nomi `challenger_*`, `*adversarial*` e `*stress*` quando determinano il runner stress. Non spostare suite Node nel runner jsdom o viceversa.
- Conservare le fixture condivise (`setup.tsx`, `secureVaultFixture.ts` e altre) in un punto comune, senza duplicarle.
- Per suite lunghe con fixture e stato critici condivisi, usare gruppi `describe` per ciclo di vita anziché duplicare setup e mock in più file senza una necessità dimostrata.
- Il runner generale è `npm run test`. I vecchi alias `test:unit`/`test:integration` sono stati rimossi perché dividevano per percorso (`src/` e `tests/`), non per tipo reale di test.
- `test:discovery` deve dimostrare che ogni test è assegnato una sola volta; `test:coverage:critical` deve conservare la selezione critica indipendentemente dalla profondità della cartella.
- Dopo ogni gruppo, verificare lint, TypeScript, test normativi, suite dedicate e CI canonica. Non ridurre asserzioni, coverage o controlli per agevolare il riordino.

## Vincoli da sapere

- **Suite Node pure:** l'elenco sta in tre file da aggiornare insieme: `tests/runner/pureNodeSuitePaths.ts`, `scripts/check-test-discovery.mjs`, `scripts/test-discovery-regressions.mjs` (due liste).
- **File da non rinominare:** `tests/account/deletion/m7_*`, `tests/domain/m8_domain_operations`, `tests/isolated/domain/m8_domain_commit` e `tests/cloudflare/*.node.mjs`, elencati uno a uno in `package.json`. I file normativi richiesti da `scripts/check-m5-test-quality.mjs` non si cancellano.
- **Pannelli caricati in ritardo (lazy):** importarli in testa al file di test, altrimenti con una CI lenta il primo caricamento consuma l'attesa.
- **`act`:** mai `await findBy…` dentro `act`, non trova nulla; un evento lanciato fuori da `act` non è ancora elaborato.
- **Controlli negativi:** un'azione può non fare nulla solo perché nella preparazione mancano dati o archivio aperto. Provare sempre che il test fallisca togliendo la protezione.
- **Stryker:** con jsdom è troppo lento, usarlo solo sulle suite Node.
- **Durata della CI:** se gli shard E2E si allungano, riequilibrare `SHARD_WEIGHTS` in `scripts/e2e-safari-workers.mjs` con le durate reali dei gruppi Playwright.
