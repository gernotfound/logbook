# TheLogBook

**TheLogBook** è una PWA per allenamenti, alimentazione e progressi fisici: routine, serie e carichi, diario nutrizionale, macronutrienti, peso, misure e grafici.

È progettata per l'uso **offline**, con dati locali, backup e import/export. Accesso con account e sincronizzazione tra dispositivi sono in migrazione.

**Checkpoint verificato il 4 dicembre 2026** (`main` [`c357bc9b`](https://github.com/gernotfound/logbook/commit/c357bc9bba562d3473f844416c3f37baec450869), versione **2.919.0**): la PWA è distribuita su [thelogbook.me](https://thelogbook.me) tramite Cloudflare Workers Static Assets. [CI su `main`](https://github.com/gernotfound/logbook/actions/runs/47390193481), [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/47390722396), [Kinde](https://github.com/gernotfound/logbook/actions/runs/47390940064) e [frontend/smoke](https://github.com/gernotfound/logbook/actions/runs/47391130523) sono riusciti sullo stesso commit. Il guest mantiene i dati locali; l'ingresso account Kinde è **identity-only**. La D1 applicativa ha la migrazione **0023** applicata, mentre Recovery è separata e sigillata. **Trasferimento guest→account, fitness cloud e GO per utenti reali non sono abilitati.** Rimangono da provare integralmente consenso, custodia delle chiavi, sincronizzazione, recovery e dispositivi reali. Questo è un checkpoint datato: per il quadro corrente consultare la [guida operativa](docs/operations/current-guide.md) e la [issue #1063](https://github.com/gernotfound/logbook/issues/1063).

**Tecnologie:** React, TypeScript, Vite; Cloudflare Workers/D1 e Kinde per il nuovo backend.

[piano unico #1063](https://github.com/gernotfound/logbook/issues/1063) · [Documentazione](docs/README.md) · [Regole di sviluppo](AGENTS.md).
