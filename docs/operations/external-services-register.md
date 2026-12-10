# Servizi esterni — perimetro e fonti di verità

**Scopo:** indicare quali fornitori fanno parte del sistema e quali verifiche richiedono. Non è un diario di deploy, una fotografia live né un'autorizzazione a modificare Production. Le osservazioni datate precedenti sono recuperabili nella [cronologia Git prima della pulizia](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/external-services-register.md). Il processo e i limiti sono in [AGENTS.md](../../AGENTS.md), nelle [regole servizi esterni](../../.agents/rules/external-services.md) e nella [guida operativa](current-guide.md); le attività e i gate nell'[issue #1063](https://github.com/gernotfound/logbook/issues/1063).

## Fornitori e responsabilità

| Fornitore | Perimetro applicativo | Dove verificare la configurazione reale |
| --- | --- | --- |
| **Cloudflare Workers** | Frontend Static Assets; API/AuthGate, Kinde HTTP e CF-06 privati; ciclo account e salute, limiti e route server-side | API Cloudflare (deployment, versioni, binding, route, schedule, `workers.dev`, preview), codice `cloudflare/`, workflow GitHub |
| **Cloudflare D1** | Database applicativo Production e Recovery **separata**, con generazioni/controlli indipendenti | Ledger e schema letti da Cloudflare su ogni database corretto; manifest/migrazioni SQL nel repository |
| **Kinde** | Identità account email/password e Google; autenticazione e gestione sessioni server-side | Tenant Kinde, impostazioni applicazione e social connection, flussi autenticati e protezioni delle API |
| **Google Cloud / OAuth** | Client Google dedicato al login tramite Kinde, Search Console e configurazione del progetto | Google Auth Platform e Search Console; non dedurre la pubblicazione OAuth dal solo pulsante nella PWA |
| **IONOS e DNS Cloudflare** | Registrazione dominio e delega DNS; email/DNSSEC da conservare e validare separatamente | Console di registrar, autorità DNS e Cloudflare DNS; verificare propagazione e proprietà del dominio |
| **GitHub** | Codice, branch, issue, release e CI/CodeQL; automazioni dei Worker | GitHub HEAD, PR, workflow exact-SHA e regole branch/ruleset |
| **Firebase / Firestore / App Check** | Fixture, protezioni e riconciliazione Rules/indici legacy; Hosting non è target supportato, stato live da verificare | Sorgenti, test, workflow e console Firebase; [inventario e ritiro](../../.agents/rules/external-services.md#firebase--google-cloud). Non riattivare Hosting né rimuovere gate senza equivalenza |
| **Vercel `logbook`** | **Dismesso** per decisione del proprietario, 08/12/2026; non è un fallback | Solo prove storiche in Git/PR, nessun servizio da ricreare |

## Vincoli da non perdere

- Il frontend pubblico espone guest e Kinde **identity-only**; la presenza di `D1_API` o di Worker privati non autorizza il fitness account o le route sanitarie. Il PO ha autorizzato l'obiettivo beta pubblica il 09/12/2026; il **gate tecnico** resta chiuso fino alle prove richieste. Consultare #1063 per il progresso effettivo.
- Dati salute cifrati e chiavi device/cloud indipendenti; niente salute in chiaro su server, nessun ACK presunto, nessuna cancellazione Kinde prima dell'attestazione server. Recovery D1 non è un backup generale né un ambiente di test.
- Decisione PO 09–10/12/2026: nessuna nuova sottoscrizione, R2 escluso anche con quota gratuita a consumo. Priorità al percorso funzionale; hardening aggiuntivo dopo i gate essenziali.
- DNS, OAuth/posta Production, IAM, credenziali, segreti, dati live, billing, dismissioni e restore richiedono autorizzazioni specifiche. La documentazione non sostituisce un readback provider.
- Cloudflare Web Analytics/RUM **non deve iniettare script** nella PWA: eventuale `auto_install` o tracking deve rimanere disattivo e lo smoke byte-esatto controlla il documento pubblico. La precedente configurazione osservata non attesta quella live.
- Conservare la verifica di proprietà Google Search Console e le configurazioni DNS necessarie; nessuna modifica automatica del TXT, MX/DKIM/DMARC, HSTS o DNSSEC.
- Prima del GO verificare separatamente password e reset, Google, consenso, cifratura/chiavi, journal, offline/Safari, diritti, cancellazione e quote. Il piano Free è una decisione da rivalidare con dati effettivi, non una garanzia.

La provenienza di un deployment o di una modifica ai provider resta nella PR, nel run GitHub e, per lo stato attuale, **nel provider**. Non aggiungere qui riepiloghi per ogni merge.
