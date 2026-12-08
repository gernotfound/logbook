# Cloudflare — quadro operativo per lo sviluppo

**Aggiornamento provider 08/12/2026:** il progetto Vercel `logbook` è stato eliminato dal PO; il suo ID censito restituisce `404 Project not found` nell'account Vercel interrogato. Gli stati «backend sospeso» nei checkpoint sottostanti sono storici. Questo non cambia né attesta la configurazione Cloudflare live, il GO fitness, la retention Vercel o la revoca di credenziali/allowlist esterne. [Guida corrente](current-guide.md) · [Registro servizi](external-services-register.md).

**Decisione PO 06/12/2026 — perimetro corrente:** rollback storico D1 completo/selettivo ritirato, inclusi replay post-bookmark e barriera specifica. Le prove e indicazioni datate relative al ripristino rimangono storiche, non lavori da riprendere. Restano protezioni indipendenti, custodia KEK, continuità essenziale e gate fitness. Fonte: [CF-08](cloudflare-d1-recovery.md) e [#1063](https://github.com/gernotfound/logbook/issues/1063).

> **Registro cronologico (non dashboard live).** Il checkpoint più recente di rilascio è nella [guida operativa breve](current-guide.md), mentre la [#1063](https://github.com/gernotfound/logbook/issues/1063) governa attività e GO. I capitoli di questo registro conservano prove di PR, CI, provider e decisioni **alla data indicata**, incluse configurazioni ormai ritirate. Non riscriverli come stato presente; per operare verificare nuovamente SHA, codice, provider e permessi. Evitare di aggiungere in futuro copie di un checkpoint già attestato nella PR/issue e negli altri registri.

**Aggiornamento decisionale SEC-1 del 05/12/2026:** il proprietario dichiara di aver personalmente verificato che la copia KEK è corretta e chiede di **non ripetere** questo confronto. Le voci «NON PROVATA» del 30/11 in questo file sono **checkpoint storici**, non una richiesta operativa corrente. Per lo stato dichiarato dal custode, i limiti dell'evidenza e gli altri gate C3/Recovery usare esclusivamente il [registro SEC-1A–D](cloudflare-d1-recovery.md#primo-campione-e-custodia); non creare nuovi token o cerimonie SEC-1C per routine.

## CF-09 — contesto allineato e Static Assets 2.895.0 (readback 03/12/2026)

La [PR #1657](https://github.com/gernotfound/logbook/pull/1657) ha aggiornato 9 file di contesto ed è integrata su `main d2af862c` (v2.895.0). [CI main #47004122022](https://github.com/gernotfound/logbook/actions/runs/47004122022), [API/AuthGate #47004524966](https://github.com/gernotfound/logbook/actions/runs/47004524966), [Kinde #47004588135](https://github.com/gernotfound/logbook/actions/runs/47004588135), [riconciliazione Firestore #47004525017](https://github.com/gernotfound/logbook/actions/runs/47004525017) e [Static Assets/smoke #47004630717](https://github.com/gernotfound/logbook/actions/runs/47004630717) sono conclusi con `success`. I Worker privati sono stati **verificati senza nuovo deploy**, Firestore riconciliato senza distribuire Rules/indici, mentre il frontend è stato ridistribuito. Readback Cloudflare: quattro Worker al 100%, frontend con nuova versione dal 03/12 00:37 UTC, D1 applicativa **22** migrazioni e Recovery **5**. Nessun callback OAuth guest #1655 o fitness sanitario distribuito. Questa è una prova di asset/infra, **non** di login reale, KEK recuperabile o GO fitness. Per il blocco corrente usare la [#1063](https://github.com/gernotfound/logbook/issues/1063), verificando nuovamente GitHub e provider.

---

## CF-03 — schema D1 Production 0022 e callback guest OAuth (checkpoint precedente al merge #1657, 03/12/2026)

**Riferimento operativo:** [#1063](https://github.com/gernotfound/logbook/issues/1063). GitHub `main 6ea022c4` (v2.894.0) include la [PR schema-only #1656](https://github.com/gernotfound/logbook/pull/1656), senza distribuire il callback witness. Il workflow manuale [D1 #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724) ha applicato **una sola volta** `0022_guest_oauth_session_witness.sql` alla D1 applicativa Production dopo GO specifico. Il **readback diretto in sola lettura del 03/12** ha confermato il ledger applicativo **22/22** e Recovery **5/5**; nessuna migrazione ripetuta o altro dato Production modificato da questa lettura. Non rieseguire la `0022`.

La [PR draft #1655](https://github.com/gernotfound/logbook/pull/1655) è **solo candidata** (HEAD `dfe2dadf`, CI exact-SHA riuscita [#46988778795](https://github.com/gernotfound/logbook/actions/runs/46988778795)); i suoi aggiornamenti a `current-guide.md`, `cloudflare-workers-migration.md` e al contratto Kinde sono **nel branch, non in main**. Mancano ancora la prova di login Kinde reale dopo lo schema e il mandato specifico per il merge/deploy OAuth; fitness pubblico e collaudo sanitario restano NO-GO. CI, schema, deployment Worker e login non sono prove equivalenti.

**Come leggere il seguito:** i valori `21/5`, gli SHA e le diciture «corrente/attuale» nelle sezioni datate 30/11–02/12 sono **checkpoint storici della relativa data**, non il ledger o le versioni di oggi. Non cancellarli come prove, ma non usarli per decidere una nuova migrazione o un GO. Per ingressi/gate usare la #1063 e verificare nuovamente il provider competente.

---

## HOST-1 — DNSSEC: firma Cloudflare abilitata, DS al parent ancora da pubblicare (02/12/2026)

**Stato verificato al checkpoint del 02/12, distinto dagli altri checkpoint storici.** Dopo GO esplicito del product owner limitato alla firma DNSSEC Cloudflare, il **02/12/2026 alle 11:02:50 UTC** è stato effettuato un unico `PATCH /zones/{zone_id}/dnssec` con `{"status":"active"}` sulla zona Production `thelogbook.me`. La risposta e successivi GET Cloudflare concordano su **`DNSSEC.status=pending`**: Cloudflare ha abilitato la firma ma manca ancora la pubblicazione/validazione del DS presso il registro `.me`. Non interpretare `pending` come catena DNSSEC completa o errore di deploy.

**Preflight pubblico e parametri:** [DNS.Tools DNSSEC](https://dns.tools/dnssec/thelogbook.me) alle **09:38 UTC del 02/12** ha interrogato il parent `.me` e non ha rilevato un DS per `thelogbook.me`; la negazione NSEC3 utilizza *opt-out* (assenza osservata, non attestata crittograficamente). NS delegati/pubblicati: `melany.ns.cloudflare.com` e `santino.ns.cloudflare.com`. Cloudflare GET dopo PATCH restituisce `Key Tag=2371`, `Algorithm=13` (ECDSAP256SHA256), `Digest Type=2` (SHA-256), `DNSKEY Flags=257` e `Public Key`; `Protocol=3` è il valore standard DNSKEY. Il record DS fornito dal provider era `thelogbook.me. 3600 IN DS 2371 13 2 37E1DE0B942767573B4F25D4AB2568D06A03A389068B6792109FC4F6A44FCB6D`. Key Tag e SHA-256 sono stati ricalcolati offline dalla DNSKEY pubblica e risultano identici. **Questi valori sono un readback puntuale, non credenziali né parametri da riutilizzare senza nuovo GET/recheck al momento della richiesta IONOS.**

**Confini e verifiche:** zona Cloudflare `active`, piano `Free Website`, 11 record DNS invariati (tra cui MX e CNAME mail IONOS), HTTPS `on`, SSL `full`, HSTS 30 giorni senza subdomain/preload, nameserver e certificati invariati nel preflight/postflight provider. Il sito pubblico è stato recuperato da un client web esterno; i controlli DNSKEY/RRSIG esterni sono stati completati in seguito (dettagli nel paragrafo successivo). Non sono invece stati verificati il login end-to-end o la consegna reale della posta. Nessuna modifica eseguita presso IONOS, nessun DS parent pubblicato volontariamente, nessun cambio DNS/NS/Domain Guard/billing, Worker o D1. Non è stato eseguito alcun merge del repository per questa operazione.

**DNSSEC esterno supplementare (02/12/2026, dopo l'attivazione):** Google Public DNS (query `do=true`) ha restituito `NOERROR` per `A`, `MX`, `DNSKEY` e CNAME `s1-ionos._domainkey.thelogbook.me`, con le relative firme `RRSIG`. La verifica crittografica locale indipendente tramite `dnspython` della `RRSIG DNSKEY` (KSK 2371), della `RRSIG A`, della `RRSIG MX` e della `RRSIG CNAME` (ZSK 34505) è **riuscita** rispetto alle DNSKEY pubblicate. Google Public DNS ha inoltre restituito il record `CDS 2371 13 2` con digest coincidente esattamente con il DS Cloudflare e ha confermato **assenza di DS al parent** nella nuova interrogazione (risposta `NOERROR` senza DS, con NSEC3 `.me` opt-out). `AD=false` è coerente con la delega ancora senza DS. Queste prove confermano firme DNS pubbliche valide per i RRset campionati, **non** una catena DNSSEC completa fino alla radice né invio/consegna mail, login reale o pubblicazione DS presso IONOS. [Google DNS DS](https://dns.google/resolve?name=thelogbook.me&type=DS&do=true) · [Google DNS DNSKEY](https://dns.google/resolve?name=thelogbook.me&type=DNSKEY&do=true) · [Google DNS MX](https://dns.google/resolve?name=thelogbook.me&type=MX&do=true) · [Google DNS DKIM CNAME](https://dns.google/resolve?name=s1-ionos._domainkey.thelogbook.me&type=CNAME&do=true) · [Google DNS CDS](https://dns.google/resolve?name=thelogbook.me&type=CDS&do=true).

**IONOS, contratto e riscontro documentale:** la conferma contrattuale IONOS del 12/11/2026 per `thelogbook.me` elenca `IONOS Pack Dominio` ma non cita Domain Guard/DNS Pro; **non prova** che un servizio aggiuntivo non sia attivo successivamente né chiarisce i costi della gestione DS. Richiesta mirata di conferma su Domain Guard e costi **inviata a IONOS il 02/12/2026 alle 12:17 locali**, verificata nella cartella Inviati Gmail; la relativa risposta non risulta ancora ricevuta al checkpoint. Non pubblicare identificativi cliente o contenuti contrattuali privati.

**IONOS, risposta successiva del 02/12:** assistenza raggiungibile per telefono o email 24/7, possibilità di escalation al reparto tecnico per correzione/rimozione urgente DS, **presa in carico ordinaria entro 48 ore**, senza SLA di ripristino né procedura di emergenza DNSSEC dedicata. Mancano ancora conferme specifiche su stato Domain Guard e costi per gestione manuale DS. Una risposta informativa non equivale a conferma di pubblicazione.

**Gate residuo:** ripetere immediatamente prima del GO DS la verifica parent `.me` (anche per intercettare eventuali automatismi CDS/CDNSKEY) e riconfermare le firme DNSKEY/RRSIG già verificate; verificare il funzionamento sito/posta da resolver validanti; chiarire Domain Guard/costi; **chiedere GO distinto prima di richiedere a IONOS l'inserimento manuale DS**. Comparare sul momento DS/DNSKEY esatti, confermare effettiva pubblicazione e validazione della catena su più resolver. In caso di DS difforme, coordinare prima la sua correzione/rimozione in IONOS e attendere le cache; **non disabilitare la firma Cloudflare mentre resta pubblicato un DS**. La firma `pending` non equivale al GO della migrazione fitness. [Runbook DNSSEC](cloudflare-workers-migration.md#host-1--dnssec-cloudflare-firmato-in-attesa-del-ds-ionos-02122026) · [Registro servizi](external-services-register.md#host-1--dnssec-cloudflare-pending-attivazione-production-02122026).

---

## CF-09 · Rettifica dello stato della barriera PWA Kinde dopo merge (02/12/2026)

**Stato GitHub successivo al checkpoint qui sotto:** la [PR #1633](https://github.com/gernotfound/logbook/pull/1633) è stata **squash-merged** in [`main 75854a5edf5997634c1235c790c544fd502ff2a6`](https://github.com/gernotfound/logbook/commit/75854a5edf5997634c1235c790c544fd502ff2a6). Il [Main Release Gate e CodeQL #46873668083](https://github.com/gernotfound/logbook/actions/runs/46873668083) e il [workflow Static Assets con smoke #46874366114](https://github.com/gernotfound/logbook/actions/runs/46874366114) risultano `success` sullo SHA integrato. La successiva [PR #1632](https://github.com/gernotfound/logbook/pull/1632), limitata a test/CI, porta `main` a [`cfc039c5551f`](https://github.com/gernotfound/logbook/commit/cfc039c5551fb9b60247d2c78c18fe84a2c5b9c5), con [Main Release Gate/CodeQL #46876459181](https://github.com/gernotfound/logbook/actions/runs/46876459181) e [Static Assets + smoke #46877160649](https://github.com/gernotfound/logbook/actions/runs/46877160649) riusciti.

**Avanzamento concorrente verificato:** la [PR #1639](https://github.com/gernotfound/logbook/pull/1639) è stata integrata su [`main fae74dafa737e0bc47173dd66725660902eb8754`](https://github.com/gernotfound/logbook/commit/fae74dafa737e0bc47173dd66725660902eb8754) (v2.881.0) per rendere più efficienti i test di smoke Cloudflare, mantenendo i retry; non altera il fence della PR #1633. Il successo delle verifiche precedenti resta riferito ai rispettivi SHA, non attesta automaticamente la CI del commit successivo.

**Perimetro della prova:** il fence protegge il vault/journal cifrato di un realm Kinde candidato durante gli update/reload della PWA; i test usano fixture sintetiche, compreso un browser Chromium con due build/SW. Il bootstrap pubblico in `src/App.tsx` resta `identityOnly`, con le API fitness ancora chiuse: **nessun GO fitness, nessuna prova Safari/iOS, multi-device reale, erasure o cold-restore KEK.** L'integrazione del codice non equivale ad attivazione funzionale. Le note immediatamente successive descrivono **lo stato pre-merge, superato dagli SHA sopra**, e restano soltanto come evidenza storica; usare [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058) e [CF-09 #1063](https://github.com/gernotfound/logbook/issues/1063) per i gate correnti.

## CF-09 · Checkpoint storico pre-merge #1633 (02/12/2026)

**Stato GitHub verificato:** [PR #1633](https://github.com/gernotfound/logbook/pull/1633) sul branch `TEST-kinde-reload-vault-fence-20261202`, riallineato alla base `main 08f4e4a8b47dc3e9afa5475e03602e6d6ec0e9c9` (v2.878.0). Il codice della barriera, prima di questo aggiornamento documentale, è nel commit [`a9bcdf7c`](https://github.com/gernotfound/logbook/commit/a9bcdf7cb3fedde49eb5b0fdf16e5d37ef7d1a57) (precedente candidato v2.878.0). La [Milestone Verification #46868742114](https://github.com/gernotfound/logbook/actions/runs/46868742114) è **SUCCESS sullo SHA `a9bcdf7c`**, inclusi Canonical Verification, CodeQL e otto shard browser; il presente aggiornamento del file produce un nuovo SHA e richiede una nuova attestazione exact-SHA prima di rendere pronta la PR.

**Contratto implementato, non ancora attivo nel percorso pubblico:** un realm Kinde fitness effettivamente aperto registra una protezione locale al documento distinta dalla sessione Firebase/guest; l'aggiornamento della PWA verifica owner, epoch, sessione/consenso, controllo vault e lettura autenticata dell'envelope cifrato IndexedDB con capability device temporanea, poi la rilascia. Writer in corso, archivio non leggibile, sessione scaduta/cambiata, chiusura o sostituzione del realm sospendono il reload. Il required-update sincrono non aggira la barriera asincrona. Il percorso `identityOnly` pubblico non monta il fitness e non viene abilitato da questa PR.

**Prova browser sintetica:** due build Vite e Service Worker reali in Chromium con un ingresso Kinde di test nello stesso grafo Rollup dell'app, Worker/SQLite e IndexedDB sintetici su TLS loopback. Il test copre una pending cifrata creata offline, il blocco dell'attivazione SW davanti a un errore IndexedDB, il successivo aggiornamento dopo ripristino della lettura e la riapertura con **una sola ricevuta D1**, senza ACK inventati. Test isolati/UI controllano anche il fence, il cambio sessione e i failure path. Non è una prova su Safari/iPhone fisico, sessioni o consenso Production, backup/restore e rollback D1, custodia KEK o sincronizzazione multidispositivo reale.

**Stato e dipendenze:** **candidato verificato in CI prima del nuovo riallineamento ma non integrato su `main`, non distribuito e non attivato.** Il riallineamento successivo alla presente nota richiede ancora verifica exact-SHA; restano le eventuali review richieste, l'integrazione autorizzata, i gate post-merge e la checklist di accettazione [CF-09 #1063](https://github.com/gernotfound/logbook/issues/1063) con [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058). **Fitness Production NO-GO.** Nessun Worker, D1, segreto, DNS o dato reale è stato modificato da questo intervento.

---

## HOST-1 — riscontro IONOS DNSSEC con nameserver esterni (02/12/2026)

**Fonte e perimetro:** risposta dell'assistenza IONOS inoltrata dal product owner il 02/12, successiva alla richiesta informativa per `thelogbook.me`. La risposta conferma **la procedura documentata**, non l'effettiva creazione di un DS, un impegno su tempi di intervento o un permesso a modifiche Production. Non conservare identificativi cliente o contenuto integrale della corrispondenza nel repository.

**Procedura confermata da IONOS:** il dominio `.me` supporta DNSSEC con nameserver Cloudflare esterni senza tornare ai nameserver IONOS. Dopo l'attivazione DNSSEC sulla zona Cloudflare e previa autorizzazione distinta, l'assistenza IONOS può ricevere la richiesta di inserimento manuale del record DS al registro. Richiede dominio, `Key Tag`, `Algorithm`, `Digest Type`, `Digest`, oltre ai campi `DNSKEY` `Flags`, `Protocol`, algoritmo della chiave pubblica e `Public Key`. I valori reali vanno ottenuti/controllati sul provider al momento del GO, senza esempi, tentativi manuali improvvisati o riuso di dati storici.

**Limiti esplicitati dall'assistenza:** IONOS non ha verificato la presenza di DS presso il registro `.me`; non indica tempi garantiti di creazione, correzione o rimozione manuale, e riferisce propagazione di diverse ore. Se Domain Guard fosse attivo, la procedura IONOS richiederebbe una sua disattivazione temporanea, **non autorizzata** da questo checkpoint. DNS Pro/Domain Guard sono requisiti citati da IONOS per la procedura automatica con nameserver standard, **non per la procedura esterna manuale**; eventuali costi/contratto effettivi non sono stati attestati. In caso di difficoltà con un DS errato occorre prima coordinarne correzione/rimozione presso IONOS e verificare le cache, non spegnere unilateralmente la firma Cloudflare.

**Readback Cloudflare 02/12, sola lettura:** zona `active`, `DNSSEC=disabled`, `Always Use HTTPS=on`, HSTS attivo `max_age=2592000`, senza subdomains/preload, e certificate pack universal/advanced `active`. Lo stato del **DS al parent `.me` resta non verificato** e non è inferibile dal GET Cloudflare. Nessuna modifica DNSSEC, DS, DNS, NS, Domain Guard, HSTS, certificati o billing. Prossimo gate: verifica parent/delega e baseline accesso sito/posta da reti/resolver validanti, recupero concordato, poi **GO specifico** per Cloudflare e separatamente per il registrar. [Runbook](cloudflare-workers-migration.md#host-1--riscontro-ionos-dnssec-con-nameserver-esterni-02122026) · [guida IONOS](https://www.ionos.it/aiuto/domini/utilizzare-un-proprio-name-server/dnssec-con-name-server-esterni/).

---
## HOST-1 — HSTS Production attivato il 01/12/2026

**GO mirato del proprietario:** richiesta «facciamolo» riferita esplicitamente a «Verificare HTTPS da rete esterna e attivare gradualmente HSTS». Ambito **solo HSTS** per `thelogbook.me`: nessun permesso implicito per DNSSEC, registrar/DS, DNS, certificati o servizi a pagamento.

**Preflight prima della scrittura:** Cloudflare GET: zona `active`, `Always Use HTTPS=on`, SSL mode `full`, TLS min 1.2 e TLS 1.3 `on`; pack certificate advanced/universal `active` per apex e wildcard; Custom Domain Production assegnato a `thelogbook-frontend`; record apex proxied; HSTS inizialmente disabilitato (`max_age=0`, senza subdomains/preload/nosniff). [Smoke HTTPS GitHub sul main v2.865.0](https://github.com/gernotfound/logbook/actions/runs/46697283200) `success`; inoltre un client esterno di lettura web ha recuperato `https://thelogbook.me/` prima e dopo la modifica e `https://thelogbook.me/?tab=training` dopo. La richiesta `http://` restituisce contenuti tramite la stessa fonte, ma **non espone status/Location/header**, quindi non prova un 301/302 né il redirect path/query; `curl` dall'ambiente di lavoro non riesce a risolvere il dominio. Il provider conferma il redirect desiderato tramite `Always Use HTTPS=on`, prova distinta dal client HTTP.

**Scrittura Cloudflare autorizzata ed eseguita:** singola `PATCH /zones/{zone_id}/settings/security_header` con `strict_transport_security={enabled:true,max_age:2592000,include_subdomains:false,preload:false,nosniff:false}`. La risposta PATCH e il successivo GET Cloudflare attestano **esattamente** i valori impostati: **HSTS attivo a livello di configurazione provider, 30 giorni (2.592.000 s)**; mantenuti `nosniff=false`, `include_subdomains=false`, `preload=false`. Nessun record DNS, nameserver, impostazione DNSSEC, certificato, Worker o D1 modificato in questo intervento.

**Postflight esterno verificato (01/12/2026, 17:17:39 UTC):** un servizio di controllo indipendente delle intestazioni HTTP ha restituito per `http://thelogbook.me/?tab=training` lo status **301** e `Location: https://thelogbook.me/?tab=training` (path e query conservati); la risposta HTTPS finale era **200 OK** con header effettivo `Strict-Transport-Security: max-age=2592000`, senza `includeSubDomains` né `preload`. [Prova di interrogazione esterna](https://api.hackertarget.com/httpheaders/?q=http%3A%2F%2Fthelogbook.me%2F%3Ftab%3Dtraining). Questa evidenza completa il controllo **redirect e header pubblici** dalla rete del servizio esterno e si aggiunge al readback Cloudflare; la fonte non espone l'intera catena del certificato né costituisce un test su Safari/iPhone fisico o da più reti. `curl` nell'ambiente locale resta bloccato dalla risoluzione DNS, problema della postazione e non dell'applicazione. Non aumentare `max-age`, modificare subdomains/preload o interrompere HTTPS senza nuovo GO.

**Recupero:** in caso di malfunzionamento attribuibile a HSTS, mantenere HTTPS attivo e verificare prima il guasto; una eventuale variazione `max-age=0` richiede autorizzazione appropriata e verifica header servito via HTTPS. I browser che hanno memorizzato la policy potrebbero mantenerla finché non ricevono l'header aggiornato o finché non scadono i 30 giorni. DNSSEC rimane `disabled` in attesa di IONOS, senza collegamento operativo a questa modifica. [Runbook](cloudflare-workers-migration.md#host-1--hsts-attivato-checklist-di-verifica-e-recupero-01122026) · [registro servizi](external-services-register.md#host-1--hsts-abilitato-su-cloudflare-01122026).

---

## HOST-1 · DNSSEC / HSTS / DNS — preflight operativo 01/12/2026

**Checkpoint operativo 01/12/2026 — risposta IONOS in attesa:** il product owner riferisce di aver **inviato un'email** al supporto IONOS per chiedere supporto all'inserimento/rimozione del `DS` con nameserver Cloudflare esterni, presenza di DS presso il registro `.me`, vincoli Domain Guard/DNS Pro e procedura di recupero. Invio **dichiarato dal proprietario**, non verificato tramite sistema di posta; risposta/accettazione tecnica e intervento **non** ricevuti né attestati. Non preparare o inviare parametri DNSKEY/DS ipotetici, non attivare DNSSEC mentre questo gate è aperto.

**Rilettura Cloudflare/GitHub 01/12/2026:** invariati `DNSSEC=disabled`, `HSTS=disabled`, `Always Use HTTPS=on`, TLS min 1.2/TLS1.3, certificate pack advanced/universal `active`, Custom Domain verso `thelogbook-frontend`, 11 record DNS e nessun `www`. `main` [`16056f79e9a40f923bffcadfbb849971d54bbd48`](https://github.com/gernotfound/logbook/commit/16056f79e9a40f923bffcadfbb849971d54bbd48) (v2.865.0): [Milestone Verification](https://github.com/gernotfound/logbook/actions/runs/46696297969) e [Cloudflare Workers Static Assets Production](https://github.com/gernotfound/logbook/actions/runs/46697283200) riportano `success`; lo smoke del rilascio usa richieste **HTTPS** e verifica i contenuti, **non** dimostra la redirezione da `http://` con path/query o l'HSTS su browser reale. Un tentativo di sonda esterna `curl` da questo ambiente non ha risolto né `thelogbook.me` né `dns.google` (`Could not resolve host`); la lettura web HTTP/HTTPS è fallita per errore interno del servizio. Sono **limiti della verifica**, non prova di indisponibilità del dominio. Restano da accertare: NS/DS dalla zona padre `.me`, redirect e certificato da rete reale, eventuale ricezione/rinvio posta. Nessun GO per modifiche live espresso.



**Ambito:** [runbook HOST-1](cloudflare-workers-migration.md#host-1--hsts-attivato-checklist-di-verifica-e-recupero-01122026), [runbook esecutivo](cloudflare-workers-migration.md#host-1--preflight-dnssec-hsts-e-dns-nessuna-modifica-eseguita). Ricognizione **sola lettura**, rischio **SENSITIVE** per perdita di accesso a sito e posta; richiesta generica di «procedere» autorizza il preflight e la documentazione **non** le modifiche live a DNSSEC, HSTS, record DNS o registrar. Nessuna configurazione Production cambiata.

**Evidenze Cloudflare GET (01/12/2026):** zona `thelogbook.me` `active`, nameserver assegnati `melany.ns.cloudflare.com` e `santino.ns.cloudflare.com`; Custom Domain Production assegnato a `thelogbook-frontend`. `DNSSEC.status=disabled` e `DS` non presente nella risposta di **questa zona Cloudflare**; **non prova** che non esista un DS obsoleto nel registro padre `.me`. HSTS `enabled=false`, `max_age=0`, `include_subdomains=false`, `preload=false`. `Always Use HTTPS=on`, SSL mode `full`, TLS minimo 1.2, TLS 1.3 `on`; due certificate pack (advanced/universal) `active` per apex e wildcard. **11 record DNS**: 1 AAAA proxied per l'apex, 5 CNAME DNS-only, 2 MX DNS-only, 3 TXT DNS-only; nessun record `www`. Presenti record email e di verifica gestiti da terzi; non alterarli in assenza di inventario di dipendenze/posta. Queste letture non attestano autenticazione/consegna effettiva delle email.

**IONOS – registrar e DNS con NS esterni (Browser + guida ufficiale):** la pagina autenticata `my.ionos.it/domain-dns-settings/thelogbook.me` mostra che IONOS gestisce il contratto del dominio e che **i record DNS visualizzati nella sua zona interna sono inattivi** perché sono in uso nameserver personali Cloudflare. **Non confondere** i record A/AAAA del Default Site IONOS con i record autorevoli Cloudflare né usare i pulsanti `Ripristinare del dominio`, `Aggiungi un record` o `DNS Pro / Ordina` per DNSSEC: cambiare i nameserver interromperebbe l'attuale delega. La schermata non offre una voce DNSSEC. La [guida IONOS per DNSSEC con nameserver esterni](https://www.ionos.it/aiuto/domini/utilizzare-un-proprio-name-server/dnssec-con-name-server-esterni/) indica di **contattare l'Assistenza Clienti IONOS** per l'inserimento del record `DS` usando i valori generati dal provider DNS; la [guida DNSSEC nativa IONOS](https://www.ionos.it/aiuto/domini/domain-guard/impostare-e-gestire-il-dnssec/) richiede nameserver standard IONOS e DNS Pro/Domain Guard, **non** è la procedura applicabile qui. La conferma che IONOS possa scrivere/rimuovere il DS per `.me` deve precedere ogni attivazione; il pannello non prova il contenuto del DS nella zona padre. Nessun acquisto e nessuna modifica eseguiti.

**Registrar/delega: evidenza incompleta.** L'API Cloudflare riporta precedenti nameserver `ui-dns.*` (indicazione **storica** di DNS hosting IONOS), ma `original_registrar=null`: il registrar **attuale non è accertato**. Un RDAP autoritativo e una query DS al parent `.me` non sono risultati accessibili dall'ambiente di verifica; `curl` sul dominio fallisce per risoluzione DNS **dell'ambiente**, non è prova di outage pubblico. Il redirect HTTP→HTTPS con path/query e la presentazione del certificato sul client non sono stati ritestati; il success del [frontend smoke GitHub sullo SHA precedente](https://github.com/gernotfound/logbook/actions/runs/46689900271) è una prova diversa, non la sonda multi-rete odierna.

**Stato decisionale:** DNSSEC **candidato, non attivato**; prima è obbligatorio sapere registrar e stato DS autoritativo, confermare la capacità di pubblicare/rimuovere il DS (manualmente o tramite CDS/CDNSKEY) e avere una finestra di verifica/recupero. HSTS **candidato successivo**, solo dopo controllo HTTPS su client/reti reali e conferma che HTTPS resterà attivo: proposta iniziale `max-age=2592000` (30 giorni), `includeSubDomains=false`, `preload=false`, senza cambiare `nosniff`. Il browser può ricordare HSTS per tutta la durata anche dopo il rollback della configurazione. Il record `www` è **opzionale/decisione prodotto**: non crearlo implicitamente; nessun intervento sui record sito e posta per il solo hardening. Il protocollo di intervento e STOP/recupero è nel runbook; ogni singola scrittura richiede un GO **specifico** del product owner, non trasferibile ai passaggi successivi. La sola attestazione di TLS/HSTS/DNSSEC non è GO fitness.

Fonti ufficiali: [Cloudflare DNSSEC](https://developers.cloudflare.com/dns/dnssec/), [catena DNSSEC e CDS](https://developers.cloudflare.com/dns/dnssec/validation-and-key-management/), [requisiti e rischi HSTS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/).

---

## Lettura hosting per Worker e piano Free — 01/12/2026

**Stato corrente verificato:** `main` [`b1d5a741869a5560b8f651f2984fb44d25339ece`](https://github.com/gernotfound/logbook/commit/b1d5a741869a5560b8f651f2984fb44d25339ece) (PR #1622, v2.864.0) ha modifiche CF-08 su pin Recovery e file versione, **non** sui documenti hosting di questa PR. Il precedente checkpoint qui sotto si riferisce a `main` v2.863.0. Il readback Cloudflare osserva alle **16:38 UTC** un frontend deployment successivo, `c14a69dc-dd22-4433-b2c3-4defdba74353`, versione `5eccc727-fcde-4dec-b2ec-341c8b5bce14`, traffico **100%**. La corrispondenza versione ↔ SHA GitHub non è stata provata dal solo readback.

**Workers plan (Browser, pagina autenticata):** per l'account risulta `Free — $0 — Current plan`, mentre `Paid — $5/mese + utilizzo` presenta `Upgrade`. Questa è la prova diretta del piano **Workers Free**, distinta da `Free Website` della zona e dall'endpoint `GET account/subscriptions` ancora **403** per il connettore. La stessa schermata indica, per Workers Free, **100.000 richieste/giorno**, **10 ms CPU massimo per richiesta** e **50 subrequest/richiesta**; non dimostra l'uso effettivo di ciascuna quota.

**Worker `thelogbook-frontend`, Production > Metrics (Browser, ultime 24 ore):** asset requests **5,42k**, asset cache hit **68,20%**; invocations **1,55k**, subrequests **9**, errors **0** (riquadro mostra anche `No data`), asset 4xx **1**, asset 5xx **0**. Riquadro CPU Time **186 µs**, P90 CPU **0,61 ms**, P99 **1 ms**; memoria P99 **1,38 MB**. Nelle breakdown di invocation status: **0** `Exceeded CPU Time Limits`, `Exceeded Memory`, `Internal`, `Load Shed`, `Uncaught Exception`. Il singolo 4xx asset non va descritto come incidente senza URL/causa; l'assenza di errori Worker non prova assenza di errori di protocollo applicativo. Le **asset requests** sono distinte dalle **invocations**: non sommare automaticamente questi contatori per stimare il consumo della quota Workers. **Nessun segnale di saturazione del frontend** in questa finestra; restano sconosciuti consumo totale account per calendario quota, 429/limit edge, picchi, uso di Kinde/API e quote di D1.

**Limite Browser:** `list_tabs` e `get_tab_context` leggono soltanto le schede già aperte; l'utente ha aperto personalmente Workers plans e Metrics. Non è stato svolto un percorso interattivo di navigazione, login, POST, PWA installata o test da iPhone reale; restano aperti i gate HOST-1/3 e [#1063](https://github.com/gernotfound/logbook/issues/1063). Nessun cambiamento a DNS, Workers, dati o billing.

---

## Verifica supplementare Cloudflare e browser — 01/12/2026

**Release e CI:** `main` [`90c030929b7ce40978308c094242649509c20110`](https://github.com/gernotfound/logbook/commit/90c030929b7ce40978308c094242649509c20110), v2.863.0, dopo PR #1619. [Main Release Gate e CodeQL #46689116816](https://github.com/gernotfound/logbook/actions/runs/46689116816), [API/AuthGate #46689751071](https://github.com/gernotfound/logbook/actions/runs/46689751071), [Kinde #46689806924](https://github.com/gernotfound/logbook/actions/runs/46689806924) e [Static Assets #46689900271](https://github.com/gernotfound/logbook/actions/runs/46689900271) risultano `success` **sullo stesso SHA**, inclusa la verifica smoke automatica. È una prova GitHub, distinta dalla lettura live Cloudflare e da un browser fisico.

**Provider Cloudflare (GET, nessuna scrittura):** dominio `thelogbook.me` `active`, zone plan `Free Website`; nameserver `melany` e `santino`; Always Use HTTPS `on`; SSL mode `full`, minimo TLS `1.2`, TLS 1.3 `on`, HSTS `off`; certificate pack advanced e universal `active` per apex e wildcard. DNSSEC `disabled`. Nessuna Workers Route di zona; Custom Domain Production assegnato al frontend e preview/URL `workers.dev` disabilitati. Script frontend con binding `APP_ORIGIN`, `ASSETS`, `D1_API`, `KINDE_HTTP`, `SESSION_RATE_LIMITER` (il service binding D1 non apre le route fitness). Deployment letto dopo il rilascio del nuovo `main`: `d9ea0f5c-86c6-40ad-becc-79a742f93452` / versione `91f3c422-fc57-4d8a-9fc4-8c689977aa39`, 100% (01/12 alle 16:21 UTC). Il readback dei tre ultimi version ID conferma gli stessi **cinque nomi/tipi di binding**, **non** compatibilità dei byte e delle vecchie schede né rollback riuscito.

**Piano Workers e metering:** `workers/account-settings.default_usage_model=standard` **non** determina il piano Workers Free/Paid; `GET account/subscriptions` restituisce **403**, come nel precedente audit CF-00. Non ritentare con endpoint alternativi per aggirare il permesso. La **scheda già aperta Cloudflare Account home, letta tramite Browser**, mostra nelle ultime 24 ore **7,74k richieste**, **1,6k invocazioni Worker**, **cache hit 48,74%**, **CPU P90 478 µs** e **Workers errors: 0 / No data**: sono metriche **aggregate dell'intero account** (comprende anche altri Worker), non dati attribuibili a TheLogBook, non quota residua e non prova di assenza errori. Per le **metriche specifiche frontend** vedere il checkpoint più recente sopra; non sono attestati 429 e consumi del backend/D1 né il totale di quote dell'account. Il piano Free è ora attestato dalla dashboard, non dal connettore: [CF-00](cf00-free-capacity.md). Non simulare carico su Production.

**Limite delle verifiche browser in questa sessione:** il Browser collegato ha permesso di leggere Account home e, **dopo apertura da parte dell'utente**, Workers plans e le metriche del frontend; **non di navigare autonomamente** o eseguire flussi web. Il fetch pubblico di `thelogbook.me` con il servizio web ha restituito un errore di accesso; un tentativo esterno `curl` non ha risolto il DNS nell'ambiente. Questi sono **limiti dei mezzi di verifica**, non prova di sito irraggiungibile. Non dichiarare testato redirect HTTP→HTTPS da client reale, certificato presentato al browser, DNS DS presso il registrar, installazione/offline/update su Safari/iPhone o delivery di posta. Gli E2E Chromium/Mobile Safari CI sono **test sintetici**, non un dispositivo fisico.

**HOST-3:** prima di chiedere GO rollback serve ancora la riconciliazione verificabile versione Cloudflare ↔ artefatto GitHub, asset storici/chunk e compatibilità gateway/Worker; l'uguaglianza dei binding non basta. Nessuna azione live eseguita.

---

## HOST-1–4 — perimetro hosting verificato il 01/12/2026

**GitHub (checkpoint, non prova permanente):** il branch di documentazione nasce da `main` [`90c030929b7ce40978308c094242649509c20110`](https://github.com/gernotfound/logbook/commit/90c030929b7ce40978308c094242649509c20110) (PR #1619, v2.863.0); la sua [CI main #46689116816](https://github.com/gernotfound/logbook/actions/runs/46689116816) era ancora in corso al momento della lettura, quindi non ne attestiamo il rilascio. Il checkpoint **precedente** `main` [`f0676c1d9db716a05c6e6f3a9e988e9ac634b507`](https://github.com/gernotfound/logbook/commit/f0676c1d9db716a05c6e6f3a9e988e9ac634b507) ha [Main Release Gate e CodeQL #46687244418](https://github.com/gernotfound/logbook/actions/runs/46687244418) `success` e [Static Assets #46688319248](https://github.com/gernotfound/logbook/actions/runs/46688319248) `success` **sullo stesso SHA precedente**. Il miglioramento dei retry per HTML, `/index.html` e shortcut è **già integrato** dalla [PR #1615](https://github.com/gernotfound/logbook/pull/1615) in v2.860.0; il workflow corrente prevede **otto tentativi bounded**, verificando byte esatti, MIME e `no-store`, senza accettare risultati divergenti. Le prove sintetiche non sostituiscono Safari/iPhone reali.

**Cloudflare (GET in sola lettura, 01/12/2026):** zona `thelogbook.me` `active`, piano **Free Website della zona** (non attestazione del piano Workers), `Always Use HTTPS=on`, `DNSSEC=disabled`; 11 record DNS nella zona (nessun `www` osservato) e certificate pack **advanced e universal `active`** per apex/wildcard. Custom Domain attivo sul Worker `thelogbook-frontend`, preview del dominio e sottodominio `workers.dev` disabilitati. Deployment frontend più recente letto: `a289e8d1-90af-4d71-a1f5-94a61cef8df0`, versione `ea0ac867-e63a-43ed-882f-386ed8429d71` al **100%**. La corrispondenza fra run e SHA è evidenza GitHub; il readback del deployment è evidenza distinta del provider. Non è una prova del fitness: il sito resta **identity-only**, fitness **NO-GO**.

**HOST-1 residuo:** il redirect HTTP→HTTPS con path/query è documentato come provato il **21/11/2026**, non ritestato in questo checkpoint; restano la verifica esterna del DS presso il registrar, i controlli reali dei certificati e degli URL alternativi e la prova di consegna della posta, senza cambiarne i record. DNSSEC, HSTS, eventuale `www` e modifiche a DNS/posta richiedono una decisione e un GO separati; non dare per obbligatoria una modifica solo perché manca una verifica.

**HOST-2/3/4 residuo:** il workflow smoke verifica il build distribuito ma non la persistenza guest/IndexedDB, le vecchie schede, l'offline e gli aggiornamenti su **Safari/iPhone fisico**; usare l'unica campagna integrata [#1063](https://github.com/gernotfound/logbook/issues/1063). Il [runbook di rollback](cloudflare-workers-migration.md#host-3--rollback-controllato-del-frontend-static-assets-procedura-non-eseguita) è preparato, ma nessun rollback live è stato eseguito: prima servono target ↔ build riconciliati, compatibilità con gateway/asset e **GO per quella versione Production**. Metriche di richieste/429/CPU e quota Workers residua non sono attestate: il [filone CF-00](cf00-free-capacity.md) documenta **403** su account/subscriptions e Analytics SQL, senza inferire traffico zero; l'eventuale accesso del titolare va risolto lì, senza nuovi servizi.

**Interventi del product owner, solo quando richiesti:** (1) eseguire il collaudo PWA da iPhone reale secondo #1063, preservando cache e dati locali; (2) fornire accesso autorizzato alle sole metriche/quote necessarie in CF-00, senza condividere segreti; (3) decidere separatamente eventuali modifiche DNS/DNSSEC/HSTS; (4) autorizzare un rollback **solo dopo** un preflight target-specifico. Nessuna di queste attività è autorizzata dalla sola modifica di documentazione su branch. I controlli HOST-1–4 residui restano documentati nei file operativi; l'accettazione funzionale rimane tracciata in [CF-09 #1063](https://github.com/gernotfound/logbook/issues/1063), separata dal GO funzionale.

---

## Checkpoint storico precedente — GitHub e rilascio frontend del 01/12/2026

**Ultima baseline verificata:** [`main 5afd003930a2a44527400e40aaa8a76d50b6cf47`](https://github.com/gernotfound/logbook/commit/5afd003930a2a44527400e40aaa8a76d50b6cf47), v2.859.0, [PR #1614](https://github.com/gernotfound/logbook/pull/1614) integrata. [Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46671103828) riusciti; [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/46671637834) e [Kinde](https://github.com/gernotfound/logbook/actions/runs/46671704641) riusciti. [Static Assets](https://github.com/gernotfound/logbook/actions/runs/46671807686) ha fallito al primo tentativo sul byte-match di `/index.html` dopo il deploy, ma il secondo tentativo **è riuscito sullo stesso SHA**, incluso smoke dei byte pubblici e lease. Una finestra bounded più ampia, senza allentare il confronto, è in [PR draft #1615](https://github.com/gernotfound/logbook/pull/1615), **non integrata né distribuita** a questo checkpoint.

La catena di rilascio [#1610](https://github.com/gernotfound/logbook/pull/1610) e il rafforzamento [#1611](https://github.com/gernotfound/logbook/pull/1611) sono **già integrati**. Anche [#1605](https://github.com/gernotfound/logbook/pull/1605), [#1612](https://github.com/gernotfound/logbook/pull/1612) e [#1613](https://github.com/gernotfound/logbook/pull/1613) sono stati integrati; ciò **non attiva** automaticamente Recovery enforcement, unseal, salute, cancellazione reale né GO fitness. Il frontend pubblico resta Kinde **identity-only**. L'attivazione dei gate identità/Recovery e le prove provider devono seguire [la procedura dedicata](cf03-recovery-identity-rollout.md), con autorizzazioni specifiche dove previste.

**Nota di lettura:** le sezioni datate che seguono conservano checkpoint preparatori e descrivono talvolta le PR #1605, #1610 e #1611 come «candidate» o «non ancora integrate». Quelle frasi sono **storiche** e non rappresentano più lo stato del codice o il deployment attuale. Le evidenze runtime sono riferite alle rispettive run e non garantiscono uno stato futuro del provider; prima di ulteriori operazioni ricontrollare SHA, branch, issue, configurazione Cloudflare e vincoli di `AGENTS.md`.

## TEST — hardening pre-pubblicazione frontend (candidato, 01/12/2026)

Il branch `TEST-cloudflare-release-order-20261201` recepisce da `main` la catena
di eventi proposta nella PR #1610 (CI → API/AuthGate → Kinde → frontend).
Non reintroduce il precedente coordinamento con polling: prima di pubblicare
Static Assets rafforza il gate con il readback strict di **entrambi** i Worker
privati (Kinde e API/AuthGate) e con un nuovo controllo di `main` immediatamente
prima del comando Wrangler. Inoltre un dispatch manuale frontend rifiuta il
riutilizzo di una vecchia run Kinde riuscita se la più recente sullo stesso
SHA è fallita o non è terminata. Regression test sintetici in
`tests/cloudflare/cf02-api-isolation.node.mjs`; nessun rilascio o modifica
Production prevista dalla sola PR TEST.

## Coordinamento rilascio Cloudflare — candidato 01/12/2026

Il precedente trigger parallelo su `Milestone Verification` poteva avviare lo smoke frontend mentre Kinde non aveva ancora terminato il deployment: nella run frontend #46650446771 (primo attempt) l'attestazione Kinde ha rifiutato il binding `RECOVERY_DB` ancora assente, mentre API/AuthGate erano già pronti. Lo stesso SHA è poi passato al secondo attempt senza bypass.

Il candidato di rilascio cambia la catena automatica in `Milestone Verification` → `Cloudflare Isolated D1 API (private only)` → `Cloudflare Kinde HTTP Worker (private, main-only)` → `Cloudflare Workers Static Assets Production`, rispettando i **tre livelli massimi** di `workflow_run` dopo la CI. Ciascun passaggio esige run/attempt, stesso SHA, branch/repository trusted, conclusione e job richiesto `success`; Main Release Gate, CodeQL, readback Cloudflare, main lease e smoke finale restano obbligatori. I controlli di skip dei Worker che non sono cambiati conservano l'obbligo di readback live (nessun redeploy evitabile). Il dispatch manuale del frontend può procedere solo con Kinde già attestato sullo stesso SHA. Questa sezione descrive una **proposta non ancora distribuita**; un merge va seguito da CI post-merge e attestazioni provider.

## T1 — Preflight Recovery/Kinde Production e piano rollout (01/12/2026)

[Procedura coordinata CRITICAL](cf03-recovery-identity-rollout.md)
(prima di binding, flag, unseal o collaudi umani). GitHub:
verificare gli SHA attuali; PR draft T1 #1605. **Readback Cloudflare in sola lettura:** D1 app
Production `eu` con 21 migrazioni, Recovery separata `eu` con 5
migrazioni; Recovery `sealed` / gen 1, zero deny account e floor,
1 principal e 1 sessione attivi ma zero target Kinde cifrati,
consensi/soggetti sanitari e ciphertext. Kinde/AuthGate senza
`RECOVERY_DB`; API privata con Recovery separata. Workers.dev,
preview e schedules disabilitati sui tre Worker privati.
La preparazione tecnica nel ramo T1 rafforza la prova di negazione
account+generazione in **entrambe** le letture primary del guard.
I **manifest candidati T1** aggiungono un binding Recovery inerte
a Kinde e AuthGate, senza opt-in né pin; le whitelist pre-deploy
ammettono il binding mancante solo prima della distribuzione, mentre
il readback finale richiede la D1 separata su entrambi i Worker.
Questi cambiamenti non sono ancora in Production: merge T1 avvierebbe
deploy automatici e serve GO specifico. L'account già presente
era soltanto un test per il PO: **non è un blocco all'enforcement
identità**, né autorizza reset, cancellazioni o backfill.
Fitness e cancellazione account reale restano NO-GO.


## T1 CF-03/08 — Preflight Kinde prima di redirect OAuth (01/12/2026, candidato)

Il branch T1 / PR #1605 rafforza l'attivazione futura del guard identità
Recovery: se esplicitamente abilitato, login e registrazione Kinde
richiedono una generazione Recovery **open** e pinnata, dopo il rate limit
ma prima del salvataggio dello state PKCE; lo stato viene ricontrollato
dopo il salvataggio e prima del redirect. Il callback mantiene la
verifica owner-specific su deny indipendente; start e callback non sono
equivalenti. Failure di binding, pin, sealed e race ritorna 503
senza cookie e senza redirect. La mancata corrispondenza del
database Recovery non viene assorbita da fallback applicativi.

**Preflight runtime verificato in sola lettura:** D1 Recovery Production
`eu` `sealed` / gen1, schema deny account presente; AuthGate e Kinde
HTTP con solo binding `DB`, API privata con `DB` + `RECOVERY_DB`.
Quindi opt-in non attivabile senza configurazione coordinata e permesso
operativo specifico; una pubblicazione non coordinata può interrompere
login e sessioni. Nessun nuovo flag o binding nel manifest di rilascio,
nessun unseal e nessun GO fitness.


## CF-05/06/08 · Rights-only dopo cancellazione account (T1, candidato 01/12/2026)

**Finding verificato in codice:** la D1 Recovery registra l'account erasure
in `recovery_account_erasure_denials`, ma lascia lo stato di consenso sanitario
`withdrawn` se lo era già. La precedente verifica rights-only guardava
solo stato withdrawn e cutoff terminale: un rollback della D1 applicativa
poteva far riconsegnare ciphertext e ADK storici nonostante la cancellazione
account già accettata. Il candidato nel branch `T1` / PR #1605 completa
la prova rights-only con il deny account nella stessa lettura primaria
del registro esterno, sia per document scan sia per rilascio ADK, con
readback post-crypto. Test sintetici OAuth Kinde/SQLite e race di erasure;
nessuna D1 Production alterata o account reale cancellato.

Il fix resta candidato non integrato e non certifica rollout dei binding
Kinde/AuthGate, stato open Recovery, cancelleria provider, restore o GO
fitness. Diritti dopo la sola revoca sanitaria restano ammessi nel perimetro
già autorizzato; dopo decisione di cancellazione account sono negati.


## CF-03/08 · Fence identità account Kinde — candidato T1, 01/12/2026

Il branch `T1` (PR #1605) contiene il primo collegamento candidato tra
callback OAuth/sessione Kinde, AuthGate privato e deny indipendente in
Recovery: la funzione condivisa richiede configurazione esplicita, D1
indipendente, pin esterno della generazione aperta e readback bounded.
Il provisioner verifica Recovery **prima** di registrare una nuova
identità nella D1 applicativa; il callback ricontrolla prima e dopo
l'emissione dei cookie. Le risposte
sessione/claim autorizzato sono bloccate se una decisione irreversibile
è sopravvissuta a un rollback applicativo. Regressioni su due SQLite
indipendenti, OAuth firmato sintetico e Worker reali del repository
coprono deny, nuove sessioni, isolamento UID, registry sealed/mancante
e pin obsoleto.

**Questo è solo candidato:** nessun `CF08_IDENTITY_RECOVERY_FENCE`
nei manifest Production, nessun binding `RECOVERY_DB` nei Worker
Kinde/AuthGate. L'assenza del flag lascia invariato il percorso pubblico
identity-only; la verifica Recovery aggiuntiva **non è ancora attiva**.
Dopo l'eventuale gate tecnico occorrerà approvare e verificare binding,
IAM, pin, stato open, rollout coordinato, osservabilità e rollback
prima dell'abilitazione. Un controllo HTTP positivo non dimostra
cold-restore KEK, multi-device o GO salute; nessuna operazione live
è stata compiuta da questa modifica.


## CF-08 · Censimento delle identità Kinde senza consenso (T1, candidato 01/12/2026)

Il preflight **solo diagnostico** di restore censisce ora anche `auth_principals`
della D1 applicativa, con limiti bounded, due letture e controllo degli stati
fra i checkpoint. Un principal non presente in `sync_subjects` è coperto
soltanto da un intento di cancellazione verificato contro il deny indipendente.
Un account identity-only attivo senza consenso non possiede ancora una prova
di copertura esterna: il censimento lo segnala come `blocked`, invece di
restituire un falso `consistent-for-diagnostics-only`. Le regressioni usano
D1 SQLite sintetiche con e senza sessione dell'account non coperto.

**Candidato T1, non integrato e non eseguito su Production:** resta possibile
perdere sessioni o modifiche post-bookmark fra due letture, e non esiste
uno snapshot atomico fra D1 applicativa e Recovery. L'esito diagnostico
favorevole non consente restore, riapertura di sessioni o GO fitness.
Le barriere runtime di login e i protocolli di ripristino restano aperti
in #1062.


## CF-00 · Metriche Workers e D1 Production (02/12/2026)

[Readback aggregato GraphQL della settimana 25/11–01/12 UTC](cf00-free-capacity.md#metriche-aggregate-production-rilevate-il-2-dicembre-2026). CPU p99 API privata **9,338 ms** (34 richieste) e Kinde **9,170 ms** (662 richieste). Picchi delle due D1 TheLogBook **5.984 righe lette/giorno** e **315 scritte/giorno** nella finestra. La misura riguarda il perimetro identity-only e i Worker privati già distribuiti. B3/B4 restano parziali. Piano Workers e profilo fitness del collaudo ancora da attestare nella [#1054](https://github.com/gernotfound/logbook/issues/1054).

## CF-00 · Quota Free e modello sintetico (01/12/2026; T2)

[Capacità e limiti Free — fonte operativa](cf00-free-capacity.md): quote ufficiali, inventario provider read-only del 01/12, piano di scansioni SQL e modello riproducibile per 100/500/1.000 DAU. Zona Free Website verificata ma account Workers/billing non leggibile (403), Analytics SQL aggregato non leggibile (403), nuova quota Observability Free 0,5 GB/giorno dal 01/12; condizioni prima del GO. **Nessun benchmark fitness Production**; il piano Kinde Free è attestato solo da un readback storico del 30/11, non da nuova verifica in tenant; il listino include **1 webhook**, con route candidata firmata `user.deleted` CF-06 tuttora non attivata e slot live non censiti. Il GET aggregato Analytics SQL 01/12 è stato rifiutato con **HTTP 403**. Resta **NO-GO fitness**; la checklist B1–B5 è solo nella [#1054](https://github.com/gernotfound/logbook/issues/1054).


## CF-05 · SEC-1: preflight KEK Production e stato T3 (30/11/2026)

**Baseline GitHub:** la [PR #1592](https://github.com/gernotfound/logbook/pull/1592)
è **integrata** in `main` al commit
[`4c45c50c253a0ce7e59fb592aac1a0547f356895`](https://github.com/gernotfound/logbook/commit/4c45c50c253a0ce7e59fb592aac1a0547f356895),
v2.841.0. Il candidato `797ad6700c90ced627e5c31292377983d446d41b`
ha superato [Canonical Verification/CodeQL e otto shard E2E](https://github.com/gernotfound/logbook/actions/runs/46490007490);
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46490993739)
sul commit integrato sono riusciti. I workflow Cloudflare
[API privata](https://github.com/gernotfound/logbook/actions/runs/46491605767),
[Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46491605851) e
[frontend](https://github.com/gernotfound/logbook/actions/runs/46491605922)
sono `success` sul medesimo SHA. CI, workflow e deploy **non** provano
un cold-restore della KEK Production né autorizzano il fitness.

**Codice e fixture:** le regressioni locali/CI dell'integrazione T3
ripristinano copie SQLite indipendenti di D1 app e Recovery, riaprono
ADK e ciphertext sintetici (root e shard) con la *stessa KEK sintetica*
e negano il rilascio con secret assente/diverso/corrotto senza nuova
issuance o perdita del ledger. Gli export candidati applicano budget
cumulativo e finale di 64 MiB senza troncare, mentre il pre-withdrawal
ricontrolla le evidenze locali dopo la serializzazione. Sono prove
sintetiche, non di custodia esterna o di dati Production.

**Inventario Cloudflare di sola lettura (30/11, snapshot, non stato continuo):**
i binding e i deployment del Worker `thelogbook-api-isolated` sono stati
riletti dal provider. `CLOUD_ACCOUNT_KEK_V1` compare *solo per nome e
tipo* `secret_text`; il valore non è stato letto. `DB` punta alla D1
Production applicativa `347ead53-e44d-4507-8c8f-94d1d3bf1fd5` e
`RECOVERY_DB` alla D1 Production distinta
`b06447f8-47f2-476e-9772-332af43f1c29`, entrambe con
`jurisdiction=eu`. L'unico Custom Domain TheLogBook è
`thelogbook.me` sul frontend; zero Workers Routes, nessun dominio dei
Worker privati e `workers.dev`/preview disabilitati.

| Boundary letto | Risultato SQL aggregato sul provider |
| --- | --- |
| Migrazioni D1 app | `0001–0021` presenti nel ledger; `0021` **applicata** |
| Custodia/replica D1 app | `cloud_key_issuance=0`, `cloud_account_keys=0`, `sync_documents=0` |
| Consenso e salute D1 app | `sync_subjects=0`, `health_consent_acceptances=0`, `health_erasure_jobs=0` |
| Identità D1 app | `auth_principals=1`, `auth_sessions=1`: **non** chiamare la D1 vuota e non inferire l'identità di quei record |
| Migrazioni D1 Recovery | `0001–0005` presenti nel ledger |
| Controllo Recovery | `sealed`, generazione `1`; zero owner fence, cutoff e account deny |

Le letture hanno usato solo metadata, elenco di oggetti e conteggi SQL:
**nessun** valore di secret, UID, record sanitario o ciphertext è stato
estratto. L'assenza di ADK/issuance esistenti impedisce oggi di provare
il recupero di ciphertext Production preesistenti. La presenza di una
sessione/principal non autorizza a usarli come identità di collaudo.

**Matrice SEC-1 al checkpoint del 30/11/2026 (storico, non stato corrente):** la riga sulla custodia riflette l'assenza della conferma *a quella data*. Il proprietario ha **confermato il 05/12 la disponibilità della copia esterna e dichiarato successivamente di averne verificato personalmente la corrispondenza con la KEK Production**, richiedendo di non ripetere il confronto. Quest'ultima è una verifica dichiarata dal custode, non una prova live indipendente osservata dagli agenti. Per le decisioni correnti non usare la checklist storica: consultare il [registro SEC-1A–D](cloudflare-d1-recovery.md#primo-campione-e-custodia) e il gate C3 della [#1063](https://github.com/gernotfound/logbook/issues/1063).

| Gate | Stato e limite |
| --- | --- |
| Identità/configurazione Worker, binding e due D1 | **Osservato** solo per metadati, tipo e stato al checkpoint; non attesta identità della KEK |
| Ledger issuance e generazione Recovery | **Osservati** in sola lettura; nessuna ADK e nessun ciphertext attuali da recuperare |
| Custodia indipendente della **stessa** KEK Production | **NON PROVATA**: serve attestazione del custode umano, senza condividere chiavi, password o fingerprint |
| ADK e root/shard sintetici già emessi sulla baseline live | **ASSENTI** al checkpoint: creazione e selezione owner richiedono separato GO operativo nella sola campagna #1063 |
| Cold-restore isolato con copia esterna, AEAD, ledger e negative test | **NON ESEGUITO** su Production: richiede precondizioni, operatore e GO specifico |
| RPO/RTO, dati multi-device, revoca, Recovery e consenso integrati | **NON PROVATI** da questo preflight; competenze CF-03/04/06/08 e #1063 |

**STOP:** non richiedere ora login o operazioni manuali di collaudo;
non rigenerare una KEK o ADK, leggere/esportare/ruotare secret, effettuare
scritture D1, restore, deploy o test distruttivi. In particolare,
il binding `secret_text` non certifica una copia identica indipendente.
La prova reale segue **esclusivamente** le precondizioni e gli STOP di
[cloudflare-d1-recovery.md](cloudflare-d1-recovery.md), con un GO Production
specifico quando esista un'azione rischiosa concretamente pronta.
**CF-05 resta PARZIALE; fitness NO-GO.**

## CF-05 · SEC-5: export pre-revoca senza issuance implicita (T3, 30/11/2026)

La raccolta comune `captureKindeCandidatePreWithdrawalSources()`, usata da
evidenze pre-revoca, Backup Schema 3 candidato e percorsi di recupero delle
repliche ritirate, invoca ora il boundary ADK **solo** con
`purpose='recovery-inspect'`. Il precedente default `sync` avrebbe
potuto emettere una nuova ADK D1 durante un'operazione dichiarata read-only
qualora il consenso fosse attivo ma mancasse la chiave cloud. `sync` rimane
disponibile separatamente nel bootstrap/hydration autenticato, dove
l'eventuale issuance è intenzionale e vincolata ai gate trusted.

La nuova regressione usa Worker API, AuthGate, schema SQLite app/Recovery,
consenso trusted e vault locale sintetici: su ADK assente entrambi gli export
falliscono **senza** issuance, chiavi o documenti cloud e senza eseguire scan
o commit; su ADK esistente il backup continua a usare lo scopo read-only.
Il test locale in questa sessione non è stato eseguito: l'esito CI va letto
sullo SHA esatto della [PR T3 #1597](https://github.com/gernotfound/logbook/pull/1597).
La correzione non monta il fitness né modifica il provider Production.

## CF-02 · T1 — readback Production e riesame INFRA-3 (30/11/2026)

**Checkpoint GitHub verificato, non versione futura garantita:** `main`
`4c45c50c253a0ce7e59fb592aac1a0547f356895` (v2.841.0).
[PR CF-05 #1592](https://github.com/gernotfound/logbook/pull/1592)
squash-merged sullo stesso SHA; candidata exact-SHA
`797ad6700c90ced627e5c31292377983d446d41b`,
[CI PR con Canonical/CodeQL e otto shard browser success](https://github.com/gernotfound/logbook/actions/runs/46490007490).
[Main Release Gate e CodeQL success](https://github.com/gernotfound/logbook/actions/runs/46490993739),
[Static Assets deploy e smoke success](https://github.com/gernotfound/logbook/actions/runs/46491605922).
I workflow [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/46491605767)
e [Kinde](https://github.com/gernotfound/logbook/actions/runs/46491605851)
sono `success` **con deploy saltati**, ma con step `Verify unchanged private Worker
on deploy skip` riuscito. [Firestore](https://github.com/gernotfound/logbook/actions/runs/46491605931)
`success`; nessuna inferenza su GO salute da questi workflow.

**Readback Cloudflare distinto (GET non mutanti, nessun valore segreto):**
quattro Worker TheLogBook; solo Custom Domain `thelogbook.me` sul
frontend, zona `active`, **zero Workers Routes**. Per tutti i Worker
`workers.dev` e preview disabilitati, nessun cron. Frontend con
`APP_ORIGIN`, `ASSETS`, `D1_API` (API privata), `KINDE_HTTP` (Kinde
privato), **zero secret**. API privata con `AUTH_GATE`, `DB`,
`RECOVERY_DB` e `CLOUD_ACCOUNT_KEK_V1` visto soltanto come
`secret_text`; AuthGate e Kinde conservano i binding previsti, senza
abilitazione di cancellazione Production. Frontend deployment
`d145dd78-2407-4e92-93fe-d04ebe5b655d`, versione
`807d609d-ead8-451d-bcef-c56324df7005` al 100%;
i tre Worker privati conservano le versioni precedenti ai workflow
skip. Sole due D1 TheLogBook Production, **app e Recovery indipendenti**,
entrambe `jurisdiction=eu`, read replication `disabled` e bookmark
disponibile. **Readback SQL di metadati successivo, sola lettura:** ledger app 21
(0001–0021) e Recovery 5 (0001–0005), ID sequenziali senza salti,
nome/file di ogni migration coerente con le directory GitHub di
`main 4c45c50c` e oggetti SQL 124 app (28 tabelle, 8 indici,
87 trigger, 1 vista) e 21 Recovery (4 tabelle, 1 indice,
16 trigger), escludendo gli oggetti D1. Recovery `sealed/generation=1`
letto direttamente da `recovery_control`. I binding D1 dei Worker
sono stati confrontati con gli identificativi della coppia Production:
`DB` verso app su API/AuthGate/Kinde, `RECOVERY_DB` solo verso Recovery
su API. **Non eseguito** il confronto integrale di SQL DDL e relativi
hash ricostruiti dalle migrazioni: il verificatore canonico
`scripts/verify-cf02-production-schema.mjs` rimane il gate da usare
prima di una migrazione o del GO. Nessuna tabella di dati personali letta,
nessuna scrittura provider.

**INFRA-3 / PR #1592:** controllato il diff: scansioni export limitate
a 64 MiB cumulativi *prima* di conservare pagine, senza imporre lo stesso
limite al sync ordinario; export pre-revoca con nuova rilettura di envelope
e witness dopo la serializzazione; cold-restore su KEK **sintetica** e D1
SQLite separate. Non è stato osservato un difetto runtime nuovo dimostrato
da questo riesame statico, né sono stati eseguiti test locali. Persistono
i gate indipendenti: recuperabilità della **stessa KEK Production** e
custodia esterna, ledger/schema D1 attuale, anti-resurrection/rollback
CF-08, journal e lost ACK CF-04, Safari/iOS, IAM minimo, WAF/quote,
consenso/erasure e GO #1063. Il monitor giornaliero `picomatch`
[run #46503679910](https://github.com/gernotfound/logbook/actions/runs/46503679910)
è fallito su HTTP **403** dell'API GitHub upstream: evento distinto dalla
CI canonica, senza prova di una vulnerabilità nuova o di una fix pubblicata.

**Stato:** INFRA-1–5 PARZIALI, fitness Production **NO-GO**.
Nessuna nuova D1, scrittura provider, segreto letto, modifica di policy
HTTP o deploy manuale in questo riesame.

## CF-05 · Cold-restore e limiti export — candidato T3 (30/11/2026)

La [PR #1592](https://github.com/gernotfound/logbook/pull/1592)
prepara due protezioni locali/CI distinte: recupero verificato di ADK e
ciphertext già cifrati su backup separati delle due D1 con la **stessa KEK
sintetica**, e budget cumulativo di 64 MiB durante le scansioni cloud di
backup/diritti, con errore integrale al superamento invece di export parziale.
L'export di evidenze pre-revoca ricontrolla anche le copie locali **dopo**
la serializzazione: una bozza cambiata in ritardo blocca il file, senza
pretendere atomicità fra schede, IndexedDB e D1.
Il candidato T3, riallineato sulla base `bc8e3ca80aece5090d312af5a63127e3e1695c95`
(CF-03 #1596, CF-07 #1593 e CF-02 #1595 preservate), è stato
verificato sullo SHA esatto `797ad6700c90ced627e5c31292377983d446d41b`
e integrato in `main` `4c45c50c253a0ce7e59fb592aac1a0547f356895`
(v2.841.0).
La regola `secure-storage.md` separa i moduli Firebase/Vercel **legacy**
(backend sospeso al checkpoint; progetto Vercel eliminato l'08/12, chiamanti legacy nel repository) dalla custodia Kinde/Workers/D1.
Nessuno dei due percorsi prova una copia indipendente della **KEK Production
Cloudflare**: il precedente readback conferma soltanto il binding
`CLOUD_ACCOUNT_KEK_V1` come `secret_text`, non la sua identità, l'integrità
di una copia esterna o un cold-restore reale. Per quest'ultimo vale il
[protocollo con STOP](cloudflare-d1-recovery.md), con GO Production specifico.
Il merge su `main` attiva workflow automatici di deploy del frontend:
la CI verde non autorizza da sola fitness, rotazione, lettura dei secret o
scritture D1. **CF-05 resta PARZIALE / fitness NO-GO.**

## CF-07 · Budget HTTP finiti e limiti dell'antiabuso (30/11/2026)

La [PR T4 #1593](https://github.com/gernotfound/logbook/pull/1593)
introduce regressioni e protezioni per tre stream che prima potevano
restare pendenti o eludere un limite espresso solo in byte: webhook
Kinde `user.deleted`, risposte Kinde Management/M2M e flussi di chunk vuoti
nelle letture HTTP Kinde e D1. Letture, scadenze e numero di chunk hanno
ora budget finiti; errore/timeout non costituiscono prova di cancellazione
o ACK replica. Non cambia la policy pubblica: `/v1/*` fitness rimane 404
e i Worker privati conservano guard indipendenti. La CI della PR non prova
che il codice sia già pubblicato, né un webhook attivato.

Il [readback Cloudflare di sola lettura e l'audit DEF-1–5](cf07-edge-security-audit-20261130.md)
distinguono quattro Worker, un solo Custom Domain, zero Workers Routes,
`workers.dev`/preview disabilitati, binding rate-limit OAuth 20/60 s e
AuthGate 60/60 s, da **enforcement WAF non attestato** (entrypoint
consultati: 404). Il limite AuthGate per hash di sessione non aggrega
cookie casuali differenti: soglie pre-Worker su `/api/auth/session`
richiedono prima una baseline per evitare falsi positivi su NAT/IPv6.
Analytics SQL ha restituito soltanto stime aggregate campionate per parte
del 30/11, non un benchmark Free da estrapolare a 100/500/1.000 utenti.
Turnstile e Web Analytics non sono stati attivati; nessuna regola
Cloudflare è stata modificata. **CF-07 ancora PARZIALE / fitness NO-GO**.

## CF-03 · Regressioni OAuth/sessioni integrate, runtime ancora parziale (30/11/2026)

La [PR #1591](https://github.com/gernotfound/logbook/pull/1591), filone
T2/CF-03, è stata integrata con squash merge in `main`
`9e4c9eec221b199461522e5765da1991f1d84c19` (v2.837.0). Il tree
`fdae8521109b8b2b7902fdeba568b15f1e1d57f1` coincide con quello del
candidato GitHub `8a47914ab282df0066541d3cb69074aee285dd88`, verificato
dalla [CI exact-SHA](https://github.com/gernotfound/logbook/actions/runs/46472949732)
con CodeQL, tutti gli shard e Canonical Verification **SUCCESS**. L'incremento
aggiunge soltanto regressioni su tre callback OAuth concorrenti dello stesso
state e sul percorso A→B→A attraverso Kinde HTTP/AuthGate/consenso/D1
**sintetici**: monouso, owner stabile, CSRF isolato, sessioni simultanee e
revoca per epoch. Non modifica il codice runtime, i Worker, D1, le policy di
sessione o le API pubbliche.

Il merge e la CI non dimostrano sul nuovo baseline Production verifica email,
password ≥15 anche dopo reset, OTP, linking Google, logout SSO, multi-device,
Safari/iOS o `auth_time` reale per la cancellazione. Le prove browser del
27/11 precedono il fresh start del 29/11. Il frontend resta **identity-only**;
consenso/ADK, journal, ACK, recupero e cancellazione effettiva dipendono dai
gate CF-04/05/06/07 e dalla composizione della PWA coordinata in #1053. **AUTH P0 PARZIALE,
fitness NO-GO**. Nessun collaudo con account reali/sintetici, mutazione
Kinde o attivazione fitness è stato eseguito in T2.

## CF-02 · Rilascio T1 #1594, provider e smoke HTTP (30/11/2026)

Con mandato esplicito del PO, la [PR #1594](https://github.com/gernotfound/logbook/pull/1594)
è stata integrata via squash su `main`
`52560862e1639fae866f2230c793b93c44d4b7de` (v2.836.0), con
tree identico al candidato `4ec5d4bab0936a14f17a6df12e8a9bc8d0882fb2`.
La [CI della PR](https://github.com/gernotfound/logbook/actions/runs/46470475869),
il [Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46472058081)
e i workflow automatici
[frontend](https://github.com/gernotfound/logbook/actions/runs/46472695235),
[API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/46472695213),
[Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46472695582) e
[Firestore](https://github.com/gernotfound/logbook/actions/runs/46472695417)
sono tutti `success` sullo SHA integrato. I due Worker privati hanno
eseguito preflight, deploy gated e readback strict. La correzione INFRA-4
impone inoltre il readback strict **anche quando un rilascio salta
il redeploy**. Il percorso, non eseguito dalle run #1594, è stato poi
osservato in Production sul successivo `main` `9e4c9eec...`:
[Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46475083115)
e [API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/46475083269)
hanno concluso `success` lo step `Verify unchanged private Worker on deploy skip`,
con gli step di deploy `skipped`. [Frontend](https://github.com/gernotfound/logbook/actions/runs/46475083279)
e [Firestore](https://github.com/gernotfound/logbook/actions/runs/46475083162)
hanno a loro volta concluso `success` dopo #1591. Il frontend ha effettuato
un deploy automatico con smoke; il readback indipendente successivo ha
confermato `thelogbook.me`, i due service binding, `workers.dev`/preview
disabilitati, nessun cron e il secret test-owner ancora assente.

Il successivo readback Cloudflare indipendente e non mutante ha confermato
quattro Worker, i service binding frontend `D1_API` e `KINDE_HTTP`,
una D1 applicativa e una Recovery distinte, entrambe `jurisdiction=eu`,
replica di lettura disabilitata e bookmark disponibili. KEK API e cinque
secret Kinde sono stati verificati **solo per presenza/nome/tipo**;
nessun valore è stato letto. L'unico Custom Domain TheLogBook è
`thelogbook.me`, senza Workers Routes di zona, cron, `workers.dev`
o preview attivi; il secret frontend `D1_TEST_OWNER_SHA256` non è presente.

Lo **smoke HTTP diretto, dopo il ritiro del secret**, ha restituito
`200` con MIME corretto per `/`, `/manifest.webmanifest` e `/sw.js`;
`/v1/sync`, `/v1/fitness` e un pathname inesistente restituiscono
`404` e `Cache-Control: no-store`. Il workflow frontend ha completato
anche lo smoke byte-esatto. Il client HTTPS ha validato il collegamento TLS,
non un audit completo della sua configurazione. Il confine fitness
rimane chiuso nei percorsi osservati, **non** è un GO di attivazione.

**Limiti:** il verificatore read-only DDL già integrato da
[#1586](https://github.com/gernotfound/logbook/pull/1586) non è stato
rieseguito dopo #1594 perché l'ambiente locale non espone le credenziali
D1 in lettura richieste; non sostituirlo con un verificatore equivalente.
Restano non attestati IAM minimo effettivo, enforcement WAF/quote,
Recovery cold-restore e rollback anti-resurrection. Il sigillo Recovery
`sealed`/generazione 1 ha una prova SQL precedente, **non** una nuova
lettura SQL di questo checkpoint.

**Correzione INFRA-3 — [PR T1 #1595](https://github.com/gernotfound/logbook/pull/1595):**
il reload PWA `update-required` procedeva nonostante `localPersistenceBlocked`;
due regressioni hanno riprodotto il difetto prima della correzione e
tre casi ora verificano l'errore prima e dopo l'attesa SW e lo snapshot
workout cambiato nell'attesa. La
[Milestone Verification #46474889819](https://github.com/gernotfound/logbook/actions/runs/46474889819)
è `success` sull'esatto candidato storico `38b10e3c...` (v2.838.0), con
CodeQL, suite complete ed E2E. I successivi merge CF-03 #1596 e CF-07 #1593
hanno portato `main` a `17c05231...` (v2.839.0): ogni candidato successivo
richiede bump v2.840.0 e **nuove prove exact-SHA**, Main Release Gate dopo
l'eventuale merge e attestazione separata del runtime. L'evoluzione PWA
non autorizza di per sé l'apertura delle API fitness.

## CF-02 · Ritiro del secret frontend obsoleto (30/11/2026)

Con GO specifico del PO, cancellato soltanto `D1_TEST_OWNER_SHA256` dal Worker
`thelogbook-frontend`. Preflight sul main
`d771c40d5643d4e1e015b7dbd681ca0b994590b9`: il codice già rifiuta incondizionatamente
le route D1 fitness e non legge il secret; i test esistenti impediscono
la riattivazione via vecchi flag. La cancellazione Cloudflare ha creato
il deployment `3b134dbc-6df7-4d6e-9888-0b38cf037daa`, versione
`194d401a-b688-47bb-b23a-d6f86f23741e` al 100% (16:34:46 UTC).
Readback: lista secret frontend vuota; `APP_ORIGIN`, `ASSETS`, `D1_API`,
`KINDE_HTTP` invariati per nome/tipo/target; workers.dev e preview disabilitati,
versioni dei tre Worker privati invariate. Nessuna scrittura D1, modifica
OAuth, nuova route o cambio di altro secret. Lo smoke HTTP indipendente
successivo non è stato eseguito per indisponibilità DNS/accesso al dominio
nell'ambiente di verifica: lo smoke del deployment precedente non certifica
la nuova versione. INFRA-2 e GO fitness restano aperti.
[CF-02 #1056, INFRA-10](https://github.com/gernotfound/logbook/issues/1056).

## CF-06 · Gate per procedere, non confondere GO e prontezza (30/11/2026)

Il product owner ha autorizzato il percorso di prova sintetico; ciò non
certifica il runtime e non autorizza il coinvolgimento umano prematuro.
Le PR [#1582](https://github.com/gernotfound/logbook/pull/1582) e
[#1583](https://github.com/gernotfound/logbook/pull/1583) sono integrate
nel `main` `e781e264d71ab16f115998b0219add67c9d3ec9a` (v2.830.0).
Il [workflow manuale #46453035339](https://github.com/gernotfound/logbook/actions/runs/46453035339)
ha verificato SHA/gate/SQL/target e applicato **soltanto** lo schema
applicativo `0021` il 30/11/2026; il readback indipendente Cloudflare
conferma ledger 21/5, nuova tabella `STRICT`, trigger di integrità e
Recovery ancora `sealed`/1. Questo **non** distribuisce il runner, non
attiva webhook, cancellazioni né fitness.

| Gate | Ultima evidenza disponibile | Condizione per procedere |
|---|---|---|
| D1 applicativa | 21 migrazioni, `0021` presente; 1 principal intatto, 0 richieste/eventi erasure | Ripetere preflight mirato prima di ulteriori cambi |
| D1 Recovery | 5 migrazioni, `sealed`/1, 0 denials | Rilettura live e apertura autorizzata solo quando serve |
| Kinde HTTP | Senza `RECOVERY_DB` e flag cancellazione | Deploy/readback di binding, segreti e flag necessari |
| Runner erasure | Non distribuito, nessun cron | Revisione quote, permessi, owner e schedule isolati |
| Kinde Management e webhook | Nessun M2M erasure o evento `user.deleted` | Scope minimi, JWKS e evento verificati sul tenant reale |
| Collaudo account sintetico | Non eseguito | Solo dopo tutte le prove precedenti, mai sull'account esistente |

La prossima fase resta esclusivamente tecnica: Worker, Kinde Management,
webhook, quote e custodia delle chiavi. Un gate assente comporta **STOP**
e report del blocco, non una nuova richiesta di login al proprietario.

## CF-06 · Checkpoint anteriore alla migrazione 0021 (30/11/2026)

Il codice della [PR #1579](https://github.com/gernotfound/logbook/pull/1579)
è in `main` `6355745a3c3ab7fea870e4c410bd841f514566c6`, v2.827.0:
un `user.deleted` autenticato con firma Kinde/JWKS può documentare
indipendentemente la DELETE con ACK HTTP perduto. La 0021 registra la
prova senza profilo in chiaro, ma non consente completamento senza GET
Kinde esatto `absent`, pulizia applicativa e protezione Recovery attuale.

**Checkpoint storico, superato per la sola migrazione D1:** CI/CodeQL di PR e main, deploy frontend con smoke,
Worker Kinde, API/AuthGate e Firestore riusciti. Readback dei tre Worker
al 100%; Kinde privato ancora privo del flag
`CF06_KINDE_WEBHOOK_ENABLED` e di `RECOVERY_DB`. D1 Production applicativa
ferma a 20 migrazioni (**0021 non applicata**), Recovery a 5,
`sealed`/generazione 1. Nessun webhook Kinde, secret, database o account
è stato configurato/cancellato con questo rilascio. Le verifiche con JWT
firmati e risposta Management persa sono sintetiche: mancano inventario
del tenant Kinde e collaudo reale specificamente autorizzato. **Nessun
GO fitness né attivazione della cancellazione.** Dettagli nel
[registro](external-services-register.md) e nel
[runbook CF-06](cf06-deletion-receipt-and-reconciliation.md).

## Decisione Privacy pubblica (30 novembre 2026)

Il product owner ha autorizzato la **pubblicazione immediata dell'informativa Privacy del prodotto finale** sul frontend Static Assets di `thelogbook.me`, anche se al momento il sito espone soltanto il percorso di identità Kinde. La PR [#1570](https://github.com/gernotfound/logbook/pull/1570) prepara la versione pubblica dell'informativa e i documenti interni di [conservazione](../compliance/retention-schedule.md), [fornitori/trasferimenti](../compliance/vendor-transfer-register.md) e [screening DPIA](../compliance/dpia-screening-template.md). Il testo pubblico non deve contenere note sui lavori in corso o istruzioni di servizio.

**Confine della decisione:** il rilascio dei testi Privacy **non** è GO per funzioni fitness, dati salute, API D1 pubbliche, Web Analytics, automazione della cancellazione dopo 12 mesi, modifiche provider o dismissioni. L'informativa del prodotto finale e il comportamento attuale del servizio restano concetti distinti; gli adempimenti e le prove tecniche mancanti sono documentati nelle schede interne e nelle rispettive issue CF, senza duplicarli qui. L'effettiva pubblicazione deve essere attestata separatamente dal merge: gate su `main`, workflow di deploy e readback del sito sono evidenze differenti.


## Integrazione React account Kinde · candidato non attivato (30 novembre 2026)

**CRITICAL — NO-GO FITNESS.** Il candidato successivo alla
v2.812.0 collega l'entrypoint React della PWA al lifecycle Kinde già isolato:
un solo osservatore della sessione, primo consenso esplicito, barra
Home/Allenamento/Nutrizione/Dati e Home alimentata solo dal realm cifrato
Kinde: grafici, peso, readiness, recupero e modifica dei dolori attraverso
il journal del solo owner. Le Impostazioni candidate includono tema locale,
privacy/termini, aggiornamento PWA, backup/repliche/diritti, esportazione
analitica CSV dal solo snapshot verificato e logout.
Restano la cancellazione completa dell'account, altre funzioni della PWA e
le verifiche end-to-end necessarie. Il mount non costruisce un utente
Firebase, non attribuisce dati guest e non interpreta una sessione Kinde
come permesso di leggere dati salute. Il vecchio parametro `collaudo-kinde`
non concede accessi aggiuntivi. **Il wiring destinato al merge conserva
`KindeAccountEntry identityOnly` in `src/App.tsx` e l'osservatore Kinde in
modalità `identity` predefinita in `src/main.tsx`.** Le viste candidate
restano accessibili soltanto ai test e ai montaggi isolati espliciti;
la presenza del loro codice nel repository non attiva il fitness pubblico
né sostituisce il GO.

L'archivio esercizi candidato ora distingue personali/catalogo provenienti
dallo stesso snapshot Kinde; duplica tramite il journal del realm e non
consente di eliminare o alterare direttamente le voci globali.

**Blocco reale verificato su Cloudflare:** il readback SQL del 30/11 sulla D1
Recovery Production `thelogbook-prod-recovery-eu-fresh-20261129` ha restituito
`recovery_control.mode=sealed`, `generation=1`; la D1 applicativa ha restituito
**1 principal registrato** (conteggio, senza identificativi personali). Le due
D1 sono le sole TheLogBook elencate, entrambe con `jurisdiction=eu`.
Il Worker pubblico, all'ultimo readback documentato del 29/11, continua
a respingere `/v1/*` con 404. Nessuna route, schema, segreto, registro o
database è stato modificato per questa integrazione. Un eventuale merge
con il candidato montato al posto di `identityOnly` sarebbe insufficiente
e mostrerebbe una verifica non disponibile: **non attivare il fitness
senza gate Cloudflare e GO specifico**.

**Precondizione cancellazione CF-06 nel candidato:** il callback OIDC può
memorizzare il riferimento Kinde esclusivamente cifrato, verificandolo prima
dell'emissione della sessione. Questo percorso richiede opt-in server e
chiave AES dedicata, assenti dai manifesti Production. La conferma manuale
ha un ingresso HTTP candidato nel Worker Kinde privato: richiede sessione e
CSRF, prova di riautenticazione, riferimento cifrato, Recovery aperta e pin
trusted. **Non è attivata:** il candidato successivo enumera start/callback/status
nel gateway, ma sul Worker Kinde mancano il binding Recovery e il flag
server `CF06_MANUAL_DELETION_ENABLED`; la route privata restituisce 404.
Nessuna cancellazione live viene effettuata o resa disponibile dalla PWA
con questo passaggio. La ricevuta browser del candidato, emessa prima del
redirect, permette la lettura dopo il deny della sessione quando Recovery
è esattamente attestato; un errore provider resta non terminale. La
riconciliazione di un DELETE Kinde senza ACK e il runner Production sono
gate distinti. [Preflight CF-06](cf06-deletion-receipt-and-reconciliation.md).

Prima dell'attivazione servono il ciclo account Kinde completo (inclusi
diritti e cancellazione), parità della normale PWA oltre ai pannelli
candidati (funzioni mancanti in Home/Impostazioni, catalogo e portabilità), barriera update/
reload e recovery dei journal, quota/antiabuso e prove E2E con provider,
due dispositivi e Safari/iOS. Solo il server, con consenso/ADK/owner,
registro indipendente e ricevute valide, può autorizzare fitness e sync.

## Inventario minimo confermato · 30 novembre 2026

**Lettura Cloudflare, senza mutazioni:** due D1 TheLogBook, entrambe
`jurisdiction=eu`: `thelogbook-prod-app-eu-fresh-20261129` (applicativa)
e `thelogbook-prod-recovery-eu-fresh-20261129` (registro indipendente
anti-resurrection). Il Worker `thelogbook-frontend` espone i binding
`APP_ORIGIN` (`plain_text`), `ASSETS`, `KINDE_HTTP` e `D1_API` (entrambi
`service`). Il residuo `D1_TEST_OWNER_SHA256`, presente al primo readback,
è stato rimosso con GO specifico del PO nel successivo intervento CF-02
([#1056, INFRA-10](https://github.com/gernotfound/logbook/issues/1056));
nessun altro binding è cambiato e nessun valore segreto è stato letto.
Nessuna D1 di test TheLogBook è elencata.
Il binding `D1_API` **non** dimostra autorizzazione o funzionamento delle
route fitness; consenso, sessione/ADK, ACK, stato recovery e runtime HTTP
sono prove autonome. Il sigillo Recovery `sealed`/generazione 1 è un
readback SQL del **29/11**, non una nuova query SQL del 30/11.

**Decisione attiva:** completare la PWA su `thelogbook.me` e D1 Production,
senza ricreare database, Worker o UI di collaudo. Le regressioni sintetiche
restano locali/CI; smoke/collaudo Production con owner e dati fittizi solo
nei limiti dei GO previsti. [Piano #1053](https://github.com/gernotfound/logbook/issues/1053).

**Manutenzione schema:** i due workflow manuali destinati alle vecchie
D1 sono stati ritirati dal repository, insieme al pulsante per il bootstrap
una tantum già concluso. I verificatori SQL storici restano test locali:
nessuno dei vecchi script è un percorso approvato per modificare Production.
Per ulteriori migrazioni serviranno preflight e workflow specifici sui
database reali, con GO distinto per ogni scrittura. Questa modifica di
repository non esegue migrazioni e non cambia il provider.

## Login/registrazione Production · rilasciato il 29 novembre, prove runtime residue

**RILASCIATO, NON ANCORA COLLAUDATO END-TO-END DOPO IL FRESH START.**
La [PR #1564](https://github.com/gernotfound/logbook/pull/1564) è stata
integrata in `main` (`750a528837c71019d9c693b2bb2d9155bcdf8d45`) e
distribuita su Production; il frontend pubblico espone l'ingresso Kinde.
Il programma di prove utilizza `https://thelogbook.me` e la PWA Production:
nessun ambiente di collaudo fitness separato. Il rilascio comprende:

- su `/`, scelta esplicita «Accedi»/«Registrati»; il browser raggiunge le
  pagine hosted Kinde mediante POST origin-bound, senza credenziali nella PWA;
  `/api/auth/kinde/register` aggiunge `prompt=create` sul server, con le
  stesse protezioni OAuth/CSRF e limiti del login;
- un solo osservatore condiviso della sessione e coalescenza dei controlli
  pendenti, con errore 429 reso comprensibile senza retry automatici;
- abolizione del montaggio fitness da `/?collaudo-kinde=1` e ritiro
  della diagnostica D1 di prova. Il Worker pubblico respinge sempre le API
  `/v1/*` candidate, anche con vecchie variabili di test iniettate;
- Recovery D1 ancora **sealed/gen1** e nessun consenso, archivio o sync
  account sbloccato da un login riuscito. Guest locale preservato.

**Policy Kinde verificata nella dashboard Production il 29/11:**
«Allow self-sign up» attiva; nella configurazione di autenticazione
risultano email/password e Google. È una prova di configurazione,
**non** una prova end-to-end di registrazione o sessione post-deploy.
Le prove del **27/11**, precedenti al fresh start, comprendono verifica
email confermata dal proprietario, reset password con nuovo login, Google
e logout applicativo/rientro SSO: **non vanno cancellate né qualificate
come mai eseguite**, ma non coprono i casi negativi o la nuova baseline.
Restano le verifiche necessarie su Chrome, PWA installata e Safari/iOS,
con registrazione delle anomalie e degli errori console.

La sezione seguente conserva il readback infrastrutturale del 29/11;
non sostituisce le verifiche runtime successive al deploy #1564.

## Fresh start Production · readback dopo cutover e cleanup (29 novembre 2026)

**INFRASTRUTTURA VERIFICATA; PWA FITNESS NO-GO.** Lo stato attuale
supera i checkpoint storici riportati nelle sezioni successive. Dopo
[PR #1559](https://github.com/gernotfound/logbook/pull/1559),
[#1561](https://github.com/gernotfound/logbook/pull/1561) e
[#1562](https://github.com/gernotfound/logbook/pull/1562), `main` è
`1f37875b0f1f547eae850e26f7e1def4c9d5ce8c`. La
[CI PR](https://github.com/gernotfound/logbook/actions/runs/46291400313), il
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46291696695) e i
deploy privati
[API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/46292001478) e
[Kinde HTTP](https://github.com/gernotfound/logbook/actions/runs/46292001488)
sono `success`; workflow verde e deploy non provano la UX end-to-end.

Readback Cloudflare D1 dopo
[bootstrap manuale #6](https://github.com/gernotfound/logbook/actions/runs/46290657608):

- **App attiva:** `thelogbook-prod-app-eu-fresh-20261129`,
  `347ead53-e44d-4507-8c8f-94d1d3bf1fd5`, `jurisdiction=eu`,
  replica disabilitata, schema 20/20. Zero principal, sessioni,
  consensi, chiavi, documenti e receipt al readback.
- **Recovery attiva:** `thelogbook-prod-recovery-eu-fresh-20261129`,
  `b06447f8-47f2-476e-9772-332af43f1c29`, stesso vincolo EU,
  schema 5/5, zero owner, registro **`sealed`/generazione 1**.
- **Worker:** `thelogbook-api-isolated` usa le nuove app e recovery;
  `thelogbook-cf03-auth-gate-isolated` e
  `thelogbook-cf03-kinde-http-isolated` usano la nuova app. I binding
  segreti previsti risultano presenti per nome/tipo, senza lettura dei
  valori. `thelogbook-frontend` conserva i service binding privati.
- **Dismissioni verificate:** rimosso il Worker di collaudo
  `thelogbook-cf06-health-erasure-test-isolated` (schedule già vuota)
  e le due D1 precedenti (`9aa51833-8adc-495f-bdfc-93b5542e8023`,
  `19dad53f-0dda-4503-b161-758ac8cb7b21`). Inventario risultante:
  quattro Worker, due D1 TheLogBook nuove più `piantee-db` estraneo
  e non modificato.
- **Kinde Production:** eliminati i tre utenti di prova dopo conferma
  esplicita dell'owner. Lista utenti **0**, dashboard amministrativa
  **Total users Current 0**. Tenant e applicazione conservati.

**Residui:** la registrazione/login di nuovi utenti non è collaudata
dopo il reset; non presumere attivo il self-signup. Recovery sigillata,
consenso, cifratura, sync, offline/Safari, backup/restore, revoca ed
erasure non hanno una prova runtime completa sulla nuova baseline.
Non aprire automaticamente il recovery né interpretare il vecchio
`/?collaudo-kinde=1` come accesso fitness autorizzato. La giurisdizione
EU dei D1 non dimostra residenza dei Worker, log, OAuth o conformità
GDPR. Il coordinamento con prove e residui è anche in
[#1053](https://github.com/gernotfound/logbook/issues/1053).

Le sezioni sottostanti sono **checkpoint storici**, non istruzioni per
riattivare database, sessioni o Worker di prova dismessi.

## D1 fresh start · bootstrap remoto e correzione del verificatore (29 novembre 2026)

Il workflow manuale #5 sul main `f355646` ha applicato **20 migrazioni
applicative e 5 recovery** alle due nuove D1 EU non collegate. La verifica
`after recovery` è riuscita; la verifica finale applicativa è fallita
perché il verificatore assumeva erroneamente un singleton in `sync_state`.
L'inventario SQL diretto ha confermato ledger 20/20, 0 principal, sessioni,
consensi, chiavi e documenti; `sync_state` è una tabella per UID e resta
vuota finché non viene registrato un owner. La correzione candidate rimuove
questa falsa aspettativa e aggiunge una regressione legata al DDL reale.
La correzione è stata integrata su main `0b21233` (PR #1561) con
Main Release Gate e CodeQL verdi. Il workflow manuale #6
(`46290657608`) ha completato correttamente il secondo bootstrap.
Readback D1 indipendente: ledger app 20/20, zero principal/sessioni/
consensi/chiavi/subject/documenti/receipt/sync_state; recovery 5/5,
zero owner, `sealed`/generazione 1. **Bootstrap completato; i Worker
non sono ancora ricollegati da questa operazione.**
## Cutover D1 Production · candidato dopo #1559 e #1561 (29 novembre 2026)

**CANDIDATO / NON DISTRIBUITO.** Il passaggio dei Worker privati API,
Auth Gate e Kinde HTTP alla nuova coppia EU segue il bootstrap D1 manuale
su `main` e la sua verifica live. I due workflow di deploy conservano
controlli sui secret (`CLOUD_ACCOUNT_KEK_V1` e cinque credenziali Kinde),
origine, URL privati e rate limiter. Il preflight transitorio accetta
soltanto i binding precedenti noti oppure quelli nuovi; l'API richiede
sempre una coppia applicazione/recovery coerente. I readback conclusivi
devono invece attestare **esclusivamente** i nuovi D1. In caso di deploy
parziale, l'accesso deve fallire chiuso fino alla riconciliazione: un
Worker Kinde o Auth Gate temporaneamente non allineato non è una sessione
nuova autorizzata. La D1 recovery nuova rimane `sealed` e non autorizza
fitness fino a un'apertura distinta e verificata.

La rimozione dei tre account Kinde di prova avverrà solo dopo che nessuna
API in uso dipende più dalle sessioni nei D1 precedenti. Il contenuto dei
vecchi D1 non viene migrato. La PR di cutover non certifica da sola
backend runtime, account deletion, consenso, login o PWA su dispositivi.

La prima CI della PR #1562 ha trovato test degli operatori di migrazione
storici accoppiati al manifesto API corrente. I test ora usano una fixture
esplicita del vecchio target, mentre il comando operativo senza override
continua a rifiutare un manifesto diverso. Il candidato CF-06 generale,
non schedulato né distribuito, usa i nuovi D1; il Worker CF-06 test-owner
già presente sul provider mantiene invece i vecchi binding con cron vuota
fino alla dismissione separata. Nessun provider è stato scritto da questo fix.

## Fresh start D1/Kinde · preparazione live del 29 novembre 2026

**PARZIALE; nessun cutover, reset o cancellazione utenti completati.**
Inventario provider: due nuove D1 `eu` vuote e non collegate, preparate su
GO specifico del proprietario. Le due D1 precedenti restano attive nei
binding; il database applicativo conteneva un principal, due sessioni,
un consenso, una chiave e **zero documenti fitness**. Il registro
indipendente conteneva un owner `open`/generazione 2. Kinde Production
mostrava tre utenti; l'eventuale cancellazione segue il reset coordinato
ed è distinta dalla rimozione del tenant o del progetto Cloudflare.
Il Cron Trigger test-only CF-06 `*/5 * * * *` è stato **disattivato
manualmente su Cloudflare** dopo verifica di zero job/finalizzazioni;
il readback successivo ha restituito l'elenco schedule vuoto. Il manifesto
test-owner **in questo candidato** imposta cron vuota e flag disabilitato;
il merge e un eventuale nuovo deploy/readback del Worker restano prove
separate e non sono impliciti nel solo cambio di configurazione.

La prima fase in preparazione è un bootstrap manuale dello schema 20/20
e 5/5 sui soli database nuovi e ancora scollegati. Le verifiche locali
non provano applicazione di migrazioni, rebind Worker, logout Kinde,
PWA offline, ripristino o nuovo GO fitness Production.

## CF-03/04/05 · Ingresso di collaudo owner-only · 29 novembre 2026 · candidata v2.806.0

**CRITICAL · candidato in PR; non ancora prova di deploy o di percorso reale.**
L'interfaccia ordinaria rimane Kinde `identityOnly`. La diagnostica
`/verifica-accesso` mostra il collegamento al percorso separato
`/?collaudo-kinde=1` solo dopo sessione verificata e risposta autenticata
positiva da `/v1/consent/status`. Il percorso test monta il candidato già
esistente di consenso esplicito, archivio cifrato, workout, journal,
ricevute D1, backup facoltativo e revoca salute, senza installare i writer
Firebase/guest. La decisione di consenso e quella di revoca sono **sempre
gesti distinti dell'utente**, mai SQL o attivazione automatica.

**Barriera server indispensabile:** la query URL è solo selezione della
schermata, **non** autenticazione o autorizzazione. Il gateway D1 deve
continuare a verificare a ogni richiesta sessione Kinde live, email
verificata, digest secret dell'unico UID di prova e scadenza
`2026-12-02T00:00:00Z`; Worker API/AuthGate e D1 verificano inoltre
consenso, epoch, replica e recovery. Se il gateway non è disponibile,
la lettura trusted fallisce chiusa e non mostra l'archivio. L'interfaccia
di prova si smonta a scadenza anche al ritorno da background.

**Da verificare dopo la PR:** gate exact-SHA/CodeQL/E2E, deployment
Static Assets e smoke HTTPS, readback del gateway/cron, login e consenso
esplicito sul browser del titolare, ciphertext/journal/receipt D1, lettura
su secondo dispositivo e revoca con ricevuta terminale D1 + cutoff
indipendente. La cron health-only test-owner è già schedulata ma non
provata su un job reale. **NO-GO generale**: non attivare altri account,
inattività, account deletion, cutover o dismissioni.

## CF-06 · Cron sanitario test-only installato · 29 novembre 2026 · main v2.804.0

**PARZIALE / GO limitato al collaudo, non GO fitness.** Dopo il consenso
esplicito del proprietario alla cancellazione irreversibile dei **soli dati
di prova**, [PR #1543](https://github.com/gernotfound/logbook/pull/1543)
integrata in `main` allo SHA
`12388187a10bd737e3ac6c0711549789f9e67776` (tree
`2316e138c9df3eb97354b40ff51bb7ac5882db02`, identico alla
candidata), [CI PR/CodeQL/E2E](https://github.com/gernotfound/logbook/actions/runs/46251924077)
e [Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46252182155)
sono **success** sugli SHA rispettivi.

**Readback Cloudflare effettuato:** Worker separato
`thelogbook-cf06-health-erasure-test-isolated` installato con deployment
`8a689355-1555-426b-bd5c-52beecd371f3`, versione
`399ad10e-ea84-4cad-b538-c0fd42aa939c` al 100%; script bundled
sha256 `689eed81064b01aa771a40ce548580e3cb408efffb938bd9902e22a5bf2ba388`
ricavato dal tree candidato e confrontato **byte per byte** col modulo
restituito dal provider (29.418 byte). `workers.dev` e URL preview sono
**disabilitati**; nessuna route pubblica e nessun handler `fetch`.
Binding `DB` e `RECOVERY_DB` alle due D1 *diverse* (`jurisdiction=eu`,
repliche disabilitate), flag `enabled`, mode `health-only`, generazione
pin `2`, scadenza `2026-12-02T00:00:00Z`; secret_text
`CF06_TEST_OWNER_UID` provisionato dal solo principal Kinde verificato,
senza esporne il valore. Schedule Cloudflare `*/5 * * * *` letta dopo
la scrittura; **nessun cron** aggiunto ai Worker CF-06 generali.

**Preflight e apertura controllata:** D1 applicativa migration 20/20,
un principal verificato/una sessione, zero consensi, subject, documenti,
repliche, receipt, mutazioni, chiavi, job, finalizzazioni e richieste di
cancellazione account. Recovery 5/5, zero owner/cutoff/deny; transizione
atomica `recovery_control` da `sealed`/generazione 1 a `open`/generazione
2 con predicati di continuità, seguito da **readback `open`/2**.
Nessun dato salute cancellato o consenso creato con questa attivazione.

**Prova runtime ancora necessaria:** un cron registrato non certifica
un'invocazione eseguita (propagazione Cloudflare fino a 15 minuti) e un
tick senza job non certifica erasure. Leggere metriche Workers per
status/CPU; con consenso e revoca espliciti del titolare ottenere
ricevuta terminale SQL + cutoff indipendente e controllare owner/chiavi.
Interfaccia pubblica tuttora `identityOnly`; nessuna prova di due device
fisici, Safari/iPhone o rilascio fitness. Alla scadenza il Worker pausa
prima di D1, ma **la schedule va rimossa** e il registro recovery
riesaminato con i relativi owner prima di qualsiasi seal/restore.

## CF-06 · Esecutore sanitario ristretto al solo account di prova · 29 novembre 2026 · candidata v2.804.0

**CRITICAL · candidato, non ancora attestato su Cloudflare.** Il proprietario
ha autorizzato esplicitamente il collaudo con cancellazione irreversibile
dei **soli dati di prova** dopo revoca, non la cancellazione automatica
generale, inattività o account deletion. Baseline verificata `main`
`ec052930c7c36d68ea44ede95c7057d754cc2ebf`. Il nuovo Worker
`cloudflare/jobs/health-erasure-test-owner-worker.mjs` ha un manifesto
dedicato con schedule quinqueminutale UTC, nessun URL pubblico, un solo
percorso `health-only`, un segreto provider `CF06_TEST_OWNER_UID` non
presente nel repository, un pin recovery e scadenza 02/12/2026 00:00 UTC.
Se manca uno dei gate il tick non legge le D1. La selezione SQL del lease
e la riconciliazione dei cutoff indipendenti filtrano **entrambi** il solo
UID previsto, anche in presenza di altri owner con lavoro più vecchio.
L'esecutore account/inattività generale resta distinto e non schedulato.

**Inventario provider prima dell'intervento, solo lettura:** D1 applicativa
con un principal/sessione non revocata, zero subject, consensi, documenti,
chiavi e job sanitari; D1 recovery indipendente con zero owner/cutoff e
`recovery_control=sealed`, generazione `1`. I quattro Worker esistenti
avevano zero schedule; il Worker CF-06 dedicato non esisteva. Le migrazioni
20/20 e 5/5 sono un checkpoint precedente da rivalidare prima di scrivere.
Non aprire il recovery gate o installare schedule prima del gate PR,
readback e preflight di continuità/quote; un worker installato e un tick
senza job non provano cancellazione, che richiede prova terminale su D1
applicativa e recovery indipendente. UI pubblica ancora identity-only;
nessun consenso sanitario è stato registrato.

## Riconciliazione smoke pubblico D1 · 29 novembre 2026 · candidata v2.803.0

**PARZIALE / HANDOFF dopo PR #1541.** La PR
[#1541](https://github.com/gernotfound/logbook/pull/1541), integrata in
`main` allo SHA `9e31382ab3e40a7e6be2825908e058d47eec9487`, ha
superato CI PR e Main Release Gate + CodeQL sul nuovo SHA. Il frontend
Cloudflare è stato effettivamente distribuito (deployment
`6ade86ca-06b0-4611-8aee-7ab6f9c937cc`, versione
`a86145c7-e53b-457a-b44f-666cef012abe` 100%); readback provider:
`D1_API` verso l'API isolata, flag `D1_GATEWAY_ENABLED=enabled`, scadenza
`2026-12-02T00:00:00Z`, binding secret_text
`D1_TEST_OWNER_SHA256` presente, senza rivelarne il valore.

**Anomalia verificata:** lo smoke post-deploy della run GitHub
`46249262925` è **fallito**: `GET /v1/cloud-key/sync` senza sessione
restituiva `405`, mentre il contratto di non enumerabilità richiede `404`.
La risposta anonima `POST /v1/consent/status` è stata osservata in HTTPS
come **404 / no-store**, e la nuova diagnostica è servita dalla pagina
pubblica; questi risultati non sanano lo smoke fallito. Causa: il gateway
riusabile valuta il metodo prima del preflight Kinde; la candidata
v2.803.0 rende tutte le richieste pubbliche D1 non-POST **404 al bordo**
senza toccare Kinde/D1, conservando il routing OAuth. Necessario nuovo
gate exact-SHA, deploy, smoke e readback. Non ancora osservata la lettura
autenticata dell'owner né due dispositivi; **NO-GO fitness**.

## Collaudo reale D1 con un account test · 29 novembre 2026 · candidata v2.802.0

**PARZIALE / NO-GO fitness pubblico.** Dopo la schermata di login Kinde
verificata dall'owner, readback diretto sulla D1 isolata: **un solo
`auth_principals` attivo/verificato, una sola sessione non revocata**, zero
`sync_subjects`, zero `sync_documents` e zero `cloud_account_keys`.
Migrazioni applicate 20/20 sulla D1 applicativa e 5/5 sul registro di
recupero. Non pubblicare UID, email né altri identificativi personali.

L'impronta SHA-256 dell'UID autorizzato è stata provisionata sul Worker
frontend come **binding Cloudflare `secret_text` `D1_TEST_OWNER_SHA256`**,
con readback successivo che ne conferma esclusivamente nome e tipo.
L'operazione ha creato il deployment Cloudflare
`ad402d62-674d-4a3c-aef5-22383d78346d` (versione
`0a1c8c91-07a5-410a-b731-688904543179` al 100%). In tale readback
`D1_GATEWAY_ENABLED` risultava ancora **`disabled`**, con `D1_API` verso
`thelogbook-api-isolated`: nessuna esposizione anticipata.

**Candidato in verifica, non ancora deploy osservato:** la configurazione
esplicita `D1_GATEWAY_ENABLED=enabled` e scadenza irrevocabile via codice
`2026-12-02T00:00:00Z` per l'unico UID corrispondente al digest secret.
Ogni richiesta D1 richiede preflight Kinde con email verificata; il Worker
privato ricontrolla in modo indipendente sessione, consenso, CSRF, fence e
owner. La pagina di diagnostica `/verifica-accesso` aggiunge un controllo
**solo lettura** di `/v1/consent/status`, senza esporre UID o scrivere
consenso/dati salute. È una prova tecnica, non l'apertura della normale UI
fitness né la verifica di due dispositivi fisici. Il cron CF-06 per erasure
non è installato (inventario live: quattro Worker, zero schedule): nessun
GO generale prima di cancellazione completata e recovery verificati.

## Checkpoint provider precedente · 29 novembre 2026 · CF-04 / v2.800.0

**PARZIALE / NO-GO fitness pubblico.** Il proprietario ha dato il GO al
**solo collaudo D1 controllato con account e dati di prova**, non al rilascio
generale. [PR #1539](https://github.com/gernotfound/logbook/pull/1539)
integrata su [`main` `9c84357202ef1b37ab02b495a76171fc122db4fa`](https://github.com/gernotfound/logbook/commit/9c84357202ef1b37ab02b495a76171fc122db4fa),
tree `ff652b2db53ec727c519e6f69ee9265eebdd102f` uguale alla PR
`385cd20f00a34c205ab34b67f596cdac58b46869`.
[CI PR Canonical/CodeQL/8 shard](https://github.com/gernotfound/logbook/actions/runs/46245381302),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46246233839)
e [Static Assets con smoke](https://github.com/gernotfound/logbook/actions/runs/46246451738)
`success` sul relativo SHA. Readback Cloudflare dopo il deploy:
`thelogbook-frontend` deployment `661db420-6919-4378-8bd0-d1a229feb5e6`,
Worker version `678cf42f-cbeb-4e1f-a754-f8c441e52501` al 100%; binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **`D1_API` presente verso
`thelogbook-api-isolated`**, ma `D1_GATEWAY_ENABLED=disabled`.
HTTP reale `POST https://thelogbook.me/v1/consent/status` con Origin corretto:
**404, Cache-Control: no-store**, nessuna attivazione dell'API fitness.
Inventario read-only D1 applicativa: **zero `auth_principals`** al momento
del controllo. Non è ancora stato creato/verificato un account test sul
provider; nessun accesso D1 autenticato, consenso, commit/ACK, revoca o
secondo dispositivo fisico è stato osservato.

**Prossimo passaggio:** attivare una finestra temporanea *solo dopo*
l'identificazione di un account Kinde di prova verificato, con controllo
server-side dell'identità e data di scadenza; poi testare i percorsi di
consenso, cifratura, sincronizzazione e ripristino con due device reali.
La routine CF-06 che completa l'erasure non ha ancora un cron abilitato
nel runtime osservato: la revoca sintetica accoda un job `pending`, non
prova cancellazione conclusa. Vietato presentare il fitness pubblico come
pronto o effettuare test distruttivi su dati non di prova.

## Checkpoint storico · 28 novembre 2026 · CF-04 / v2.797.0

**PARZIALE / NO-GO fitness pubblico.** [PR #1536](https://github.com/gernotfound/logbook/pull/1536)
integrata in [`main` `f0826021156592b338cfbd06e412c8746c51c122`](https://github.com/gernotfound/logbook/commit/f0826021156592b338cfbd06e412c8746c51c122),
tree `9ef562eba6110f53d60d3a6d2ae3f8736095a027` identico al candidato
exact-SHA `090dd85d9e73e8d7955aa712fb1b953a41e7ee04`.
[PR Canonical/CodeQL, otto shard browser](https://github.com/gernotfound/logbook/actions/runs/46185403925),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46185810612)
e [Static Assets/smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46186115103)
**success** sul rispettivo commit. Readback Cloudflare successivo allo smoke:
`thelogbook-frontend` deployment `2d2d6a5b-9085-41b5-a7b2-46b5fd2a3817`,
versione `c35cc5cc-126e-41e7-9e08-81ae23e9d4dd` al **100%**;
solo `APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **nessun `D1_API`**. I workflow
[Kinde HTTP privato](https://github.com/gernotfound/logbook/actions/runs/46186115110),
[D1/API privati](https://github.com/gernotfound/logbook/actions/runs/46186115134)
e [Firestore](https://github.com/gernotfound/logbook/actions/runs/46186115119)
sono verdi, ma i loro passi di deploy sono stati **saltati**: il diff
modifica solo regression test e versione.

La regressione Playwright della #1536 esercita la revoca di consenso trusted
dal secondo contesto browser mentre il primo conserva un journal sanitario
cifrato offline. Il Worker/AuthGate/SQL del candidato registra la revoca
e accoda erasure **pending**; al reconnect il primo non può rileggere né
inviare il journal, non ottiene ACK/receipt e conserva byte-identico il
ciphertext dopo reload. Sessioni e SQLite sono **sintetici**: non provano
OAuth Kinde vero, cancellazione completata, D1 live, due dispositivi fisici,
Safari/iOS standalone o un GO. Per contratto, residui e sequenza corrente
consultare [#1058](https://github.com/gernotfound/logbook/issues/1058),
la [cabina di regia #1053](https://github.com/gernotfound/logbook/issues/1053)
e [#1063](https://github.com/gernotfound/logbook/issues/1063). Il device
offline può apprendere la revoca solo quando torna online; la copia sigillata
richiede un percorso trusted per la cancellazione.

## Priorità della tranche precedente (checkpoint storico 28/11/2026)

Alla base GitHub `main` `042cd9a19d3fb444c8c9341588abf87dc4b98e56`
(v2.793.0, [PR #1532](https://github.com/gernotfound/logbook/pull/1532))
il frontend mantiene il ramo Kinde `identityOnly`, mentre il candidato
fitness è isolato. La #1532 ha convergito la navigazione delle tre sezioni
fitness sul componente comune, con regression test e senza abilitare
`D1_API`: **non** equivale a un salvataggio fitness live o a un GO.

Ordine di lavoro per ridurre la distanza dal prodotto completo:

1. **P0 — percorso unico verificabile** Kinde/consenso → vault → journal
   durevole → Worker/D1 → receipt/ACK → secondo device, con rifiuti,
   lost ACK, crash, cambio owner e revoca (proprietà #1057/#1058/#1059;
   accettazione integrativa #1063). I test attuali con browser/SQL sintetici
   sono regressioni utili, ma non dimostrano il percorso sul provider live.
2. **P1 — shell condivisa** a parità di funzioni (coordinamento #1053, accettazione #1063): presentazione
   riusata, adapter guest e Kinde separati, un writer per owner. La
   navigazione del candidato può convergere senza concedere accesso account
   nel ramo pubblico. Nessun toggle `identityOnly` come scorciatoia.
3. **P0 pre-GO — prove esterne**: quote/costi Free (#1054), offline,
   Safari/iOS e PWA su dispositivi, backup/restore, erasure e privacy
   (#1062), sicurezza e rollback (#1061/#1063). Solo dopo un
   flusso rappresentativo misurare il benchmark completo 100/500/1.000
   utenti, come già deciso in #1054.

**Decisione operativa:** non chiudere le issue per il numero di test o PR;
registrare prove per SHA e ambiente. Nessun deploy non-main o test con
dati Production, attivazione fitness, DNS, billing o dismissione è autorizzato
da questo ordine. Lo stato provider sotto è un readback datato e non è stato
ricalcolato per la presente tranche.

**Prova verticale sintetica precedente, integrata nella #1533:**
`e2e/account/kinde-replica-recovery.spec.ts` esercita ora, tramite due
profili browser TLS isolati, anche il primo consenso HTTP del candidato
(non un inserimento diretto SQL), la creazione di vault indipendenti,
un edit offline sigillato in IndexedDB, il replay con ricevuta D1 esatta
e la lettura dalla seconda replica. Sessioni email-verificate e backend
SQLite sono sintetici, ma routing, Worker, boundary browser e protocollo
sono quelli del candidato. **Non testa l'OIDC reale Kinde, D1 Cloudflare
live, due dispositivi fisici o Safari/iOS fisico.** Prima di attribuire
una prova eseguita consultare la CI exact-SHA della PR relativa.

**Checkpoint funzionale storico, 28/11/2026, CF-04 [PR #1528](https://github.com/gernotfound/logbook/pull/1528):**
[`main` `e95523747c178317c35d6b021962083ee43e99cf`](https://github.com/gernotfound/logbook/commit/e95523747c178317c35d6b021962083ee43e99cf),
v2.789.0, tree `b7c5d62fa62ee38286cdac9ec279caf21166574b`
identico al candidato PR exact-SHA `6c3957e672d3236aaeab6ce96fbb21d0153c0eb9`.
[Canonical/CodeQL e otto E2E](https://github.com/gernotfound/logbook/actions/runs/46167030558),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46167381577)
e [Static Assets/smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46167609598)
`success`. Readback diretto Cloudflare: `thelogbook-frontend` deployment
`6960dd5e-19c5-4fc5-b994-31122ed6b17f`, versione
`182fc51e-3918-41cc-8587-6e26f2dcf1cc` al 100%; binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **senza `D1_API`**.
[API D1 privata](https://github.com/gernotfound/logbook/actions/runs/46167609646)
e [Kinde HTTP privato](https://github.com/gernotfound/logbook/actions/runs/46167609602)
`success`; provider ha confermato i deployment `thelogbook-api-isolated`
`f678246c-3445-41b3-9628-5b822890574b`, Auth Gate
`9f3394ae-ae8b-4b62-ba42-283b8dfaabeb` e Kinde HTTP
`306f02a0-d5b7-4d3d-afbd-25d8e6d0f556`. Sono **Worker privati**,
non un'attivazione del fitness pubblico né una prova di login/commit D1
end-to-end su dispositivi reali.

La #1528 integra il recupero cifrato del journal della replica ritirata
nella nuova replica autorizzata dopo receipt, scansione AEAD, doppio control
e CAS IndexedDB; conserva gli originali nell'escrow e non crea ACK senza
receipt contenuto-bound. Il replay non crea stamp causali artificiali sulle
liste keyed vuote, preservando aggiunte concorrenti. Il backend mantiene
massimo **cinque** dispositivi attivi e rifiuta il sesto. I 1.597 test
isolati, la regressione di concorrenza e il test SQL a due connessioni sono
verdi, ma **SYNC-7D/7E e SYNC-1–6 rimangono PARZIALI / NO-GO**: mancano
cross-device e Safari/iOS reali, commit/ACK osservati sul runtime, versioni
originali condivise in cloud, recupero dopo D1 concorrente, quote estreme,
backup/restore, privacy, rollback e GO prodotto. Per le prove più recenti
consultare anche [issue #1058](https://github.com/gernotfound/logbook/issues/1058).

**Checkpoint storico precedente:**

**Ultimo rilascio verificato, 28/11/2026, CF-04 [PR #1527](https://github.com/gernotfound/logbook/pull/1527):**
[`main` `96e5aadf575455b7c5a51496c84122a59d809f86`](https://github.com/gernotfound/logbook/commit/96e5aadf575455b7c5a51496c84122a59d809f86),
v2.788.0, tree `a82b10690f731a58847b3fce521b9ff8a140a301`.
[Canonical/CodeQL e otto E2E PR](https://github.com/gernotfound/logbook/actions/runs/46162371797),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46162710328)
e [smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46162961391)
`success`. Readback Cloudflare: `thelogbook-frontend` deployment
`bf30f253-d62d-45ca-80b5-e7867cd9d3a7`, Worker version
`ba350514-50f3-4070-9797-f27406029c02` al 100%; binding `APP_ORIGIN`,
`ASSETS`, `KINDE_HTTP`, **senza `D1_API`**. API/Kinde privati con job deploy
`skipped`: nessuna attivazione D1 fitness pubblica. La #1527 conserva
la proposta di recupero nel vault cifrato: non esegue claim/commit/ACK.

**Incremento poi integrato come v2.789.0 con #1528:**
`retiredReplicaHandoff` permette, esclusivamente dopo l'escrow esplicito,
una nuova claim D1 vincolata alla proposta e un trasferimento causale nel
**singolo CAS IndexedDB** successivo a ricevuta di membership, doppio control
D1 e nuova scansione AEAD. Rigenera actor/seq e journal dai documenti
cloud verificati e dalle preferenze già scelte; l'escrow conserva il journal
e le alternative originali. Il successivo writer riusa il normale batch AEAD
e deve ottenere la receipt contenuto-bound prima dell'ACK. Il replay
ricostruisce le collezioni keyed vuote previste dallo schema, senza creare
uno stamp causale che coprirebbe modifiche concorrenti indipendenti.
La sesta membership è rifiutata dal backend candidato; nessuna espulsione
automatica. **Il candidato non prova un commit D1 reale**, la durabilità
delle versioni su altri dispositivi, un ripristino su Safari/iOS fisico o
un GO fitness. Le prove antecedenti al merge usavano ancora il readback
della #1527; quelle post-merge sono nel checkpoint iniziale. SYNC-7D/7E
e SYNC-1–6 **PARZIALI / NO-GO**.

**Checkpoint storico precedente:**

**Ultimo rilascio verificato prima del candidato corrente, 28/11/2026, CF-04 #1526:**
[`main` `42493c06e3b010e80c9b01587001a69bb302cfe1`](https://github.com/gernotfound/logbook/commit/42493c06e3b010e80c9b01587001a69bb302cfe1),
v2.787.0, tree `36dbe5ead11fbcbc333ff8401884f14b693b858b`.
[CI PR Canonical/CodeQL e otto E2E](https://github.com/gernotfound/logbook/actions/runs/46158716374),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46159084717)
e [Static Assets/smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46159367808)
`success`. Readback diretto Cloudflare: Worker `thelogbook-frontend`,
deployment `0cb9ef87-9a4a-4fee-9791-2c2149a1a7e2`, versione
`f2277c7e-79a2-4eee-b11b-cf461b5231b4` al 100%; solo `APP_ORIGIN`,
`ASSETS`, `KINDE_HTTP`, nessun `D1_API`. La #1526 copre in memoria i percorsi
business toccati dal journal di replica ritirata, senza stage, claim o ACK:
**SYNC-7D/7E e GO fitness restano aperti.**

**Incremento poi integrato come v2.788.0 con #1527:**
la proposta `retiredReplicaTransferDraft` conserva nel vault cifrato del
dispositivo le versioni locali originali, tutti i pending e i loro metadati,
la copia cloud AEAD e la proiezione selezionata. Un comando esplicito nella
UI tecnica candidata ripete i controlli D1/sessione/consenso e sigilla il
record in un solo CAS IndexedDB, verificato anche dopo riapertura del vault.
Non elimina il journal, non registra nuovi dispositivi, non produce nuove
sequenze, richieste D1 o ACK. Limiti di dimensione possono bloccare la bozza
senza eliminare dati. Prima del recovery reale servono receipt primaria,
nuovo claim, conversione causale durevole e consegna/ACK verificabili.
Questa UI resta esclusa dalla modalità pubblica identity-only; **fitness
Production NO-GO, SYNC-7D/7E e SYNC-1–6 incompleti.**

**Checkpoint storico precedente:**

**Ultimo rilascio verificato prima del candidato #1526, 28/11/2026, CF-04 #1525:**
[`main` `632daa6f15cd711bb1a89f314e236b0e1e1d5edc`](https://github.com/gernotfound/logbook/commit/632daa6f15cd711bb1a89f314e236b0e1e1d5edc),
v2.786.0, tree `790020b6f873e3065f9b3c1cabd980f05f90a879`.
[CI della PR exact-SHA](https://github.com/gernotfound/logbook/actions/runs/46155918436),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/46156245246)
e [Static Assets/smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46156516703)
`success`. Il readback Cloudflare ha mostrato `thelogbook-frontend`,
deployment `2ca0bc45-a1f1-453b-9f4e-fe4232616579`, versione
`e816beae-e403-4077-8b1f-10a48e00fe91` al 100%, binding `APP_ORIGIN`,
`ASSETS`, `KINDE_HTTP` e nessun `D1_API`. La #1525 materializza scelte
esplicite su singole entità soltanto in memoria: nessun writer, ACK,
trasferimento journal o fitness pubblico. **SYNC-7D/7E e GO fitness aperti.**

**Incremento poi integrato come v2.787.0 con #1526:**
`previewRetiredReplicaTransferCoverage()` estende l'anteprima dall'entità in
conflitto all'insieme dei percorsi business toccati dal journal offline:
conserva le versioni cloud indipendenti anche nello stesso mese o in campi
root distinti, richiede una scelta esplicita per una stessa entità concorrente
e valida la proiezione business completa. Rifiuta possibili ACK persi,
metadati cloud non spiegati, operazioni con guard, consenso, percorsi
sovrapposti e mutazioni senza effetto finale. Non cambia IndexedDB né D1,
non trasferisce la causalità alla nuova replica e non crea receipt/ACK.
Prima di un vero recovery servono escrow cifrato durevole, nuovo claim
autorizzato, re-sequencing verificato con CAS e receipt content-bound.
**SYNC-7D/7E e SYNC-1–6 restano incompleti; fitness Production NO-GO.**

**Checkpoint storico precedente:**

**Ultimo rilascio verificato prima di questo candidato, 28/11/2026, CF-04 #1524:** [`main`
`e6969fd14f821217b9b267f592198c6994850668`](https://github.com/gernotfound/logbook/commit/e6969fd14f821217b9b267f592198c6994850668),
v2.785.0, tree `11b13e438c426aabd3dc7eb113af253d5c19f194`, con
[CI PR Canonical/CodeQL e otto E2E](https://github.com/gernotfound/logbook/actions/runs/46149706849),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46150166450)
e [Static Assets/smoke HTTPS byte-esatto](https://github.com/gernotfound/logbook/actions/runs/46150380685)
riusciti. Il readback Cloudflare ha riportato `thelogbook-frontend`
deployment `5a785eb9-b219-4a79-9054-83b1238c22a5`, versione
`59670f61-7637-4364-a8bc-78bfbba7d510` al 100%, soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, senza `D1_API`. Il cambiamento
aggiunge una proposta conservativa di composizione dei conflitti e scelte
owner-local sigillate, conservando tutte le versioni e le pending; **non** completa
SYNC-7D/7E. Il frontend resta identity-only e il fitness è **NO-GO**.

**Incremento candidato v2.786.0 (non ancora integrato o pubblicato):**
la materializzazione *in memoria* delle preferenze esplicite confronta nuovamente
il journal, la replica e i documenti sorgente con la capsula cifrata; rifiuta
un possibile lost ACK nel contatore remoto e richiede in ingresso uno snapshot
AEAD autenticato con lo stesso owner, consenso, epoch, revisione e alternative
cloud originali; l'eventuale writer deve acquisire una nuova prova di freschezza.
Può produrre una proiezione di giornata o allenamento scelto (anche spostamento
fra mesi) senza mutare l'archivio o il backend. L'output non è ancora un nuovo
journal causale: manca il trasferimento a membership verificata, il nuovo
writer con receipt e il commit durabile finale. SYNC-7D/7E e i collaudi reali
rimangono aperti; nessun GO fitness o nuovo binding pubblico.

**Checkpoint verificato 28/11/2026, CF-04 #1520:** [`main`
`d211565e38e0422250e871ef4e0aa107f464de7e`](https://github.com/gernotfound/logbook/commit/d211565e38e0422250e871ef4e0aa107f464de7e),
v2.781.0, tree `355695b6073a04d6a835333530c11d4e41cda685`
identico al candidato. [CI PR exact-SHA con Canonical e
CodeQL](https://github.com/gernotfound/logbook/actions/runs/46138248950),
[gate main e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46138502113),
[deploy Static Assets e smoke HTTPS byte-exact](https://github.com/gernotfound/logbook/actions/runs/46138759283)
riusciti. Nuovo readback Cloudflare del 28/11:
`thelogbook-frontend` deployment `d52d0d16-6df7-450a-88a8-e0582ee1551c`,
versione `7d81918d-4010-4060-88a7-a3af5c5ae130` al 100%, binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, nessun `D1_API`. Il preflight
**candidato** ora individua versioni concorrenti della stessa giornata
nutrizionale o dello stesso allenamento, anche con campi causali distinti.
Non conserva ancora entrambe le versioni in una riconciliazione durevole,
non trasferisce le pending di una replica ritirata e non espone il fitness
pubblico: SYNC-7D/7E, multi-device reale e GO fitness restano **aperti**.
Il checkpoint precedente #1513 e le sezioni datate sotto sono storici.

**28/11/2026 · D1 e frontend**. Il readback Cloudflare conferma i ledger
applicativo 0020 e recovery 0005, un bookmark Time Travel per ciascun database
e il registro indipendente sigillato alla generazione 1. Dettagli nel
[registro servizi](external-services-register.md#cf-08--inventario-d1-del-28-novembre-2026).
La verifica dei metadati lascia aperta la prova di restore della
[#1062](https://github.com/gernotfound/logbook/issues/1062).
La [guida CF-08](cloudflare-d1-recovery.md) esplicita il limite del
censimento rispetto alle modifiche degli altri owner e la matrice dei
collaudi richiesti; non autorizza Time Travel su dati reali.

Al checkpoint di [#1513](https://github.com/gernotfound/logbook/pull/1513)
(`main` `0ae98626`), il provider riporta il deployment frontend
`4f8d109c-a658-4be3-9adf-5c665263fe06`, versione
`f3ae4860-f112-47f8-b3fc-f504f4878008` al 100%, con i soli binding
`APP_ORIGIN`, `ASSETS` e `KINDE_HTTP`. Recupero delle modifiche offline,
riconciliazione e collaudo reale multi-device/Safari restano aperti in
[#1058](https://github.com/gernotfound/logbook/issues/1058).

**Checkpoint frontend precedente, 27/11/2026, dopo CF-04 #1506:**
la [PR #1506](https://github.com/gernotfound/logbook/pull/1506),
v2.768.0, è integrata con squash in
[`main` `f9c96aa`](https://github.com/gernotfound/logbook/commit/f9c96aa583755a0bdf0ae6deecdd978a3880f1df),
tree `744f822e0143c3e302e23029d1dfb0b29b920d58` identico al candidato.
[CI PR exact-SHA, Canonical e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46059625882),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46060060472)
e [Static Assets con smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46060337195)
sono `success`. Readback diretto Cloudflare: `thelogbook-frontend` deployment
`f40ea73a-ddb0-4c8d-b52b-9110a0e83887`, versione
`5059d98c-d3d9-4a65-9844-9eb042dd13f0` al 100%; binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **senza `D1_API`**.
[API D1 privata](https://github.com/gernotfound/logbook/actions/runs/46060337172)
e [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46060337177):
job riusciti, deploy saltati;
[Firestore](https://github.com/gernotfound/logbook/actions/runs/46060337114):
Rules/indici non distribuiti. Il candidato aggiunge il recupero **receipt-only**
di un batch cifrato già sigillato, con ACK locale soltanto dopo receipt
contenuto-bound, senza ripubblicare il writer della replica ritirata. Test
isolati e SQLite Worker verificano preservation su receipt assente, fencing
di consenso/sessione, edit locali concorrenti e ricevuta storica dopo riuso
dello slot. Il percorso non è collegato alla UX fitness e non trasferisce
le operazioni mai inviate a una nuova replica; SYNC-7D/7E e fitness
Cloudflare restano **NO-GO**. Nessuna prova D1 live multi-device o GO
Production. Dettagli in [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058).

**Checkpoint frontend precedente, 27/11/2026, dopo CF-04 #1504:**
la [PR #1504](https://github.com/gernotfound/logbook/pull/1504),
v2.766.0, è integrata con squash in
[`main` `af5f309c`](https://github.com/gernotfound/logbook/commit/af5f309c92a3610c87c066d3d91d6b355d208d4a),
tree `37f842f815062b328e45cf7dd29cc2f32efbdce0` identico al candidato.
[CI PR exact-SHA, Canonical e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46055626658),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46056072866)
e [Static Assets con smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46056391188)
sono `success`. Cloudflare riporta `thelogbook-frontend` deployment
`45848b27-1b9d-4a19-a88f-f9558d499c00`, versione
`e27cfa4c-01bf-49f3-81cf-994aea033bca` al 100%; binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **senza `D1_API`**.
[API D1 privata](https://github.com/gernotfound/logbook/actions/runs/46056391048)
e [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/46056391051)
non hanno eseguito deploy;
[Firestore](https://github.com/gernotfound/logbook/actions/runs/46056391288)
non ha distribuito Rules/indici. Il test SQLite/D1 API copre una sequenza
già confermata (2), ritiro, riuso con generazione 2, ricevuta storica,
vecchio writer respinto e nuovo commit a sequenza 3. Non prova recovery
effettivo di operazioni offline ancora pendenti, comportamento D1 live
o conflitti tra dispositivi: SYNC-7D/7E e fitness Cloudflare **NO-GO**.
Dettagli e residui in [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058).

**Checkpoint frontend precedente, 27/11/2026, dopo CF-04 #1502:**
la [PR #1502](https://github.com/gernotfound/logbook/pull/1502)
(v2.764.0) è integrata in [`main` `a2d286cb`](https://github.com/gernotfound/logbook/commit/a2d286cba166eb84f11cdfdaffc2e3b46ff73719)
con tree identico a quello del candidato. [CI PR exact-SHA, Canonical e
CodeQL](https://github.com/gernotfound/logbook/actions/runs/46049735604),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/46050191579)
e [Static Assets con smoke HTTPS](https://github.com/gernotfound/logbook/actions/runs/46050586676)
sono `success` sui rispettivi SHA. Readback diretto Cloudflare:
`thelogbook-frontend` deployment `9a1ac721-39b0-4ca8-8b9b-856ebe33c6cd`,
versione `eca2613b-a6dc-4a8e-a40e-323df8390922` al 100%, binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **senza `D1_API`**. I job API D1
privata e Kinde hanno saltato il deploy; Firestore non ha distribuito
Rules/indici. Il cambiamento classifica come possibile ACK perso anche
l'overlap con `lastSeq` di uno slot D1 riutilizzato; la diagnosi resta
read-only, senza replay, ACK o recupero automatico. Nessun test end-to-end
multi-device reale: SYNC-7D/7E e fitness Cloudflare **NO-GO**. Prove e
residui in [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058).

**Checkpoint storico frontend precedente, 27/11/2026:**
[PR #1493](https://github.com/gernotfound/logbook/pull/1493)
integrata in [`main` `a8b89fbb`](https://github.com/gernotfound/logbook/commit/a8b89fbbf0d0e36e2ea8409139a92ae5da5f2310),
v2.756.0, con CI PR/CodeQL, gate main e Static Assets/HTTPS smoke verdi
sugli SHA rispettivi. Readback provider: deployment
`bebbb8d1-fa65-44e3-8953-992efd4be47c`, versione
`a5506beb-3cb8-4ca7-b4df-3c253955f2cb` al 100%; soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **nessun `D1_API`**. Worker API e Kinde
privati senza nuovo deploy; Firestore senza deploy Rules/indici. Il preflight
causale puro del journal è nato nella
[PR #1490](https://github.com/gernotfound/logbook/pull/1490), dopo la diagnostica
read-only della [PR #1489](https://github.com/gernotfound/logbook/pull/1489).
La #1493 ha aggiunto evidenze causali aggregate di divergenza; il candidato
successivo aggiunge un endpoint ADK **già emessa, senza provisioning** e un
wrapper per il preflight authenticated Kinde/vault/registro/AEAD. Non monta
un'azione UI, non muta il journal e non abilita sincronizzazione, fitness
pubblico o GO multi-device. Evidenze
e residui in [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058).

**Readback CF-03 più recente, 27/11/2026:** la diagnostica Kinde della
[PR #1485](https://github.com/gernotfound/logbook/pull/1485) è integrata in
[`main` `6cd970fd`](https://github.com/gernotfound/logbook/commit/6cd970fd91491779d55016faaafe57fb15caf9b6),
v2.748.0. [CI PR exact-SHA](https://github.com/gernotfound/logbook/actions/runs/45993468165)
con Canonical Verification/CodeQL, [Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/45994010524)
e [Static Assets + smoke](https://github.com/gernotfound/logbook/actions/runs/45994351305)
sono `success` sui rispettivi SHA. Readback diretto Cloudflare: deployment
`6ac59255-7a4a-42e3-b511-7c316ab235b0`, versione
`b3c089ae-a48e-4ad8-b34a-de69d9ddc549` al 100%; i soli binding del
frontend sono `APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, senza `D1_API`.
La D1 applicativa isolata risulta `jurisdiction=eu` con ultimo ledger
`0020_account_erasure_retry_backoff.sql`; la D1 recovery indipendente
risulta `jurisdiction=eu` con ultimo ledger
`0005_account_erasure_denials.sql`. Sono letture della configurazione e del
ledger, **non** un test di consenso, sync, erasure, restore o localizzazione
degli altri trattamenti.

Smoke Chrome sul dominio pubblico: `/verifica-accesso` mostrava inizialmente
la copia precedente mentre la PWA segnalava un update in attesa; dopo
`Aggiorna applicazione` il documento pubblicato conteneva i testi corretti,
la sessione Kinde era ancora verificata e la console `error/warn` del tab
era vuota. Non sono stati ripetuti login, logout, reset o prove multi-device
sullo SHA post-merge. **AUTH P0 PARZIALE, fitness Cloudflare NO-GO.**
Il checkpoint non autorizza API D1 pubbliche né nuovi deploy provider.

**Checkpoint UI guest e frontend, 27/11/2026:** [PR #1474](https://github.com/gernotfound/logbook/pull/1474)
integrata con squash in [`main` `8c9523c1`](https://github.com/gernotfound/logbook/commit/8c9523c16aa7b26222d51ac239acad510c799044),
v2.737.0, tree `7c091036` identico al candidato `bdd1c8cb`.
[CI PR exact-SHA, Canonical, CodeQL, Chromium e WebKit](https://github.com/gernotfound/logbook/actions/runs/45914455597),
[Main Release Gate e CodeQL](https://github.com/gernotfound/logbook/actions/runs/45914870701)
e [Static Assets/smoke](https://github.com/gernotfound/logbook/actions/runs/45915114100):
tutti `success`. Readback Cloudflare frontend: deployment
`f02262b3-a5a0-4c99-a0dc-d9788158510b`, versione
`874282aa-145e-477e-a012-6bc1e9d6aa5c` al 100%, soli binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **nessun `D1_API`**.
[API privata](https://github.com/gernotfound/logbook/actions/runs/45915114216)
e [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/45915114144)
`success` ma deploy skipped; [Firestore](https://github.com/gernotfound/logbook/actions/runs/45915114182)
riconciliato senza deploy Rules/indici.

`AccountCard` ora rende la modalità guest senza importare Firebase e carica
il modulo legacy solo per account non-guest; i gate App di verifica email
e consenso sospeso sono caricati on-demand con fallback bloccante. Test import
App/guest con Firebase proibito e build con 41 moduli statici senza chunk
Firebase; i chunk asincroni sono nel precache PWA. Non è una prova runtime
universale né un GO per fitness Kinde/D1, consenso, ADK, sync, erasure,
Safari/iOS, OAuth/posta Production o dismissioni. Nessun cambio manuale
provider o dati reali. [Registro servizi](external-services-register.md).

**Checkpoint Impostazioni/legacy, 27/11/2026:** [PR #1472](https://github.com/gernotfound/logbook/pull/1472)
integrata con squash in [`main` `91e518cf`](https://github.com/gernotfound/logbook/commit/91e518cfc01479617d2945bfcc820368c35225b7),
v2.735.0, tree identico al candidato `f86f09bd` (`33be0e40`).
[CI PR exact-SHA, Canonical, CodeQL ed E2E](https://github.com/gernotfound/logbook/actions/runs/45910003654),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/45910368351)
e [Static Assets/smoke byte-esatto](https://github.com/gernotfound/logbook/actions/runs/45910632841)
`success`. Readback diretto Cloudflare frontend: deployment
`b8771c81-85fc-4e5f-ba9e-4393ed295bfe`, versione
`36add0dc-c71e-43c7-9f19-b88a2ffe2edf` al 100%; binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **non `D1_API`**, zero cron frontend.
[API/Auth Gate](https://github.com/gernotfound/logbook/actions/runs/45910632869),
[Kinde](https://github.com/gernotfound/logbook/actions/runs/45910632845)
e [Firestore](https://github.com/gernotfound/logbook/actions/runs/45910632556)
`success`, ma rispettivi deploy privati/Rules/indici **skipped**.
Gli hook Impostazioni non importano più staticamente le operazioni Firebase
di account/erasure: il guest usa solo il lifecycle locale, mentre le azioni
legacy caricano i moduli su richiesta con guard sessione/epoch anche dopo
l'import asincrono. Testati import guest senza SDK e A→B→A; il build
segnala ancora import statici da `AccountCard`, `HealthConsentSuspended`,
`EmailVerificationGate` e altri ingressi. Nessuna prova di bundle/UI guest
interamente SDK-free, né attivazione fitness Kinde/D1, cutover o GO.
[Registro servizi](external-services-register.md).

**Checkpoint backup device, 26/11/2026:**
[PR #1470](https://github.com/gernotfound/logbook/pull/1470) integrata nello
SHA [`2f83df6b`](https://github.com/gernotfound/logbook/commit/2f83df6b69e62fda361c8a4c2353acc5e1ab1f92),
v2.733.0; [CI PR](https://github.com/gernotfound/logbook/actions/runs/45903802688),
[Main Release Gate/CodeQL](https://github.com/gernotfound/logbook/actions/runs/45904225106)
e [Static Assets/smoke byte-esatto](https://github.com/gernotfound/logbook/actions/runs/45904526451)
`success` sui rispettivi SHA. Readback Cloudflare frontend: deployment
`56ee8f04-8744-4a81-8893-68884061fb38`, versione
`2305567f-207c-4aff-a524-e803270c152c` al 100%, binding
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **non `D1_API`**. Quattro Worker senza
cron; le due D1 isolate hanno `jurisdiction=eu`. Workflow API/Auth Gate/Kinde
e Firestore `success`, ma passi di deploy privati/Rules saltati. Il nuovo
backup device non importa Firebase; l'export cloud legacy è caricato su richiesta
con guard di sessione/epoch. Altri import Firebase in Impostazioni e sospensione,
e la verifica runtime completa guest/fitness Kinde restano **aperte**.
Nessuna attivazione API/D1 pubblica, dati reali, cutover o GO.
[Registro servizi](external-services-register.md).

**Checkpoint applicativo post-merge, 26/11/2026:** la [PR #1468](https://github.com/gernotfound/logbook/pull/1468)
ha integrato la separazione del consenso guest/legacy da Firebase statico su
[`main` `926ccbd3`](https://github.com/gernotfound/logbook/commit/926ccbd3c9ae8d42d1595bee5e445cdf48fa3032),
v2.731.0. [CI PR](https://github.com/gernotfound/logbook/actions/runs/45896360753),
[gate main/CodeQL](https://github.com/gernotfound/logbook/actions/runs/45896852214)
e [Static Assets/smoke](https://github.com/gernotfound/logbook/actions/runs/45897147455)
sono `success`; deployment frontend `7bd7662f-36ba-4c89-a973-53d4d5b16f62`
al 100% rilevato direttamente su Cloudflare. Il frontend mantiene tre binding
(`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`), **senza `D1_API`**; quattro Worker
ancora senza cron. I deploy API/Auth Gate/Kinde sono stati saltati, così come
Firestore Rules/indici. Il codice non abilita account fitness né costituisce
prova live di consenso/ADK/D1, diritti, browser o GO. [Registro servizi](external-services-register.md).

**Readback più recente per le D1 e i binding (26/11/2026, dopo i dispatch manuali):**
`main` GitHub [`0b331f26`](https://github.com/gernotfound/logbook/commit/0b331f26b0c8cd204e71910f76445023aa75d755)
v2.718.0; [migrazione CF-02 #4](https://github.com/gernotfound/logbook/actions/runs/45843978632)
su exact SHA, `upgrade_existing_test_db_0020=true`, con preflight
`11/20`, postflight `20/20`, controllo digest dei record sintetici e Time
Travel bookmark superati. Readback Cloudflare: D1 applicativa isolata
giurisdizione `eu`, ledger contiguo `0001–0020`, replication disabilitata;
tre principal, 29 sessioni, un subject e un documento sintetici invariati;
inattività `paused` e dispatcher/scheduler inutilizzati. La
[migrazione recovery #2](https://github.com/gernotfound/logbook/actions/runs/45823509877)
ha applicato `0005`, e il registro recovery ha ledger `0001–0005`.
Quattro Worker senza cron; il frontend `thelogbook.me` espone ancora soltanto
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **non `D1_API`**. L'API privata conserva
due D1 distinte, `AUTH_GATE` e la KEK nel solo binding `secret_text` (non ne è
stato letto il valore). **Nessun nuovo percorso fitness attivato, nessun GO**.
Il [modello delle minacce ADR-2](../architecture/cloudflare-trust-boundaries.md)
distingue i guard attuali dalle prove mancanti. I checkpoint datati sotto
restano storici e non prevalgono su questo readback.

**Candidato CF-06, 26/11/2026 — pin recovery esterno unico:** tutte le
modalità scheduled (sanità, cancellazione applicativa, alternanza e inattività)
richiedono ora `CF06_RECOVERY_GENERATION` dalla configurazione trusted, oltre
ai rispettivi opt-in; non adottano la generazione del registro D1 dopo un
restore. Un pin mancante tiene il processore in pausa; uno obsoleto blocca
l'avvio prima di lease/turni applicativi. La ripresa esige la verifica esterna
di quiescenza e continuità, non solo un nuovo numero. Modifica candidata,
non attivazione o collaudo Cloudflare: manifesti senza cron/flag e niente GO
per cancellazioni reali.

**Checkpoint CF-07, 26/11/2026 — contratto HTTP candidato:** i limiti
di lunghezza dichiarata sono ora per-route nella policy pura condivisa:
gateway, API replica e consenso leggono lo stesso budget, senza importare
Zod nel frontend. Le route che richiedono un body vuoto hanno budget
zero; il batch cifrato mantiene il limite per otto documenti. I Worker
privati continuano a verificare i byte effettivi dello stream, perché
`Content-Length` può essere assente o falso. I test sintetici attraversano
anche gateway → API con contenuto oltre soglia e gateway → Kinde con
finta lunghezza zero. Questo contratto **non pubblica** le route D1,
non attiva consenso/fitness e non misura quote CPU o righe fatturate.

**Ultima baseline remota verificata prima dell'incremento, 26/11/2026:**
`main` v2.714.0, SHA [`6381fd22`](https://github.com/gernotfound/logbook/commit/6381fd2259ccd4a3689cc2bfd76655eb3332f46a),
dopo [#1451](https://github.com/gernotfound/logbook/pull/1451). La
[CI PR](https://github.com/gernotfound/logbook/actions/runs/45787798154),
il [gate main e CodeQL](https://github.com/gernotfound/logbook/actions/runs/45788299872),
il [deploy API/AuthGate](https://github.com/gernotfound/logbook/actions/runs/45788693084)
e lo [Static Assets/smoke](https://github.com/gernotfound/logbook/actions/runs/45788693340)
sono riusciti. Kinde e Firestore hanno riconciliato senza redeploy del
Worker Kinde né delle Rules. GET Cloudflare 26/11: frontend solo
`APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, nessun `D1_API`; quattro Worker
con zero cron; KEK API rilevata solo come binding `secret_text`. Nessuna
lettura del suo valore, migrazione D1 remota o prova fitness reale.
La CI e i deployment del successivo incremento vanno verificati sullo
SHA effettivamente integrato, non dedotti da questo checkpoint.

**CF-04 catalogo statico candidato (26/11/2026):** presenti un generatore
di pacchetti statici versionati con impronte SHA-256 e un adapter di
download/cache fail-closed con test sintetici. I due seed bundled sono
intenzionalmente vuoti. Il candidato non è montato in app e non è
pubblicato su Cloudflare: mancano contenuti/licenze verificati,
asset reali e prova HTTP sul dominio. Le letture catalogo Firestore
rimangono confinate al loader cloud legacy. Per staging, contratto
di integrità e requisiti di attivazione vedere
[operazioni catalogo](../../.agents/rules/catalog-operations.md).

**Preflight migrazioni isolate (contratto del 26/11/2026):** il workflow manuale della D1 applicativa confronta prima/dopo sia i conteggi sia le impronte SHA-256 dei record sintetici esistenti (identità, sessioni, replica, documenti cifrati e ricevute). Le letture sono bounded, i dati non vengono pubblicati nei log e il confronto blocca il gate su alterazioni con conteggi invariati. Le query sono separate, quindi non attestano uno snapshot atomico in presenza di scritture concorrenti. L'esecuzione effettiva e il ledger aggiornato sono attestati nel readback in apertura, non dalla presenza del workflow nel repository.

**Baseline remota verificata il 25 novembre 2026 prima dell'incremento quota CF-06:** `main` v2.706.0, SHA [`328796a4f72915162d084b9d7749e237e2948125`](https://github.com/gernotfound/logbook/commit/328796a4f72915162d084b9d7749e237e2948125), dopo squash [#1443](https://github.com/gernotfound/logbook/pull/1443). La [CI PR](https://github.com/gernotfound/logbook/actions/runs/45711218867) e la [CI post-merge](https://github.com/gernotfound/logbook/actions/runs/45711823585) risultano success sul rispettivo SHA; [Static Assets e smoke](https://github.com/gernotfound/logbook/actions/runs/45712176120) success sullo SHA `main`. I Worker privati API/Kinde hanno saltato il redeploy perché non pertinenti al diff; Firestore ha riconciliato senza ridistribuire Rules/indici. Lettura Cloudflare separata del 25/11: quattro Worker senza schedule, due D1 LogBook con giurisdizione EU, ledger precedentemente attestato 0011 applicativo e 0004 recovery; frontend deployment `b4d5446c-f20c-40af-b9db-c69e55fabd4b` al 100%. Le migrazioni candidate non risultavano applicate durante la lettura del ledger. I dati provider restano uno snapshot datato, non una prova del runtime dello SHA nuovo. Rileggere HEAD e provider prima di ogni nuovo task. Questa mappa distingue codice su [`main`](https://github.com/gernotfound/logbook/tree/main), runtime pubblico, letture Cloudflare e prove funzionali. Non è una certificazione Production e non autorizza GO, billing, cancellazioni, DNS, OAuth Production o modifiche irreversibili. Le versioni e i commit dei singoli interventi sono nelle [issue CF](https://github.com/gernotfound/logbook/issues/1053); rileggere sempre l'HEAD reale.

## Ultima integrazione verificata

- **#1428–#1431 su `main`**: #1428 (`ffd73118`), #1429 (`48773f70`), #1430 (`cf694c06`) e #1431 (`6f142ce5`). La [PR #1431](https://github.com/gernotfound/logbook/pull/1431) verifica che il censimento restore non accetti una lettura incompleta delle decisioni di cancellazione account nel registro indipendente; confronto dei conteggi per tutte le sorgenti e regressioni al limite 512/513. Sul candidato `b9a99599` sono passati 15 test locali mirati e [CI PR exact-SHA](https://github.com/gernotfound/logbook/actions/runs/45663118276). Sul merge `6f142ce5`, anche il [Main Release Gate e CodeQL post-merge](https://github.com/gernotfound/logbook/actions/runs/45668217803) sono riusciti; gli shard PR non sono stati ripetuti sul push. Il risultato rimane **`consistent-for-diagnostics-only`**: letture separate fra D1 non formano uno snapshot distribuito e non autorizzano restore live né GO. Le prove post-merge e provider hanno perimetro proprio e vanno registrate separatamente.
- #1424–#1427: pin anti-restore, continuità del tick sanitario, checkpoint diagnostico 0016 e ingresso esplicito con preflight pausa 0013+. #1427 [CI exact-SHA](https://github.com/gernotfound/logbook/actions/runs/45613825459) verde e squash `44cedc84`; gate e deployment successivi da rileggere. #1426 su `714b9e14`: [gate main](https://github.com/gernotfound/logbook/actions/runs/45613562087), [Static Assets](https://github.com/gernotfound/logbook/actions/runs/45614057876), [API privata](https://github.com/gernotfound/logbook/actions/runs/45614057388), [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/45614057610), [Firestore](https://github.com/gernotfound/logbook/actions/runs/45614057741) tutti success. Migrazioni non applicate; nessun cron.
- Boundary HTTP candidato `/v1/account/activity` con opt-in server assente, identità/CSRF/rate gate, registry account e clock primario, con adattatore browser candidato esplicito (CSRF/session fence, visibilità, online e ricevuta stretta), collegato alla sola schermata candidata con opt-in `candidateActivityEnabled`. Il click trusted può registrare anche una consultazione. Il reporter mantiene il limite di frequenza tra aggiornamenti della stessa sessione. Il percorso pubblico `identityOnly` resta escluso. Non è tracking attivo.

- #1407 ha integrato su `main` v2.670.0 (`46725d7d8b3bb4bf3b640052ced6eb05821558ab`) l'orchestrazione post-verifica dei Worker privati e il checkout CodeQL main a profondità 1. [CI candidata](https://github.com/gernotfound/logbook/actions/runs/45447265920) riuscita; attestazioni post-merge e prestazioni effettive da rileggere separatamente. Nessuna migrazione SQL o nuova route autorizzata da questo incremento.

- [CI PR #1405](https://github.com/gernotfound/logbook/actions/runs/45440872427), [gate main e CodeQL](https://github.com/gernotfound/logbook/actions/runs/45441648072), [Static Assets e smoke byte-esatto](https://github.com/gernotfound/logbook/actions/runs/45443109699), [API D1 privata](https://github.com/gernotfound/logbook/actions/runs/45441648108), [Kinde privato](https://github.com/gernotfound/logbook/actions/runs/45441648166) e [riconciliazione Firestore legacy](https://github.com/gernotfound/logbook/actions/runs/45443109842): tutti success sullo SHA pertinente. Un workflow privato/Firestore verde non prova una scrittura provider se i passi di deploy erano skipped.
- #1386 ha integrato i diff audit FIX/TST; le checklist #1322/#1327 non certificano per questo tutti i file. Gli incrementi CF successivi #1387–#1405 sono antenati del checkpoint.
- #1391/#1393/#1397/#1399: clock primario D1, prova temporale consenso/sessione e scadenza locale conservativa. #1403: finalizzazione sanitaria vincolata al lease esatto.
- #1404: candidato cancellazione account Kinde con riferimento cifrato, riautenticazione, intento durevole, deny indipendente, pulizia owner-scoped e prova Kinde-last. #1405: marker foreground con clock D1, inattività 12 mesi calendari UTC, margine conservativo di aggregazione, selezione dry-run max 16, controllo inizialmente paused e pulizia del marker dell'owner. Nessuna nuova rotta o cron attivato.
- #1409–#1411: recupero floor consenso pending, dispatcher account e checkpoint persistente con lease SQL; su main v2.675.0 `b9ff4ba8a1c29597d86d7903ac506cf8d07e4920`, [CI candidata #1411](https://github.com/gernotfound/logbook/actions/runs/45524834759) riuscita. Migrazione candidata 0014, nessuna nuova prova di applicazione remota o schedule. L'[inventario D1](cloudflare-d1-data-inventory.json) separa cleanup e prove mantenute, con guard sullo schema in CI; non certifica retention legale.
- **SYNC-7:** #1058, limite candidato di cinque membership D1 con lease valido (incluso skew), distinto dalle 16 coordinate causali. La 0018 introduce guard SQL per insert/update, conserva history e receipt, rifiuto 409 tipizzato senza ACK o cancellazione dell'intento. La 0019 candidata aggiunge retirement esplicito con conferma esatta, modo nel ledger, CAS e staging/replay cifrato. Il candidato successivo aggiunge `replica/cancel`: avanzamento CAS della sola revisione se l'intento non ha receipt e può ancora committare; marker cifrato di annullamento prima della rete, replay normale sospeso, readback primario definitivo e rimozione del solo intento non committato con owner/epoch/session fence, senza ACK. Il bridge di registro osserva senza vault/claim con doppio control owner-bound e consenso trusted. L'incremento v2.704.0 aggiunge nel solo candidato una selezione esplicita e confermata di replica tecnica, confronto del testimone dopo la hydration AEAD di un eventuale sesto device senza claim, staging cifrato prima della rete, controllo delle ricevute e pulsante distinto di recupero dopo timeout; nessun ACK del journal. Con #1442 v2.705.0 il pannello candidato espone anche l'annullamento confermato della richiesta claim/retirement già sigillata con mutationId esatta e riconciliazione separata dal commit originale. Il controllo UID è obbligatorio anche per i lease scaduti, inclusi rebase e chiusura. Restano il rientro di un device ritirato, quote/abuse e le prove remote; il frontend pubblico resta identity-only.
- **Prossimo lavoro indipendente:** lo step candidato di scansione enqueue è distinto dal dry-run, legge una pagina bounded e tenta al massimo una decisione; lo scheduler candidato 0017 mantiene checkpoint/lease durevole separato, con lease corrente verificato nella scrittura dell'intento. L'ingresso scheduled `inactivity-enqueue` è protetto da due opt-in espliciti e pin recovery esterno, **assenti dal manifesto senza cron**; non equivale ad attivazione. La regressione candidata dei fallimenti D1 Free inietta outage persistente dopo ogni operazione SQL di entrambi i database, prova assenza di falsa conferma e ripresa senza duplicare intenti: non misura righe fatturate o CPU live. Lo scheduler account aggiunge un backoff per owner nel candidato 0020, con lease SQL e nessuna autorizzazione erasure aggiuntiva; restano budget/quote effettivi, verifica end-to-end sul provider isolato e collegamenti mancanti del lifecycle. Non ripetere le funzioni candidate già integrate. Separare i blocchi esterni (Kinde auth_time, Management, custodia KEK, test live e privacy).

## Implementato, montato e verificato sono cose differenti

| Percorso | Codice presente | Montaggio e prove osservati | Gate ancora aperto |
| --- | --- | --- | --- |
| PWA React e Static Assets | Guest locale, storage cifrato, app fitness legacy | Frontend Worker su `thelogbook.me`; `GuestOnlyAuthProvider` ancora montato | Installazione, aggiornamento, recovery e Safari/iOS su dispositivi reali |
| Identità Kinde | Gateway OAuth/sessione, observer React condiviso, login/logout | Il pubblico usa `KindeAccountSessionProvider` e `KindeAccountEntry identityOnly`. Il proprietario ha osservato accesso Google, logout applicativo e rientro esplicito il 21/11 ([CF-03](https://github.com/gernotfound/logbook/issues/1057)) | Verifica/reset email, policy provider, account linking, sessioni, browser e UX complete |
| Fitness account Kinde **isolato** | `KindeCandidateFitnessPanel`, realm con owner/fence, profilo biometrico, pianificazione macro, diario/storico pasti, integratori, misure/sonno, passi/cardio, seduta attiva, editor dei cicli, storico allenamenti consultabile, modificabile ed eliminabile, schede ed esercizi personali con recupero della bozza cifrata ([CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057)) | Disponibile come percorso candidato `candidateMode='fitness'`, non montato nel pubblico `identityOnly`; editor separati dal writer Firebase | Catalogo globale, lifecycle account completo e prove su account/dispositivi reali |
| Replica Workers/D1 | Worker API/Auth Gate, schema SQL, journal cifrato e ricevute D1; percorso candidato con commit prima della rete | Worker API privato e frontend **senza** binding `D1_API`; prove isolate sintetiche del realm | Roundtrip reale multi-device, lost ACK, concorrenza, offline, quote e fail-safe |
| Consenso, cifratura e diritti | Consenso iniziale, ADK/vault, export/restore, revoca e rights-only candidati | `CLOUD_ACCOUNT_KEK_V1` presente come `secret_text` nel Worker API privato; nessun grant fitness nel provider pubblico | Recuperabilità indipendente della KEK, consenso/revoca/restore/erasure reali, privacy e protezione anti-resurrection |
| Erasure e inattività | Finalizzatore lease-fenced, pipeline account Kinde, dispatcher e checkpoint persistente, ingresso account e alternanza candidata, marker foreground, scanner dry-run con checkpoint 0016 e ingresso diagnostico opt-in; modalità enqueue separata con checkpoint 0017 e ulteriore opt-in; backoff owner nella 0020, tutto senza schedule nel [manifest CF-06](../../cloudflare/jobs/README.md) | GET 26/11: zero schedule sui quattro Worker; D1 applicativa ledger 0001–0020 e recovery 0001–0005 applicati e riletti. Scanner `paused`, scheduler e dispatcher inattivi | Riautenticazione reale, route/ricevute device, collaudo foreground su provider e dispositivi, montaggio autorizzato runner, test backoff live e permessi Management, recovery, quote, privacy e prova Kinde-last |
| Free, abuso e privacy | Rate-limit binding, verifiche statiche, smoke e test con dati sintetici | Nessun GO utenti esterni o account fitness | Quote/abuso, mail, custodia segreti e collaudo indipendente delle condizioni GDPR |

L'archivio candidato degli esercizi personali legge lo snapshot del realm
Kinde. Riusa ricerca, dettaglio ed editor della vista ospite. Creazione e
modifica possono riprendere la bozza cifrata del dispositivo. Duplicazione
ed eliminazione usano lo stesso journal verificato. La conferma di
eliminazione comprende le schede collegate e rifiuta una modifica a tali
riferimenti avvenuta prima del commit.

L'allenamento candidato riusa il check-in, l'editor delle serie, il timer
di durata, il cronometro di recupero, il metronomo e la revisione finale.
Può avviare una seduta libera, da scheda o dalla rotazione del ciclo attivo,
riprendere la bozza cifrata sul dispositivo, sincronizzare lo stato
condiviso e chiudere la seduta nello storico o eliminarla. La bozza conserva
check-in, serie, cronometro e valutazione finale. La riconciliazione del cloud non
sostituisce la copia device. Il commit confronta lo stato condiviso
osservato e i dati rilevanti per la chiusura. In caso di conflitto conserva
la copia device e blocca una nuova scrittura da quella bozza. Il percorso
di rilascio pubblico resta solo identità.

L'editor dello storico Kinde conserva una bozza cifrata separata dalla
seduta in corso e convalida durata e valutazioni prima del salvataggio.
Verifica la copia della seduta originale nel commit IndexedDB. Se la
seduta è stata modificata o eliminata, preserva la bozza e blocca la
scrittura dello storico. Il salvataggio riguarda la sola seduta osservata.

Lo storico candidato delle rilevazioni mostra misure e sonno dallo snapshot
Kinde. Si può eliminare una misurazione dopo conferma. Il journal verifica
che i valori confermati siano ancora correnti e conserva sonno, pasti e
attività dello stesso giorno. L'editor candidato ora prepara inserimento e
modifica in una bozza cifrata owner-scoped, con data originale recuperabile,
un solo writer per volta e verifica dei campi precedenti dentro il commit
IndexedDB. La scelta US Navy viene salvata insieme agli input; un tentativo
già avviato non può essere duplicato dopo una ricevuta incerta. Il flusso
rimane non montato nel pubblico; CI e prove runtime sono gate distinti.

L'editor sonno candidato mantiene durata totale e fasi in una bozza
device AEAD distinta dalla misurazione, datata e recuperabile dopo reload.
Il `nutrition-day.patch` modifica soltanto i campi sonno ed esige che la
baseline della notte sia rimasta invariata nella transazione locale; gli
altri dati del giorno non sono toccati. Un esito offline resta un journal
durevole in attesa di ricevuta D1, non un ACK cloud. Nessun accesso
fitness pubblico è stato autorizzato da questa integrazione.

Il percorso candidato delle attività mostra il riepilogo settimanale e
usa la stessa data per passi e cardio autonomo. Le bozze e le
testimonianze cifrate vengono recuperate dopo il reload. Salvataggio e
rimozione controllano i valori di partenza dentro il commit del journal
e conservano gli altri dati del giorno. Una bozza cardio resta
consultabile dalla data anche se un altro dispositivo elimina la
sessione originale. In quel caso il salvataggio della bozza è bloccato.

Il candidato allenamento mostra i cicli e la sequenza di schede dallo
snapshot dell'account. Il cambio del ciclo attivo usa il journal e
ricontrolla nella transazione la selezione di partenza e l'esistenza
del ciclo. La consultazione non scrive dati. Il candidato può creare e
modificare un ciclo con bozza cifrata e confronto della versione osservata.
La creazione del primo ciclo lo seleziona nello stesso commit se
l'archivio è ancora vuoto. L'avvio dalla rotazione è disponibile nel candidato (#1401), con verifica di ciclo/scheda osservati nel commit e recupero del cronometro nella bozza cifrata.
Duplicazione ed eliminazione verificano il ciclo osservato nel commit.
Se viene eliminato il ciclo attivo, la selezione passa al primo dei
rimanenti o si azzera. Schede e sedute registrate vengono conservate.

## Lettura del provider — 24 novembre 2026 (storico, superato per i ledger)

Cloudflare restituisce quattro Worker TheLogBook: `thelogbook-frontend`, `thelogbook-api-isolated`, `thelogbook-cf03-auth-gate-isolated` e `thelogbook-cf03-kinde-http-isolated`. Tutti hanno zero schedule. Il Custom Domain attivo `thelogbook.me` punta al frontend con soli binding `APP_ORIGIN`, `ASSETS`, `KINDE_HTTP`, **senza D1_API**. L'API privata ha `DB`, `RECOVERY_DB`, `AUTH_GATE` e `CLOUD_ACCOUNT_KEK_V1` secret_text; nessun valore letto. Entrambe le D1 isolate riportano jurisdiction eu e read replication disabled. Ledger SQL: applicativa 0001–0011, recovery 0001–0004. Il codice contiene 13 migrazioni applicative e 5 recovery; quelle mancanti richiedono workflow manuale con preflight e readback, non vengono applicate dal merge. Zona attiva, Always Use HTTPS on, DNSSEC disabled. Nessuna modifica provider da questa ricognizione.

Le prove GitHub attestano distribuzione statica del checkpoint, non account fitness o custodia effettiva dei segreti. Ultima prova manuale Google/logout/rientro: 21/11 in #1057. Nessun GO per fitness, erasure, utenti esterni o dismissione.

La disponibilità del codice candidato non implica accessibilità pubblica. Il provider Kinde conferma l'identità; solo il boundary trusted e un consenso verificato possono autorizzare le operazioni salute. I normali editor ospite continuano a usare il loro writer fino alla sostituzione completa e collaudata.

## Piano del checkpoint storico

Le cinque voci seguenti ricostruiscono il piano dell'epoca. Le attività attuali si trovano nella [#1063](https://github.com/gernotfound/logbook/issues/1063).

1. Completare i percorsi ancora mancanti (catalogo globale, lifecycle account, diritti e UX), senza riscrivere gli editor candidati già integrati, preservando owner/session fence, bozza e journal cifrato durevole; regressioni su `local-pending` e ACK effettivo.
2. Provare su dispositivi e provider isolati Auth, consenso, sessioni, D1/ADK, recovery offline, perdita di ricevuta, più schede e più device; non abilitare anticipatamente il pubblico.
3. Il censimento diagnostico confronta i conteggi di decisioni e blocchi indipendenti con entrambe le letture complete e ricontrolla `mode`/`generation` dopo i digest asincroni degli intenti account: un unseal/reseal durante la verifica viene rifiutato. Su SQLite il censimento accetta 512 proprietari coperti e si blocca al 513º. Restano da dimostrare recupero esterno della KEK indipendente, backup/restore, revoca, cancellazione terminale e anti-resurrection.
4. Lo schema isolato è aggiornato (readback in apertura): attestare ora riautenticazione Kinde, enqueue atomico con marker/generazione correnti, runner e Kinde-last; validare quote, antiabuso, privacy e Safari/iOS. Tracking e cron reali richiedono autorizzazione.
5. Rimuovere i chiamanti Firebase/Vercel solo a parità funzionale verificata. CF-09 e GO del proprietario restano separati dalla CI verde.

## Fonti del checkpoint storico

- [AGENTS.md](../../AGENTS.md) e [contratti specialistici](../../.agents/rules/) governano sicurezza, processo e verifica exact-SHA.
- [CF-EPIC #1053](https://github.com/gernotfound/logbook/issues/1053) coordinava le fasi. [CF-03 #1057](https://github.com/gernotfound/logbook/issues/1057), [CF-04 #1058](https://github.com/gernotfound/logbook/issues/1058), [CF-05 #1059](https://github.com/gernotfound/logbook/issues/1059) e [CF-06 #1060](https://github.com/gernotfound/logbook/issues/1060) registravano le prove dei singoli ambiti.
- [Runbook](cloudflare-workers-migration.md), [setup Kinde](kinde-auth-setup.md) e [registro servizi](external-services-register.md) contengono anche checkpoint storici: non dimostrano il provider live senza rilettura.

**Manutenzione:** aggiornare questa mappa soltanto quando cambia un confine o una prova materiale. Evitare copia di ogni commit, token, dati personali e risultati CI non osservati.
