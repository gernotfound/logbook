# TheLogBook

**TheLogBook** è una PWA per allenamenti, alimentazione e progressi fisici: routine, serie e carichi, diario nutrizionale, macronutrienti, peso, misure e grafici.

È progettata per l'uso **offline**, con dati locali, backup e import/export. Accesso con account e sincronizzazione tra dispositivi sono in migrazione.

**Sito:** [thelogbook.me](https://thelogbook.me), unico dominio pubblico supportato, su Cloudflare Workers Static Assets. La modalità ospite conserva i dati locali; Kinde gestisce l'identità account. Il rilascio del fitness cloud e del trasferimento ospite→account è subordinato ai gate tecnici e al GO previsto. Per stato effettivo, prove e attività residue consultare la [guida operativa](docs/operations/current-guide.md) e la [issue #1063](https://github.com/gernotfound/logbook/issues/1063).

**Tecnologie:** React, TypeScript, Vite; Cloudflare Workers/D1 e Kinde per il nuovo backend.

[piano unico #1063](https://github.com/gernotfound/logbook/issues/1063) · [Documentazione](docs/README.md) · [Regole di sviluppo](AGENTS.md).
