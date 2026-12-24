# Misure tecniche e organizzative — TheLogBook

> Scheda TOM Art. 32 **non validata**. Il cutover pubblico fitness Kinde/Cloudflare del 12/12/2026 non equivale ad accettazione legale o tecnica completa. La scheda distingue misure previste, prove e controlli mancanti; lo stato corrente è nei [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti), le prove storiche in Git. Vedere [guida operativa](../operations/current-guide.md). "Presente nel codice" non equivale a "configurato live" o conforme al GDPR.

**Fonte tecnica:** [AGENTS](../../AGENTS.md) e i contratti specialistici collegati. Le righe su provider e smoke descrivono evidenze da acquisire o checkpoint datati, non nuove verifiche live.

## Target Cloudflare/Kinde — controlli e prove richieste prima del GO

| Ambito | Contratto del target e confine di fiducia | Evidenza mancante / responsabile tecnico |
|---|---|---|
| Identità e sessione | Kinde email/password e Google opzionale; sessione e owner/epoch verificati nei Worker, non dal body del client; protezione CSRF, cookie e replay. | Prova autenticata autorizzata, multi-sessione, logout/reset, revoca sessione e isolamento: gate [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Dati salute | Fitness/account con consenso esplicito distinto e dati cifrati nel target; vault locale/device e chiave cloud indipendenti, nessuna E2EE dichiarata. | KEK/restore, errori di cifratura, fail-closed, consenso trusted e custodia server verificati end-to-end: [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Salvataggio e offline | Journal durevole prima della rete, ACK reali, nessuna resurrezione di operazioni da owner/epoch precedente, nessun sync guest cloud. | Test di crash, conflitti, più dispositivi, Safari/iOS, concorrenza e recovery con owner sintetico: [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Revoca sanitaria | Marker locale bloccante prima del POST esplicito, conferma trusted D1, job di erasure e prova terminale app + Recovery; Kinde preservato. | Leggere [protocollo target](health-consent-technical-protocol.md); non trasformare receipt pending/ACK perso in cancellazione completa: [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Account deletion e inattività | Flusso distinto con deny anti-resurrection e Kinde-last; scelta 12 mesi UTC da validare, senza email preventiva; nessun cron autorizzato da questa tabella. | Prove provider/Recovery/owner e GO specifici prima di esecuzione Production: [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Infrastruttura e log | Frontend Workers Static Assets, API Worker, D1 app e Recovery **Production** separate in giurisdizione UE; D1 EU non implica Worker, log, OAuth ed email soltanto UE. | Readback D1/Worker 01/12 nella [matrice fornitori](vendor-transfer-register.md); IAM, retention/log/regioni, DPA e trasferimenti ancora da acquisire: [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti) e [due diligence fornitori](vendor-dpa-due-diligence.md). |
| Telemetria e HTTP | SDK errori client ritirati; solo statistiche aggregate native dei pannelli Cloudflare/Kinde; nessun beacon Web Analytics/RUM o tracking aggiuntivo autorizzato (PO 15/12); HTTP headers/CSP e limitazioni API da verificare sulla release. | Verificare on/off RUM, minimizzazione, sicurezza browser, rate limit ed enforcement senza deduzioni dal manifesto: [lavori ancora aperti](../operations/current-guide.md#lavori-ancora-aperti). |
| Disponibilità e sicurezza | CI exact-SHA e CodeQL misurano il codice; ripristino delle chiavi, backup, accessi provider, incident response e cancellazione copie sono controlli separati. | Prove runtime e registro incidenti; non considerare test verdi come GO: [gate salute](health-consent-release-gate.md), [runbook](incident-breach-runbook.md). |
| Diritti e organizzazione | Casella privacy Gmail consumer distinta dall'Auth; richieste entro termini, verifica identità proporzionata e conservazione minima dei fascicoli. | Presidio, retention email, contratti e valutazione professionale ancora assenti: [procedura diritti](data-subject-rights-procedure.md) e [playbook operativo](privacy-operations-playbook.md). |

## Controlli tecnici complementari

Verificare sul candidato esatto le misure locali (vault owner-scoped, Zod, journal e recovery, reload barrier), CSP e cache policy di `cloudflare/_headers`, assenza di monitoraggio errori client, CI exact-SHA/CodeQL e protezione dei segreti. Le prove tecniche non attestano l'effettiva configurazione o la conformità GDPR. Per eventuali obblighi residui relativi a dati, log, retention e IAM fuori dal target consultare soltanto il [registro fornitori](vendor-transfer-register.md) e i controlli dedicati quando pertinenti; nessuna dismissione automatica. Ruleset GitHub/required check e MFA degli amministratori restano controlli da verificare.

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
2. release verificata del frontend/API **Cloudflare** e configurazione D1/Workers/Auth/email, con prove separate del runtime; nessun ritorno a deployment ritirati;
3. sessione Kinde e autorizzazioni owner/epoch/CSRF applicate nei Worker, isolamento D1 e Recovery, chiavi e deny anti-resurrection verificati sul runtime autorizzato; verificare separatamente i servizi residui se pertinenti al trattamento;
4. elenco env richieste senza valori segreti;
5. risultati smoke account/deletion pertinenti;
6. data ultima review accessi amministrativi;
7. versione RoPA/DPIA screening/retention/vendor register;
8. conferma revisione professionale dei documenti legali.
