# CF-00 — banco di prova isolato Workers / D1 / hashing

Questo codice è un **prototipo di fattibilità**, non il backend di TheLogBook. Usa un proprietario sintetico fisso, ciphertext fittizio e tabelle `cf00_*`. Non legge né modifica account, dati o segreti reali. **Non è autorizzato a sostituire Firebase e non è un gate di rilascio Production.**

## Contratti provati

- `contract.mjs`: `D1Database.batch()` deve eseguire atomicamente una guardia che rifiuta revisione/consenso stantii. Un `UPDATE` su 0 righe non basta: il trigger SQLite solleva un errore che fa rollback dell'intero batch. La ricevuta conserva anche il `writer` sintetico oltre a revisione e consenso, così il chiamante può identificare una collisione di `batchId` confrontando i campi della ricevuta con la propria richiesta. **Limite:** in produzione l'identità della richiesta deve includere l'intero payload autenticato (o la sua impronta), non solo il percorso sintetico.
- `probe-worker.mjs`: default deny (404), accesso soltanto con `CF00_PROBE_ENABLED=true` e secret lungo almeno 32 caratteri. La classe Durable Object esegue esclusivamente hashing di un input sintetico, usando parametri **documentati OWASP**: scrypt `N=2^14,r=8,p=5`, PBKDF2-HMAC-SHA256 `600000`. Il risultato espone soltanto durata **wall-clock**, parametri e lunghezza dell'output, **non il tempo CPU del provider** né l'hash.
- La route diagnostica `/__cf00/password?algorithm=scrypt-lifecycle` sul Durable Object crea una credenziale sintetica con salt casuale e serializzazione versionata, poi verifica password corretta, errata, hash alterato, record malformato e salt nuovo. Non salva password né hash su D1 e **non** espone stringhe crittografiche nella risposta; è un test di primitivi hash/verify, non un login Better Auth. Rispetto all'allocazione CPU Free da 10ms del Worker HTTP, la scelta di isolare la KDF in un DO separa il lavoro costoso dalla richiesta edge. Una futura implementazione deve provare verifica utenti/Google/sessioni e costi DO e non deve condividere lo stesso ID globale di DO fra tutti gli account.
- Le route D1 rispondono `503 d1-binding-unavailable` prima di leggere o scrivere se il binding della versione attualmente servita non è presente. Il test remoto ripete **solo** l'inizializzazione sintetica idempotente, prima di qualunque scrittura; nessuna mutazione reale riceve retry alla cieca. Osservato in precedenza `TypeError` su `DB.prepare` dopo un readback `/health` positivo: possibile disallineamento temporaneo del deployment, non dimostrato il motivo infrastrutturale.
- La route protetta `/__cf00/write` riporta `queryMetrics` soltanto se `D1Database.batch()` fornisce metadati di righe lette/scritte e dimensione DB; se il runtime non li fornisce, restituisce `null` (mai contatori inventati). `/__cf00/plan` verifica il piano di tre query prefissate con `EXPLAIN QUERY PLAN`, senza SQL passato dall'esterno. Le misure di workerd locale NON sono quelle del provider remoto, e non misurano CPU di Workers.
- `tests/cloudflare/cf00-feasibility.node.mjs`: adapter minimale Node SQLite, test di conflitto serializzato, rollback, consenso, identità della ricevuta, default-deny e hashing senza output segreto. L'adapter Node usa operazioni SQLite sincrone: `Promise.allSettled` non rende le due scritture realmente contemporanee. L'adapter **non simula** la rete D1, il comportamento del servizio Cloudflare, CAS multi-PoP o il budget CPU di Workers Free.

## Esecuzione locale, senza Cloudflare

Usare **Node 24.x** (versione canonica del repository) e:

```sh
npm run test:cf00
npx wrangler@4.159.0 dev -c cloudflare/cf00/wrangler.local.jsonc --local
```

Per abilitare le route del Worker durante un test HTTP locale, creare un file non versionato `cloudflare/cf00/.dev.vars` contenente `CF00_PROBE_ENABLED=true` e `CF00_PROBE_SECRET=<segreto casuale di almeno 32 caratteri>`. Generarlo localmente, non inserirlo in Git, chat, issue o log. Lo script è inutilizzabile senza entrambe le condizioni.

Dopo l'avvio si possono inviare richieste POST, con header `x-cf00-secret`, agli endpoint `/__cf00/init`, `/__cf00/write`, `/__cf00/state`, `/__cf00/receipt`, `/__cf00/plan` e `/__cf00/password?algorithm=scrypt|pbkdf2|scrypt-lifecycle`. `/__cf00/init` azzera **solo** le righe del proprietario sintetico nelle tabelle `cf00_*`.

## Prova remota temporanea storica (Durable Object, senza credenziali)

Il precedente workflow PR-only CF-00 e il relativo runner **remoto** sono stati ritirati dopo la prova storica: non sono più eseguibili dalla CI. **Restano però attivi i test locali**: `npm run test:cf00` esegue `tests/cloudflare/cf00-feasibility.node.mjs` e `cf02-freshstart-bootstrap.node.mjs` ed è invocato da `test:pwa:m7` nel gate canonico. Non eliminare le fixture/prove CF-00 come se fossero prive di chiamanti; per ritirarle serve copertura equivalente nei veri boundary Workers/D1. La descrizione seguente conserva esclusivamente le caratteristiche e i limiti dell'esperimento svolto, senza indicare un percorso di test attivo. Il workflow usava `wrangler deploy --temporary` su un account Cloudflare effimero separato, senza il token, il dominio o i dati del proprietario. Un secret casuale è iniettato da file temporaneo con permessi stretti; il claim URL (credenziale bearer) resta catturato in memoria, mai stampato. Sono consentite solo poche richieste al Worker; la route D1 non è disponibile nella configurazione iniziale. Il test D1 crea poi un database sintetico con richiesta `--jurisdiction=eu`, ne richiede readback, e distribuisce un **secondo Worker temporaneo distinto**, con il binding D1 presente fin dalla prima versione. Questo elimina il passaggio di aggiornamento della route precedente, che aveva prodotto risposte intermittenti prive del binding. Il nuovo URL rimane soltanto nella memoria del job e non viene pubblicato. Un fallimento di autorizzazione ai comandi D1 dell'account temporaneo è un limite del provider, non un difetto di produzione. Non riscattare l'account temporaneo: Cloudflare ne rimuove automaticamente le risorse alla scadenza.

**Limiti probatori:** questa verifica utilizza infrastruttura Cloudflare reale, ma non l'account Workers Free definitivo. Cloudflare congela `performance.now()` durante la CPU: il delta interno può essere `0` anche quando scrypt ha calcolato correttamente. Il test misura quindi la latenza round-trip dall'esterno, **non** CPU billing. La prova remota del 12/11/2026 [run #43308065129](https://github.com/gernotfound/logbook/actions/runs/43308065129) ha inoltre restituito `NotSupportedError` per PBKDF2 600.000 iterazioni, perché il runtime rifiuta valori superiori a 100.000; tale incompatibilità è esplicita e **non** autorizza ad abbassare il work factor. scrypt deve completarsi con i parametri OWASP invariati. Non prova Better Auth o i flussi email, né quote reali del piano Free dell'account proprietario. Il test D1 successivo deve verificare direttamente la giurisdizione EU e CAS concorrente per il solo protocollo sintetico; non dimostra Sync Protocol 3 completo, backup né GDPR. Un fallimento per rifiuto anti-abuso del provider, indisponibilità dei temporary accounts o mancanza di supporto è un **blocco del test remoto**, non un bug dimostrato della PWA. Fonte: https://developers.cloudflare.com/workers/platform/claim-deployments/

## Limiti storici del prototipo

- Le prove locali con `wrangler dev --local` e le fixture SQL possono essere
  ripetute senza creare risorse remote.
- I benchmark crittografici remoti, la concorrenza D1 e le quote Free **non**
  sono attestati da questo prototipo. Non creare una D1 di prova per colmare
  tali limiti: il programma attuale prevede soltanto le D1 Production esistenti,
  regressioni locali/CI e un'accettazione integrata autorizzata.
- Better Auth è stato sostituito da Kinde: questo prototipo non prova la
  sicurezza o la disponibilità dei flussi Kinde attuali. Le verifiche aperte
  appartengono alle issue CF, non a un nuovo ambiente CF-00.

Fonti: [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/), [D1 sviluppo locale](https://developers.cloudflare.com/d1/best-practices/local-development/), [limiti Workers](https://developers.cloudflare.com/workers/platform/limits/), [limiti Durable Objects](https://developers.cloudflare.com/durable-objects/platform/limits/), [OWASP password](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). Tracking: [audit unico #1063](https://github.com/gernotfound/logbook/issues/1063), fase di fattibilità Free.
