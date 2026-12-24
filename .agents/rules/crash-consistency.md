# Crash Consistency e Recovery - TheLogBook

**Quando leggere:** commit locale, interruzioni, ricevuta persa e concorrenza fra salvataggio e lettura.
**Non inferire:** esito remoto ambiguo non è né conferma certa né prova di fallimento: preservare e verificare l’intento.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

## Commit locale dell’ospite

`commitLocal()` e `commitDomainOperations()` usano una transazione IndexedDB atomica.

**MUST:** se la transazione locale fallisce, anche dopo che il `put` è stato accodato, `data`, `actorSeq` e `clock` precedenti restano invariati.

**MUST:** se riesce, il nuovo business state è durevole prima di essere presentato come salvato.

**MUST:** un envelope strutturalmente incompleto o incompatibile fallisce chiuso, senza riscrivere i byte.

**MUST:** una sessione invalidata dal guard verificato all'interno della transazione IndexedDB fa rigettare il commit, anche se nessun record è stato modificato: un commit annullato non può essere restituito come successo.

## Intento e ricevuta dell’account

[`onlineSessionDelivery.ts`](../../src/lib/sync/onlineSessionDelivery.ts) protegge l'intento V6, verifica la ricevuta esatta e riconcilia la copia account con lo snapshot server. Regole complete nel [contratto P4](account-online-sync.md).

**MUST:** un failure prima del commit remoto lascia l’intento locale intatto. Il commit remoto non dipende dal completamento della conferma locale per la propria correttezza.

**MUST:** dopo una risposta persa o un timeout rileggere la ricevuta vincolata a ID e hash. Nessun nuovo batch dedotto dal solo timeout; nessun replay fra sessioni.

**MUST:** configurazione assente, identità/epoch/consenso non più correnti, rifiuti e payload malformati falliscono chiusi. Ricontrollare la sessione anche sul percorso di errore.

## Confine di sessione e processo

La memoria volatile (timeout, debounce) non è fonte di durabilità.

**MUST:** un nuovo processo riprende esclusivamente dall'envelope owner-scoped persistito. Un risultato tardivo di un epoch precedente non modifica lo stato della sessione corrente.

**MUST (CRITICAL, transizioni cloud→IndexedDB):** l’adozione di una lettura cloud verifica il guard Auth/consenso/scheda **dentro** la callback atomica IndexedDB, dopo qualsiasi attesa di catalogo o storage. Se l'epoch è cambiato, il commit rigetta anche quando sarebbe un no-op, preservando i byte cifrati. Il gate UI successivo non sostituisce questo rifiuto.

## Prove

I test usano failure deterministici, non timing casuale. Le prove sul commit ospite (abort IndexedDB dopo il `put`, quota, envelope incompleto, sessione cambiata) sono in `tests/isolated/storage/`; quelle sull’intento account in `tests/isolated/sync/onlineSessionLocal.test.ts` e nelle suite Worker P4. Playwright verifica la distruzione del documento e la riapertura offline dell’ospite, e per l’account salvataggio interrotto, riavvio e nuovo accesso.

Il gate umbrella canonico è `npm run verify:m8`, definito in [Verifica CI](ci-verification.md).
