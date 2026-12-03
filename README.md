# TheLogBook

**TheLogBook** è una PWA per allenamenti, alimentazione e progressi fisici: routine, serie e carichi, diario nutrizionale, macronutrienti, peso, misure e grafici.

È progettata per l'uso **offline**, con dati locali, backup e import/export. Accesso con account e sincronizzazione tra dispositivi sono in migrazione.

**Stato verificato al 3 dicembre 2026 (main `2.895.0`):** il frontend è distribuito su [thelogbook.me](https://thelogbook.me) tramite Cloudflare Workers Static Assets (deploy e smoke riusciti). Sono previsti ospite locale e ingresso account Kinde **identity-only**; non sono abilitati il fitness cloud dell'account o il trasferimento dei dati guest. Schema D1 applicativo `0022` applicato, Recovery separata; restano da dimostrare login reali, consenso, cifratura/chiavi, sincronizzazione, recovery e collaudi Safari/iOS. **Fitness pubblico e dati sanitari reali: NO-GO.**

**Tecnologie:** React, TypeScript, Vite; Cloudflare Workers/D1 e Kinde per il nuovo backend.

[piano unico #1063](https://github.com/gernotfound/logbook/issues/1063) · [Documentazione](docs/README.md) · [Regole di sviluppo](AGENTS.md).
