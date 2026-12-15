# Servizi esterni — perimetro e fonti di verità

**Scopo:** indicare quali fornitori fanno parte del sistema e quali verifiche richiedono. Non è un diario di deploy, una fotografia live né un'autorizzazione a modificare Production. Le osservazioni datate precedenti sono recuperabili nella [cronologia Git prima della pulizia](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/external-services-register.md). Il processo e i limiti sono in [AGENTS.md](../../AGENTS.md), nelle [regole servizi esterni](../../.agents/rules/external-services.md) e nella [guida operativa](current-guide.md); le attività e i gate nell'[issue #1063](https://github.com/gernotfound/logbook/issues/1063).

## Fornitori e responsabilità

| Fornitore | Perimetro applicativo | Dove verificare la configurazione reale |
| --- | --- | --- |
| **Cloudflare Workers** | Frontend Static Assets; API/AuthGate, Kinde HTTP e CF-06 privati; ciclo account e salute, limiti e route server-side | API Cloudflare (deployment, versioni, binding, route, schedule, `workers.dev`, preview), codice `cloudflare/`, workflow GitHub |
| **Cloudflare D1** | Database applicativo Production e Recovery **separata**, con generazioni/controlli indipendenti | Ledger e schema letti da Cloudflare su ogni database corretto; manifest/migrazioni SQL nel repository |
| **Kinde** | Identità account email/password e Google; autenticazione e gestione sessioni server-side; M2M separato per cancellazione definitiva e webhook firmato `user.deleted` | Tenant Kinde, impostazioni applicazione e social connection, flussi autenticati e protezioni delle API |
| **Google Cloud / OAuth** | Client Google dedicato al login tramite Kinde, Search Console e configurazione del progetto | Google Auth Platform e Search Console; non dedurre la pubblicazione OAuth dal solo pulsante nella PWA |
| **IONOS e DNS Cloudflare** | Registrazione dominio e delega DNS; email/DNSSEC da conservare e validare separatamente | Console di registrar, autorità DNS e Cloudflare DNS; verificare propagazione e proprietà del dominio |
| **GitHub** | Codice, branch, issue, release e CI/CodeQL; automazioni dei Worker | GitHub HEAD, PR, workflow exact-SHA e regole branch/ruleset |
| **Controlli residui fuori dal target** | Non sono dipendenze applicative supportate; gate obbligatori ancora eseguiti | Solo per manutenzione o dismissione in mandato: [contratto dedicato](../../.agents/rules/residual-provider-checks.md) |

## Vincoli da non perdere

- La baseline pubblica dal cutover del 12/12/2026 espone guest e account Kinde in modalità fitness v2. Il selettore versionato, la catena di rilascio e le prove provider sono distinti; il solo binding `D1_API` non autorizza le route sanitarie. Per la decisione di apertura e i residui di accettazione consultare la [guida](current-guide.md) e #1063.
- Dati salute cifrati e chiavi device/cloud indipendenti; niente salute in chiaro su server, nessun ACK presunto, nessuna cancellazione Kinde prima dell'attestazione server. Recovery D1 non è un backup generale né un ambiente di test.
- Decisione PO 09–10/12/2026: nessuna nuova sottoscrizione, R2 escluso anche con quota gratuita a consumo. Priorità al percorso funzionale; hardening aggiuntivo dopo i gate essenziali.
- DNS, OAuth/posta Production, IAM, credenziali, segreti, dati live, billing, dismissioni e restore richiedono autorizzazioni specifiche. La documentazione non sostituisce un readback provider.
- PO 15/12: solo statistiche native aggregate Cloudflare/Kinde. Cloudflare Web Analytics/RUM **non deve iniettare script** nella PWA, né essere integrato manualmente: `auto_install` e tracking devono rimanere disattivi e lo smoke byte-esatto controlla il documento pubblico. La precedente configurazione osservata non attesta quella live.
- Conservare la verifica di proprietà Google Search Console e le configurazioni DNS necessarie; nessuna modifica automatica del TXT, MX/DKIM/DMARC, HSTS o DNSSEC.
- Per completare l'accettazione funzionale verificare separatamente password e reset, Google, consenso, cifratura/chiavi, journal, offline/Safari, diritti, cancellazione e quote. Cloudflare Workers/D1 e Kinde restano sui piani Free: verificare piano, quote e consumi nel provider; la disponibilità delle funzioni non garantisce il margine a runtime.

## Piani e configurazioni durevoli

- Cloudflare Workers/D1 Free confermati nella console il 10/12/2026: 100.000 richieste Workers/giorno, 10 ms CPU, 50 subrequest per invocazione, 5 Cron Trigger per account; D1 5 GB complessivi, 5 milioni di righe lette e 100.000 scritte al giorno, 10 database, 50 query per invocazione Free. Quote account condivise con eventuali altri progetti ancora presenti; rivalidare limiti, consumo e margine per l'accettazione tecnica e prima di cambiamenti di carico. Nessuna garanzia di capacità dal solo piano. Per la verifica minima usare inventario D1, D1 Insights (righe lette/scritte e query aggregate) e Workers Analytics GraphQL (invocazioni, errori e CPU), su finestra UTC esplicita e per tutto l'account; non confondere queste metriche con billing o con il campione pre-cutover del percorso sanitario. Il campione 11/12/2026 non ha mostrato pressione sulle quote giornaliere D1/richieste; restano piano effettivo da riconfermare quando accessibile e prova rappresentativa CPU/sync, senza stress Production. Misure e limiti del campione nella [#1063](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7632235306).
- Kinde Free confermato il 10/12/2026: 2.000 token M2M/mese, 1 webhook (ora configurato per CF-06), 10.500 MAU, 2 environment. Non acquistare un piano o creare ulteriori applicazioni per il medesimo scopo. [Configurazione Kinde](kinde-auth-setup.md#ciclo-di-eliminazione-account-cf-06) e [stato CF-06](cf06-deletion-receipt-and-reconciliation.md#provisioning-minimo-del-runner).

Le informazioni di configurazione necessarie alla manutenzione rimangono nei runbook, indipendentemente dalla durata delle issue. I dettagli dei deploy restano nella PR e nei run GitHub; per lo stato attuale rileggere **il provider**. Non aggiungere qui riepiloghi per ogni merge.
