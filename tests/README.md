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
| Controlli residui | [Contratto specialistico](../.agents/rules/residual-provider-checks.md) | Suite isolate ancora obbligatorie; non destinazione per nuove funzioni Kinde/D1 |
| Consenso salute | `health/` | Autorizzazioni, revoca, diritti ed erasure |
| Portabilità | `portability/` | Backup, esportazione JSON/CSV e importazione |
| Schema | `schema/` | Validazione, compatibilità e sanitizzazione |
| Persistenza | `storage/` | IndexedDB, vault, bozze e recupero |
| Sincronizzazione | `sync/` | Merge, replica, conflitti e chiavi cloud |
| Integrazione trasversale | `system/` | Scenari che attraversano più aree funzionali |
| Ambiente test | `tooling/` | Isolamento e configurazione degli strumenti E2E |
| Nutrizione | `nutrition/` | Alimenti, pasti, pianificazione e UI |
| PWA | `pwa/` | Registrazione, aggiornamenti e lifecycle |
| Allenamento | `training/` | Cicli, esercizi, sessioni e pianificazione |
| Interfaccia | `ui/` | Navigazione, temi, accessibilità e impostazioni |
| Runner stress | `stress/` | Test adversarial e di carico selezionati per nome |
| Runner specializzati | `isolated/`, `emulator/`, `fuzz/`, `recovery/`, `gc/`, `hardening/` | Mantengono i propri setup e criteri di discovery |

La radice di `tests/` contiene soltanto fixture e setup condivisi: **nessun file `.test.*` o `.spec.*` deve essere collocato direttamente qui**. `test:discovery` verifica anche questo vincolo. I test co-locati in `src/` restano vicini al modulo quando utile. I test browser sono organizzati per funzionalità in `e2e/`; le fixture condivise restano alla radice della stessa directory.


## Sottocartelle per i gruppi numerosi

- `training/`: `cycles/`, `sessions/`, `routines/`, `exercises/`, `history/` e `shared/`.
- `ui/`: `navigation/`, `home/`, `data/`, `settings/`, `visual/` e `lifecycle/`.
- `storage/`: `archive/`, `drafts/`, `recovery/`, `sync/` e `state/`.
- `system/`: `integration/` e `regressions/`. Conservare soltanto flussi che attraversano più domini e verifiche comuni di tolleranza agli errori; i test di una sola funzionalità appartengono al dominio corrispondente.
- `isolated/` e `stress/` conservano i runner specializzati, ma distinguono anche i domini funzionali nelle sottocartelle (`stress/storage/`, `stress/sync/`, `stress/schema/`, `stress/nutrition/`, `stress/training/`, `stress/ui/` e gli altri domini pertinenti). I test `.tsx` isolati continuano a usare jsdom; le suite `.ts` Node mantengono il proprio setup.
- Le vecchie raccolte per milestone (`R1–R6`, `M1–M4`, `Worker`) sono state ricollocate per funzionalità, mantenendo i nomi dei singoli casi per la tracciabilità. Non ricreare nuovi raggruppamenti storici.
- `e2e/`: `account/`, `health/`, `storage/`, `pwa/` e `ui/`. `fixtures.ts`, `pwa-upgrade-fixtures.ts`, `guest-onboarding.ts` e `storage-write-barrier.ts` restano condivisi nella radice di `e2e/`.

Le suite native Cloudflare `cf02-documents*.node.mjs` separano registrazione e controllo replica, retirement, verifica delle ricevute e prova di non-commit, commit/documenti, validazione HTTP/SQL e confini di autorizzazione. La fixture `cf02-documents-fixture.mjs` applica **tutte le migrazioni correnti** di D1 applicativa e del registro indipendente a database sintetici; una regressione verifica anche i trigger di revoca preliminare (`0003`) e cutoff di cancellazione (`0004`): non va sostituita con uno schema ridotto. Ogni file `.node.mjs` deve comparire in `test:pwa:m7`, così `test:discovery` ne verifica l'assegnazione e nessun gruppo viene omesso dal runner.

Per l'erasure Kinde CF-06, le suite native `cf06-kinde-erasure-{target,sweep,provider,enqueue}.node.mjs` suddividono le responsabilità mantenendo il medesimo boundary di produzione. La fixture `cf06-kinde-erasure-fixture.mjs` usa lo schema D1 applicativo e Recovery **canonico completo**, inclusi i trigger, senza sostituire i vincoli SQL con mock permissivi. Tutti e quattro i file di test devono restare esplicitamente registrati in `test:pwa:m7`; la fixture non è una suite indipendente.

`test:discovery` verifica le assegnazioni ai runner, il posizionamento delle suite numerose e i percorsi reali delle 25 diagnostiche Stryker. Verifica anche che **entrambi** i test reali di aggiornamento PWA (guest e Kinde) siano selezionati una sola volta da uno shard Chromium, senza fissare il numero di shard. Il runner rileva gli effettivi test con Playwright `--list` e compila la seconda build solo negli shard che contengono almeno uno dei due percorsi; un elenco non leggibile blocca l'esecuzione, senza dedurre il risultato da una precedente assegnazione. Le suite di calcolo puro selezionate in `tests/analytics/`, `src/lib/calc/` e `src/lib/utils/` sono assegnate al runner Node `test:isolated` per evitare il setup del runner jsdom con dipendenze provider; `test:discovery` ne blocca la duplicazione o la ricaduta nel runner generale. La selezione è esplicita: aggiungere una suite richiede verifica delle dipendenze indirette prima di cambiarne il runner. La CI esegue `test:isolated` nello shard dedicato `isolated`, distinto dal job `core` e dai quattro shard Vitest generalisti. L'aggregato `Canonical Verification` ne richiede comunque il successo. La discovery Vitest/Playwright verifica ogni runner con concorrenza limitata e rifiuta omissioni, errori e assegnazioni multiple. `test:ci` esegue la suite Vitest generale una sola volta; non sostituisce né il gate `verify:m8` né le suite dedicate.

## Invarianti degli spostamenti

- Spostare gruppi funzionali, aggiornando **tutti** gli import relativi, i mock e i percorsi citati in script, configurazioni e documentazione.
- Preservare i nomi `challenger_*`, `*adversarial*` e `*stress*` quando determinano il runner stress. Non spostare suite Node nel runner jsdom o viceversa.
- Conservare le fixture condivise (`setup.tsx`, `secureVaultFixture.ts`, `domainCalculationContracts.ts` e altre) in un punto comune, senza duplicarle.
- Per suite lunghe con fixture e stato critici condivisi, usare gruppi `describe` per ciclo di vita anziché duplicare setup e mock in più file senza una necessità dimostrata.
- Il runner generale è `npm run test`. I vecchi alias `test:unit`/`test:integration` sono stati rimossi perché dividevano per percorso (`src/` e `tests/`), non per tipo reale di test.
- `test:discovery` deve dimostrare che ogni test è assegnato una sola volta; `test:coverage:critical` deve conservare la selezione critica indipendentemente dalla profondità della cartella.
- Dopo ogni gruppo, verificare lint, TypeScript, test normativi, suite dedicate e CI canonica. Non ridurre asserzioni, coverage o controlli per agevolare il riordino.
