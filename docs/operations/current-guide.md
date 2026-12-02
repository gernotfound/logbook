# Cloudflare/Kinde — ingresso operativo breve

> **Fonte di navigazione, NON fotografia del provider.** Lo stato reale va riletto a ogni task. Nessun dato sanitario Production è autorizzato dalla presente guida. Per l'avanzamento e i gate si usa soltanto [l'audit unico #1063](https://github.com/gernotfound/logbook/issues/1063).

## Dove controllare lo stato prima di agire

1. **Codice e release:** rileggere HEAD di `main` su GitHub e differenza con branch/PR; leggere [AGENTS.md](../../AGENTS.md), i contratti pertinenti e il codice che serve davvero. `src/main.tsx`/ `src/contexts/auth/KindeAccountSessionProvider.tsx` determinano la modalità pubblica; `src/App.tsx` determina quale UI è montata; `cloudflare/auth-proxy.mjs` determina se le route sensibili rispondono 404. Il manifest `cloudflare/wrangler.jsonc` non prova che i binding siano distribuiti.
2. **Provider:** leggere sui rispettivi provider i quattro Worker TheLogBook, route, D1 applicativa e Recovery indipendente, versioni, ledger/schema, binding, segreti **solo per nome e tipo**, cron, quote e IAM. Verificare separatamente il tenant Kinde e email/Google. Non sostituire una misura runtime con una nota datata.
3. **Prove e autorizzazioni:** CI e CodeQL sull'exact-SHA attestano il candidato, non il rilascio; merge, Main Release Gate, deploy e smoke hanno prove distinte. Prima di coinvolgere il product owner in un test manuale completare i preflight non interattivi. Attivazione fitness, DNS, chiavi, restore, erasure, cron e billing richiedono decisioni specifiche.

## Percorso di lavoro sulla #1063

Aprire soltanto le **[prossime tre azioni e il gate C0–C6](https://github.com/gernotfound/logbook/issues/1063)**. La [lista dettagliata dei 70 criteri](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7353479258) è un registro di accettazione, non 70 prerequisiti per C. I risultati si classificano separatamente per codice presente, CI, provider, runtime e autorizzazione. `JOB-3` (cron inattività) e gli audit non P0 sono pre-GO, mentre guard consenso/owner/cifratura, journal e Recovery anti-resurrection rimangono prerequisiti per qualsiasi dato sanitario Production.

**Blocco concreto del cutover candidato:** `src/lib/auth/kindeCandidateGuestTransferIntent.ts` attualmente prenota il passaggio guest→Kinde prima di OAuth, ma **non trasferisce dati**; non attribuire questa capacità alla sola presenza del modulo. L'ingresso account pubblico resta `identity` e `cloudflare/auth-proxy.mjs` rifiuta i percorsi fitness. Un eventuale cutover deve prima dimostrare la transizione guest senza perdita, le verifiche di C0–C5 e un'ammissione **trusted, revocabile, limitata al soggetto autorizzato**, senza query flag o ripristino del vecchio test-owner. Né i manifest né un cambio React a `mode='fitness'` sono permessi di accesso.

## Baseline da ricontrollare nel codice, non nel registro storico

- **Guest locale** sempre disponibile; **Kinde account** per email/password e Google. Il bootstrap client usa `mode='identity'` come default; la shell fitness account è candidata e separata dalla prova di rilascio.
- Il frontend può avere `D1_API` in configurazione, ma `cloudflare/auth-proxy.mjs` rifiuta ancora le route sanitarie `/v1/*`: **un binding non abilita fitness**. Per aprirle occorrono Auth, consenso, cifratura/ADK, owner/generazione e un rilascio autorizzato.
- D1 app e Recovery sono entrambe **Production**, non ambienti di collaudo; non creare D1 staging, non usare dati live per stress, reset o restore di prova.
- **GO fitness: NO-GO fino a evidenze e approvazione specifica del PO.** Il vecchio stack Firebase/Vercel si ritira solo dopo inventario, parità e permessi; non introdurre migrazioni di vecchi utenti o dual-write.

## Documenti di dettaglio da aprire solo per il problema specifico

| Scopo | Fonte | Cosa NON provano |
|---|---|---|
| Task e priorità | [#1063](https://github.com/gernotfound/logbook/issues/1063) | Un checkbox non spuntato non richiede una riscrittura; un checkbox spuntato richiede prove |
| Contratti e gate | [AGENTS.md](../../AGENTS.md) e [regole](../../.agents/rules/) | Il testo non certifica implementazione |
| Procedure di deployment e rollback | [Runbook](cloudflare-workers-migration.md) | I checkpoint incorporati non sono deployment attuali |
| Kinde/posta | [Guida Kinde](kinde-auth-setup.md) | Schermate/SMTP/tenant datati non attestano configurazione corrente |
| Recovery e sicurezza dei dati | [Recovery D1](cloudflare-d1-recovery.md) e [CF-06](../../.agents/rules/account-cf06-erasure.md) | Time Travel D1 ≠ recovery coerente delle due D1 o custodia KEK |
| Quote e capacità | [Fattibilità Free](cf00-free-capacity.md) | Il modello sintetico non dimostra i consumi fitness reali |
| Cronologia provider | [Checkpoint Cloudflare](cloudflare-current-state.md) e [registro servizi](external-services-register.md) | I vecchi readback sono prove datate, non istruzioni attive |

**Principio di manutenzione:** aggiornare qui solo il percorso delle fonti quando cambia. I risultati numerici, le PR e gli SHA specifici vivono nei rispettivi PR/checkpoint; aggiornare la #1063 con **solo evidenze di uscita**. Non aggiungere un ulteriore registro parallelo o duplicare contratti specialistici.
