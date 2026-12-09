# REFR — seconda passata sui moduli critici (9 dicembre 2026)

> Report incrementale in `docs/audits/`, non contratto normativo né attestato runtime.
> Base GitHub verificata: `main` `40f941bdd57e1f6e20dd66363317f1a1000dd1c5`.
> Branch: `REFR-critical-modules-audit-20261209`. Le evidenze candidate devono essere rivalidate sullo SHA esatto finale della PR.

## Scopo, rischio e confini

Classificazione: **CRITICAL** per ripristino bozze/consenso device, causalità distribuita, journal e cancellazione account; **SENSITIVE** per l'organizzazione delle relative suite con schema D1 sintetico. Nessuna modifica diretta a Production, schema D1, protocolli persistiti, trasporti o gate autorizzativi. Il fitness cloud rimane candidato e NO-GO.

Criterio: conservare percorsi API e import pubblici, dati cifrati, owner/consenso, fail-closed, collisioni multitab, tombstone, idempotenza e test normativi. Non dichiarare miglioramenti prestazionali senza misure.

## 1. `tests/cloudflare/cf06-kinde-erasure-target.node.mjs`

**Problema confermato:** suite 2.013 righe/52 casi che mescola cifratura del target Kinde, accettazione erasure, scheduler e Recovery, provider management e inactivity. Il setup SQL sintetico era condiviso nello stesso file, non da duplicare nei runner.

**Modifiche candidate:**
- `cf06-kinde-erasure-target.node.mjs` — target e richiesta (14 test).
- `cf06-kinde-erasure-sweep.node.mjs` — job applicativo/scheduler/Recovery (18 test).
- `cf06-kinde-erasure-provider.node.mjs` — finalizzazione, provider e attestazione della cancellazione (11 test).
- `cf06-kinde-erasure-enqueue.node.mjs` — inattività e protezione dello scanner (9 test).
- `cf06-kinde-erasure-fixture.mjs` — D1, contesti sintetici e attestazioni condivise.

Sono mantenuti **52 dichiarazioni `void test()`**. Nessuna asserzione modificata intenzionalmente. `test:pwa:m7` nomina espressamente ogni nuovo file .node.mjs. Verificare che test discovery, setup/scope e quota fault injection restino equivalenti alla versione originale; il solo conteggio non prova che i test vengano eseguiti.

## 2. `src/store/slices/createSyncSlice.ts`

**Problemi confermati:** due guardie di account deletion collocate nel dispatcher di salvataggio, oltre alla duplicazione esatta della riconciliazione Zustand per esito `ok` e `local-pending`.

**Modifiche candidate:** `syncDeletionGuards.ts` contiene le due guardie originali (owner, guest, marker corrotto, recovery view); la slice le richiama senza cambiare la lettura delle sessioni. I rami `ok` e `local-pending` condividono la stessa riconciliazione tramite `readLocal`. Non sono state modificate le semantiche di cancellazione, invalidazione sessione, cache, errori, debounce o queue, e la slice conserva la responsabilità del suo lifecycle.

**Osservazione:** la coda con timer/pending/active/running è una sola fonte di stato per il salvataggio. Una separazione più radicale richiede prove su concorrenza, reset, store instance e retry; non va perseguita soltanto per ridurre le righe.

## 3. `src/lib/sync/workoutDeviceIntent.ts`

**Problema confermato:** il file combinava parser strict/validation dei record e inventario delle copie con le scritture sincrone e i percorsi di recovery IndexedDB.

**Modifiche candidate:** il nuovo `workoutDeviceIntentRecords.ts` raccoglie parsing, verifica epoca del consenso, identità dell'intento, lettura dello snapshot e inventory delle witness. Il modulo esistente conserva gli export pubblici via re-export, la scrittura private-slot-first, il journal atomico, la rimozione dell'ancestry soltanto provata e i fence sessione; la logica di lettura spostata non introduce writer paralleli.

**Rischio da verificare:** una lettura diversa di marker corrotti o generazioni di consenso potrebbe causare perdita di dati; sono obbligatorie suite su reload/corruzione/multitab e collisioni.

## 4. `src/lib/sync/semanticProjection/apply.ts`

**Problema confermato:** il replay causale conteneva in un unico file normalizzazione business, scrittura di campi/payload di ordinamento, concorrenza e riconciliazione dei discendenti.

**Modifiche candidate:**
- `applyDocument.ts`: normalizzazione dei documenti, lettura e applicazione dei valori vincitori, con chiavi business e ordine keyed.
- `applyCausalCandidates.ts`: stamp, delete barrier, guard, filtraggio candidati causali, conflitti, mantenimento dei discendenti.
- `apply.ts`: coordinamento del replay, frontier, metadata e post-normalizzazione.

Sono stati conservati gli algoritmi originali nel corpo delle funzioni estratte. La verifica deve coprire convergenza di ordini diversi, hidden candidates, tombstone e anti-resurrection, senza confondere equivalenza statica e correttezza semantica runtime.

## Verifiche e residui

- [x] Lettura del file originario, identificazione dei confini, controllo delle API coinvolte e lettura dei contratti pertinenti.
- [x] Inventario degli export e verifica di mantenimento dei 52 test CF-06 prima/dopo.
- [x] Aggiornamento del comando esplicito `test:pwa:m7` per includere tutti i file .node.mjs.
- [ ] Typecheck/lint e test di regressione sullo **SHA finale** (non ancora attestati da questo documento).
- [ ] `Canonical Verification`, `CodeQL`, discovery, E2E e gate richiesti sullo SHA candidato.
- [ ] Valutazione delle evidenze contrarie e controllo del diff finale a CI conclusa.
- [ ] Proseguire con altri file dell'inventario monolitico: l'audit dei 1.664 file della baseline iniziale resta **PARZIALE**.

Il merge della PR precedente #1754 sullo SHA `40f941bdd57e1f6e20dd66363317f1a1000dd1c5` è distinto da questa seconda fase. Questo report non costituisce autorizzazione al merge, al deploy o all'esecuzione di cancellazioni.
