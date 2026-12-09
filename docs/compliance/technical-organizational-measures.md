# Misure tecniche e organizzative — TheLogBook

> Scheda TOM Art. 32 **non validata**. Ricognizione documentale 01/12/2026: il pubblico resta **identity-only Kinde**, il fitness Cloudflare/D1 senza GO. La sezione corrente distingue misure candidate, readback e prove mancanti; le successive tabelle Firebase/Vercel sono un inventario **storico**, non attestazioni del nuovo backend. Vedere [quadro operativo](https://github.com/gernotfound/logbook/blob/40f941bdd57e1f6e20dd66363317f1a1000dd1c5/docs/operations/cloudflare-current-state.md). "Presente nel codice" non equivale a "configurato live" o conforme al GDPR.

**Fonte tecnica:** [AGENTS](../../AGENTS.md) e i contratti specialistici collegati. Le righe su provider e smoke descrivono evidenze da acquisire o checkpoint datati, non nuove verifiche live.

## Target Cloudflare/Kinde — controlli e prove richieste prima del GO

| Ambito | Contratto del target e confine di fiducia | Evidenza mancante / responsabile tecnico |
|---|---|---|
| Identità e sessione | Kinde email/password e Google opzionale; sessione e owner/epoch verificati nei Worker, non dal body del client; protezione CSRF, cookie e replay. | Prova autenticata autorizzata, multi-sessione, logout/reset, revoca sessione e isolamento: gate **C1/AUTH nella [#1063](https://github.com/gernotfound/logbook/issues/1063)**. |
| Dati salute | Fitness/account con consenso esplicito distinto e dati cifrati nel target; vault locale/device e chiave cloud indipendenti, nessuna E2EE dichiarata. | KEK/restore, errori di cifratura, fail-closed, consenso trusted e custodia server verificati end-to-end: **C2–C3 nella [#1063](https://github.com/gernotfound/logbook/issues/1063)**. |
| Replica e offline | Journal durevole prima della rete, ACK reali, nessuna resurrezione di operazioni da owner/epoch precedente, nessun sync guest cloud. | Test di crash, conflitti, più dispositivi, Safari/iOS, concorrenza e recovery con owner sintetico: **C2/C5 e SYNC nella [#1063](https://github.com/gernotfound/logbook/issues/1063)**. |
| Revoca sanitaria | Marker locale bloccante prima del POST esplicito, conferma trusted D1, job di erasure e prova terminale app + Recovery; Kinde preservato. | Leggere [protocollo target](health-consent-technical-protocol.md); non trasformare receipt pending/ACK perso in cancellazione completa: **C2 e GO-2 nella [#1063](https://github.com/gernotfound/logbook/issues/1063)**. |
| Account deletion e inattività | Flusso distinto con deny anti-resurrection e Kinde-last; scelta 12 mesi UTC da validare, senza email preventiva; nessun cron autorizzato da questa tabella. | Prove provider/Recovery/owner e GO specifici prima di esecuzione Production: **JOB/REST nella [#1063](https://github.com/gernotfound/logbook/issues/1063)**. |
| Infrastruttura e log | Frontend Workers Static Assets, API Worker, D1 app e Recovery **Production** separate in giurisdizione UE; D1 EU non implica Worker, log, OAuth ed email soltanto UE. | Readback D1/Worker 01/12 nella [matrice fornitori](vendor-transfer-register.md); IAM, retention/log/regioni, DPA e trasferimenti ancora da acquisire: **C0/C5/INFRA nella [#1063](https://github.com/gernotfound/logbook/issues/1063)** e [due diligence fornitori](vendor-dpa-due-diligence.md). |
| Telemetria e HTTP | SDK errori client ritirati; Cloudflare Web Analytics approvato ma non abilitato automaticamente al readback; HTTP headers/CSP e limitazioni API da verificare sulla release. | Verificare on/off RUM, minimizzazione, sicurezza browser, rate limit ed enforcement senza deduzioni dal manifesto: **C0/DEF nella [#1063](https://github.com/gernotfound/logbook/issues/1063)**. |
| Disponibilità e sicurezza | CI exact-SHA e CodeQL misurano il codice; ripristino delle chiavi, backup, accessi provider, incident response e cancellazione copie sono controlli separati. | Prove runtime e registro incidenti; non considerare test verdi come GO: [gate salute](health-consent-release-gate.md), [runbook](incident-breach-runbook.md). |
| Diritti e organizzazione | Casella privacy Gmail consumer distinta dall'Auth; richieste entro termini, verifica identità proporzionata e conservazione minima dei fascicoli. | Presidio, retention email, contratti e valutazione professionale ancora assenti: [procedura diritti](data-subject-rights-procedure.md) e [playbook operativo](privacy-operations-playbook.md). |

**Checkpoint Cloudflare separato (03/12/2026):** su `main d2af862c` (v2.895.0) il [workflow Static Assets](https://github.com/gernotfound/logbook/actions/runs/47004630717) ha completato build, deploy e smoke HTTP; i workflow API/AuthGate e Kinde hanno verificato senza ridistribuzione e Firestore ha riconciliato senza deploy. Ledger applicativo/Recovery letti su Cloudflare: **22/5**. Questo comprova soltanto il rilascio e lo schema osservati, non browser fisici, login reale, consenso, cifratura/restore o GO fitness. Rileggere provider e [#1063](https://github.com/gernotfound/logbook/issues/1063) prima di intervenire.

## Inventario tecnico storico Firebase/Vercel — non attestazione Cloudflare

| Area | Misura | Evidenza/stato |
|---|---|---|
| Separazione account | Dati Firestore owner-scoped; account deletion barrier | Security Rules + test emulator |
| Persistenza locale | Envelope e snapshot device owner-scoped cifrati tramite vault locale; journal semantico e recovery fail-closed | Implementato e testato nel repository; limiti del modello crittografico in `docs/architecture/secure-local-archive-design.md` |
| Cifratura cloud | ADK per account, documenti `_sealed`, custodia server-only mediante KEK versionata; vault device indipendente | Codice storico `cloudDocumentCipher.ts`; gli emittenti `server/cloudKeys/` sono ritirati nel candidato CF-09, mentre il sistema Worker `cloudflare/api/cloud-key-store.mjs` ha proprie verifiche; non è E2EE; custodia/ripristino indipendente KEK e runtime da verificare secondo [Cifratura](../../.agents/rules/secure-storage.md) |
| Cache Firestore | Cache locale persistente Firebase non usata; runtime memory-only | Implementato |
| Sync | Local durability prima della replica cloud; recovery lost-ack | Implementato/testato |
| Validazione | Gateway Zod ai boundary persistiti | Implementato |
| Errori client | Nessuna raccolta o trasmissione automatica di report diagnostici; percorsi di recovery e marker locali preservati | Dismissione consolidata nelle PR #804, #816 e #817; CI exact-SHA e Hosting Production verificati al 5 novembre 2026; traffico browser reale non collaudato |
| Analytics di utilizzo | GA4/Firebase Analytics, Vercel Analytics e Speed Insights dismessi; nessun monitoraggio esterno degli errori client | Codice aggiornato; configurazioni provider da verificare |
| Account deletion | Workflow server-mediated, idempotente, Auth cancellata per ultima | Implementato/testato |
| Segreti | Firebase Admin, cron e `CLOUD_ACCOUNT_KEK_V1` server-only, esclusi dal bundle; KEK preservata e ruotata solo con processo versionato di rewrap | Contratto repository |
| HTTP | CSP, frame denial, referrer/permissions policies e cache policy app-shell/SW | `cloudflare/_headers` descrive la policy HTTP pubblica; il manifest Hosting legacy è ritirato; il checkpoint Workers aggiornato è nella sezione precedente, senza attestare browser e runtime autenticato. |
| CI | Exact-SHA Canonical Verification + M8 | GitHub Actions |
| Deploy | Riconciliazione Firestore separata; Firebase Hosting dichiarato disabilitato; progetto Vercel legacy eliminato l'08/12/2026 (PO + readback `404`); la CI blocca la reintroduzione di Function/cron e configurazioni Vercel | Questo inventario legacy non documenta rilasci Workers: usare la [guida operativa corrente](../operations/current-guide.md) e i gate Cloudflare verificati sul provider. |
| PWA update | Reload barrier prima dell'update | Implementato/testato |

## Readback storici dei servizi legacy — non verifiche live di Kinde/D1

| Sistema | Controllo | Stato |
|---|---|---|
| Firebase | Security Rules live corrispondono al commit approvato | sorgente live identica a `firestore.rules` di `main` — verificato 2026-10-02 |
| App Check | Enforcement effettivo sui servizi applicabili | `ENFORCED` su Firestore, Authentication e RTDB — verificato 2026-10-02 |
| Firebase Auth | Authorized domains | Vercel frontend rimosso; Firebase defaults + `thelogbook.web.app` verificati 2026-10-02 |
| Firebase Auth | Password policy / provider config | ENFORCE: min 8 + maiuscola/minuscola/numero/non-alfanumerico; Improved Email Privacy ON — verificato 2026-10-02 |
| Google Cloud | Restrizioni Browser API key | referrer Vercel rimosso; Firebase action origin + `thelogbook.web.app` mantenuti — verificato 2026-10-02 |
| Firestore | Regione/database location | `europe-west12`, Native Standard/free tier — verificato 2026-10-02 |
| Firestore | Delete protection / Backup-PITR | Delete protection ENABLED; PITR/backup gestiti disabilitati perché richiedono billing — verificato 2026-10-02 |
| Vercel | Env server trusted nel progetto legacy | Non più verificabili nel progetto eliminato (08/12/2026); la revoca di eventuali credenziali esterne resta un controllo separato |
| Vercel | Accessi team, MFA, log retention (storico) | Progetto `logbook` eliminato; policy/retention dei dati storici e accessi generali dell'account non attestati dalla cancellazione |
| GitHub | Ruleset/required check exact-SHA | `[VERIFY]` |
| Account amministrativi | MFA/2FA | `[VERIFY]` |

## Misure organizzative da istituire

- accesso amministrativo limitato per necessità;
- inventario account privilegiati con review periodica;
- incident/breach runbook con ruoli e canali;
- processo diritti interessati;
- registro trattamenti e vendor/transfer register;
- changelog legale quando cambiano dati/finalità/fornitori;
- onboarding/offboarding di eventuali collaboratori;
- divieto di copiare dati reali in issue, PR, fixture, prompt o ambienti di test;
- test periodico di export, account deletion e restore se vengono attivati backup;
- review annuale o su cambiamento significativo di DPIA/TOM.

## Evidenza minima prima dell'accesso di utenti esterni

Allegare/archiviare:

1. SHA Production e CI verde;
2. release verificata del frontend/API **Cloudflare** e configurazione D1/Workers/Auth/email, con prove separate del runtime; nessun ritorno a Firebase Hosting come rollback;
3. sessione Kinde e autorizzazioni owner/epoch/CSRF applicate nei Worker, isolamento D1 e Recovery, chiavi e deny anti-resurrection verificati sul runtime autorizzato; controlli Firestore Rules/App Check solo se ancora pertinenti ai servizi legacy effettivamente attivi;
4. elenco env richieste senza valori segreti;
5. risultati smoke account/deletion pertinenti;
6. data ultima review accessi amministrativi;
7. versione RoPA/DPIA screening/retention/vendor register;
8. conferma revisione professionale dei documenti legali.
