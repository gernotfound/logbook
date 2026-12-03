# Cloudflare/Kinde — guida operativa

[La #1063](https://github.com/gernotfound/logbook/issues/1063) raccoglie lavori attivi, blocchi, criteri di accettazione e decisioni del product owner. [AGENTS.md](../../AGENTS.md) e i contratti specialistici governano il processo e gli invarianti.

## Come riprendere un lavoro

1. Individuare nella #1063 il risultato da ottenere, la PR o il referente, la prova mancante e l'operazione che ne dipende. Leggere su GitHub l'HEAD di `main`, la PR per numero e la run per ID. Confrontare il delta con l'ultima prova citata. Una ricerca vuota richiede una verifica diretta prima di concludere che una PR o una run manchi.
2. Seguire i chiamanti e i test della funzione interessata. Per l'ingresso pubblico partire da `src/main.tsx`, `src/contexts/auth/KindeAccountSessionProvider.tsx`, `src/App.tsx` e `cloudflare/auth-proxy.mjs`. Registrare quale proprietà copre una prova, su quale SHA e in quale ambiente. Un nuovo candidato richiede la CI prescritta sul suo SHA.
3. Per un fatto live consultare il provider competente e le sole risorse interessate. Il preflight completo prima del collaudo comprende i quattro Worker, D1 applicativa e Recovery, versioni, ledger/schema, binding, segreti per nome e tipo, route, cron, IAM, quote e configurazione Kinde/email/Google. Completare i controlli non interattivi disponibili prima di chiedere un intervento al proprietario.

## Ordine vincolante per schema D1 e Worker Auth

Le migrazioni incluse in `main` non attestano lo schema remoto. Prima di
distribuire un Worker che dipende da nuove colonne D1, verificare tramite
provider il ledger **effettivo**, le colonne e la compatibilità con i
Worker già attivi; non inferirli da CI, merge o file SQL presenti.
Per l'incremento OAuth guest `0022`, lo schema additivo è in repository
dopo #1656 ma il suo workflow manuale main-only resta una **scrittura
Production distinta**: richiede GO mirato, preflight, lease exact-SHA,
applicazione solo alla D1 applicativa e postflight 22/5. Recovery resta
separata e sigillata. La PR OAuth #1655 non si integra finché il
readback provider non dimostra l'applicazione sicura della 0022.
La [#1063](https://github.com/gernotfound/logbook/issues/1063)
conserva l'esito corrente e i permessi, senza duplicare qui un tracker.

**Checkpoint datato 02/12/2026:** [run #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724)
`success` e readback Cloudflare D1 app `22` con colonne/indice `0022`,
Recovery `5/sealed`; nessuna scrittura Recovery. Questo non prova un
login reale né autorizza il rilascio del callback della PR #1655.
**Verifica login successiva (03/12/2026):** il proprietario ha completato
l'accesso Kinde in una finestra privata, mostrando la PWA nella fase
`identity-verified` senza errori console riferiti. Il readback D1
indipendente conferma **una sessione emessa dopo `0022`**, ancora
non revocata e non scaduta; Recovery resta `5/sealed`. Non confondere
il login esistente con l'attestazione OAuth guest della PR #1655:
i Worker candidate non sono ancora integrati.
Per nuove modifiche riconfermare schema e provider invece di riutilizzare
questo snapshot.

## Entrare nel collaudo

Preparare e testare in A/B il candidato con il percorso sanitario pubblico chiuso, compresa l'ammissione trusted, revocabile e limitata all'owner autorizzato. Il trasferimento dei dati guest richiede scelta esplicita, consenso dell'account e conferma durevole. Guest locale, isolamento fra owner e journal restano protetti durante retry e arresto.

La #1063 definisce C0–C5 e le prove necessarie prima della prima scrittura sanitaria. Dopo il loro PASS, C6 è la decisione del PO sul solo collaudo ristretto. In C si raccolgono le prove sul percorso reale e sui dispositivi. Per la revoca usare lo scenario GO-2 del [registro di accettazione](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7353479258). Apertura pubblica, cancellazioni, modifiche a Recovery/chiavi, DNS, cron, billing e dismissioni seguono i rispettivi permessi. Entrambe le D1 sono Production. Stress, reset e restore di prova si esercitano in locale/CI con fixture sintetiche.

## Dove conservare le prove

La PR conserva diff, SHA, CI e prove del singolo intervento. Una chat coordina gli aggiornamenti della #1063 quando cambia un risultato, un blocco o una decisione. Le altre chat collegano le prove dalle proprie PR. Prima di salvare, il coordinatore rilegge la versione corrente e conserva gli aggiornamenti concorrenti. Guide e contratti cambiano quando cambia la procedura o un invariante.

| Attività | Fonte |
|---|---|
| Rilascio, readback e rollback | [Verifica CI](../../.agents/rules/ci-verification.md) e [runbook Cloudflare](cloudflare-workers-migration.md) |
| Kinde e posta | [Setup Kinde](kinde-auth-setup.md) |
| Recovery e cancellazione | [Recovery D1](cloudflare-d1-recovery.md), [rollout sui Worker](cf03-recovery-identity-rollout.md) e [CF-06](../../.agents/rules/account-cf06-erasure.md) |
| Quote e capacità | [Fattibilità Free](cf00-free-capacity.md) |
| Provenienza di una prova datata | [Checkpoint Cloudflare](cloudflare-current-state.md) e [registro servizi](external-services-register.md) |
