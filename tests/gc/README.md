# M4 Causal Metadata / Tombstone-Subtree GC

**Contesto:** [AGENTS.md](../../AGENTS.md) governa processo e autorizzazioni; [Verifica CI](../../.agents/rules/ci-verification.md) definisce il gate canonico corrente `npm run verify:m8` o CI equivalente exact-SHA. I comandi delle milestone sotto sono subset diagnostici, non il gate finale.

M4 reduces sync metadata without inventing a time-based safety rule.

Run the dedicated suite:

```bash
npm run test:gc
```

Run the complete M4 gate:

```bash
npm run verify:m4
```

## What is collected

A deleted ancestor field is a hierarchical causal barrier. Under Sync Protocol 3, a descendant `FieldStamp` may be removed only when the ancestor's persisted delete barrier (`deleteClock`, or the terminal tombstone event clock) componentwise covers the descendant winner clock, its entire deleteClock and every hidden candidate clock. A terminal delete barrier may include concurrent deletes absent from its immutable winner clock; checking the winner alone can erase an unobserved remove-wins event.

`FieldStamp.clock` is the immutable event clock of the winner. A blocked contender advances only the cumulative document frontier `SyncMeta.clock`; it must not mutate the ancestor winner clock and thereby manufacture a false proof of subtree subsumption. Recreation can change the visible winner while the remove-wins delete barrier remains available for future arbitration.

Compaction is deterministic and idempotent. Zero-valued vector entries are canonicalized away because missing and zero coordinates are equivalent in vector comparisons.

## Terminal GC under Protocol 3

M4's age-based prohibitions remain unchanged: terminal tombstones are never collected because they are old. Protocol 3 can retire them only when the stable frontier — the componentwise minimum of every active replica checkpoint — covers the winner, delete barrier and hidden candidates.

Replica membership is bounded to 16 slots. Expired/retired generations are fenced; slot reuse increments generation and continues the slot sequence. This is what makes removal of a stable terminal barrier safe against a stale device returning later.

With Protocol 3 as the first-account baseline, a client never turns terminal GC into a physical remote delete. If the last field disappears, the writer persists an empty business shell in the current `_sealed` format, with `_schemaVersion` + `_sync.writer` so the transition remains attributable to the active replica generation.
## Required properties

The M4 suite checks:

- terminal tombstones remain without a stable frontier and are retired only when the stable frontier covers their complete causal state;
- descendants are removed only when the ancestor delete barrier covers the winner clock, the entire descendant delete barrier and all hidden candidates;
- concurrent/unobserved descendants remain;
- bounded replica coordinates remain monotone; retired generations cannot publish stale journals;
- compaction is idempotent and deterministic;
- stale, concurrent, delete, recreation and out-of-order future deliveries produce the same business state and compacted causal state from original vs already-compacted metadata;
- the isolated transport write boundary persists compacted `_sync`, returns the same causal state to acknowledgement, and keeps a fenced empty shell instead of issuing a physical delete;
- the isolated authorization boundary fences stale replica generations and reject retired Protocol 1/2 writers from the first-account baseline onward.

These are shared causal properties and isolated transport regressions; the Worker/D1 candidate needs its own SQL, receipt and runtime evidence.
