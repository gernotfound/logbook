# Distributed Property Fuzzing — TheLogBook

**Ambito:** fuzz della regola di unione “vince l'ultima modifica”, seed e convergenza. Non sostituisce le prove del [writer account P4](account-online-sync.md).
**Non inferire:** un'unione corretta in memoria non prova consegna, persistenza o ricevute.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

## Scopo

Il fuzzing non sostituisce i test deterministici: genera molte varianti riproducibili degli stessi invarianti e deve fallire con un seed utilizzabile per una riproduzione esatta.

## Riproducibilità

La suite dedicata è:

```bash
npm run test:fuzz
```

Ogni scenario usa un PRNG deterministico interno. In caso di failure il report deve includere il seed. La riproduzione di un singolo caso usa:

```bash
LOGBOOK_FUZZ_SEED=<seed> npm run test:fuzz
```

Per cambiare il numero di casi senza cambiare la semantica dei generatori:

```bash
LOGBOOK_FUZZ_CASES=<n> npm run test:fuzz
```

**MUST:** nessun test fuzz può dipendere da `Math.random()`, dall'orologio o da ordine non deterministico esterno senza serializzare esplicitamente tale input nel seed/caso riproducibile.

## Invarianti

La suite `tests/fuzz/lastWriteFuzz.test.ts` esercita direttamente `mergeLastWrites()` e `stampEditTimes()`, la regola di unione dell'account e delle schede ospite, su profilo, schede e giorni generati:

1. **Un solo dispositivo** — l'unione applica esattamente le sue modifiche, cancellazioni comprese.
2. **Dati diversi** — le modifiche di più dispositivi a dati diversi restano tutte, in qualunque ordine arrivino.
3. **Stesso dato** — vince l'ultima scrittura, qualunque sia l'ordine di arrivo e anche con consegne ripetute.
4. **Giri successivi** — un giro che parte dai dati uniti nel precedente resta corretto.

**MUST (qualità dell'oracle):** il risultato atteso si deduce dal generatore (per ogni dato, il valore scritto per ultimo), senza richiamare o copiare la logica di unione. Due esecuzioni dello stesso algoritmo possono concordare su un risultato sbagliato.

Le prove sono in memoria: **non** eseguono transazioni remote, IndexedDB, autenticazione o consenso. Le schede ospite su IndexedDB sono in `tests/isolated/storage/localTabMerge.test.ts`; l'account nelle suite P4. Il solo esito verde del fuzz non certifica la sincronizzazione end-to-end.

## Gate

Il sottogate storico M2 è:

```bash
npm run verify:m2
```

Include, nell'ordine: lint, suite base, isolated, fuzz, stress/challenger, no-skips e build TypeScript/Vite.

Il gate canonico corrente è `npm run verify:m8` o la CI equivalente exact-SHA in [Verifica CI](ci-verification.md). `verify:m2` è un subset e non certifica il candidato attuale.

## Politica sui failure

Un seed che scopre una divergenza non deve essere semplicemente escluso. La classificazione ammessa è:

- production bug;
- generator bug / scenario impossibile secondo il protocollo;
- test oracle bug;
- infrastructure/flaky non deterministico.

Per production bug, aggiungere anche una regressione deterministica minima quando il caso può essere ridotto a una sequenza leggibile. Il seed originale può continuare a essere coperto dalla suite generativa.
