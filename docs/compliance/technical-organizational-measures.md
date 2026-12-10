# Misure tecniche e organizzative — TheLogBook

> Scheda TOM Art. 32 **non validata**. Ricognizione documentale 01/12/2026: il pubblico resta **identity-only Kinde**, il fitness Cloudflare/D1 senza GO. La sezione corrente distingue misure candidate, readback e prove mancanti; le misure legacy non attestano il nuovo backend; i readback storici sono nella cronologia Git. Vedere [guida operativa](../operations/current-guide.md). "Presente nel codice" non equivale a "configurato live" o conforme al GDPR.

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
| Errori client | Nessuna raccolta o trasmissione automatica di report diagnostici; percorsi di recovery e marker locali preservati | Ritiro consolidato nelle PR #804, #816 e #817; verificare traffico browser e provider sulla release corrente |
| Analytics di utilizzo | GA4/Firebase Analytics, Vercel Analytics e Speed Insights dismessi; nessun monitoraggio esterno degli errori client | Codice aggiornato; configurazioni provider da verificare |
| Account deletion | Workflow server-mediated, idempotente, Auth cancellata per ultima | Implementato/testato |
| Segreti | Firebase Admin, cron e `CLOUD_ACCOUNT_KEK_V1` server-only, esclusi dal bundle; KEK preservata e ruotata solo con processo versionato di rewrap | Contratto repository |
| HTTP | CSP, frame denial, referrer/permissions policies e cache policy app-shell/SW | `cloudflare/_headers` descrive la policy HTTP pubblica; il manifest Hosting legacy è ritirato; il checkpoint Workers aggiornato è nella sezione precedente, senza attestare browser e runtime autenticato. |
| CI | Exact-SHA Canonical Verification + M8 | GitHub Actions |
| Deploy | Riconciliazione Firestore separata; workflow/manifest Hosting ritirati, stato del sito da riconfermare; progetto Vercel legacy eliminato l'08/12/2026 (PO + readback `404`); la CI blocca la reintroduzione di Function/cron e configurazioni Vercel | Questo inventario legacy non documenta rilasci Workers: usare la [guida operativa corrente](../operations/current-guide.md) e i gate Cloudflare verificati sul provider. |
| PWA update | Reload barrier prima dell'update | Implementato/testato |

## Controlli residui dei servizi legacy

Le osservazioni datate restano nella cronologia Git e nel [registro servizi](../operations/external-services-register.md); non sono attestazioni della configurazione odierna. Prima di dismettere Firebase accertare Rules/indici, App Check, policy password/privacy email e provider Auth, restrizioni OAuth/API key, site Hosting e IAM secondo [Servizi esterni](../../.agents/rules/residual-provider-checks.md#inventario-e-ritiro-dei-servizi-precedenti). Verificare anche localizzazione, protezione cancellazione, retention e copie residue di Firestore; non abilitare billing. Il progetto Vercel è eliminato, ma retention e credenziali esterne richiedono verifica distinta. Ruleset GitHub/required check e MFA degli account amministrativi restano controlli da verificare.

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
