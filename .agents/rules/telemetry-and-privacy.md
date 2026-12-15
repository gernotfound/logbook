# Analytics Cloudflare, gestione errori e privacy tecnica — TheLogBook

**Quando leggere:** analytics di Cloudflare, metriche di prestazione/traffico, error handling, fallback Zod, storage, diagnostica e privacy.
**Non inferire:** il ritiro degli SDK di monitoraggio e di un provider non elimina automaticamente i suoi log storici; distinguere la retention dei fornitori dismessi dai log tecnici dei provider correnti.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto specializza i suoi invarianti senza ampliare autorizzazioni.

## Nessuna raccolta automatica esterna degli errori client

**MUST:** il frontend non include SDK o trasporti di Error Monitoring di terze parti, né invia errori React/JavaScript, messaggi, stack, identificativi di sessione o anomalie locali a servizi diagnostici esterni. Non implementare session replay, profilazione individuale, tracing con dati sensibili, code diagnostiche persistenti, invio differito degli errori o upload automatico di source map.

- `src/main.tsx` non registra listener globali destinati alla telemetria e usa il normale root React.
- `src/components/UI/ErrorBoundary.tsx` mantiene le schermate di errore e i percorsi di recupero sicuro: rimuovere il monitoraggio **non** consente reset, reload, commit o purge che violano il contratto storage. Il frontend pubblico importa direttamente il solo purge guest cifrato: non importa `db.ts` né adapter di rete estranei al target. Il reset account richiede un adapter esplicito, non installato dal bootstrap Kinde identity-only, e in sua assenza fallisce senza cancellare dati.
- `src/lib/storageIntegrity.ts` conserva soltanto i marker e la classificazione locale dello stato di IndexedDB; nessuna anomalìa viene inviata all'esterno.
- `src/lib/sync/syncFailure.ts` classifica gli esiti sync; i consumer di `dispatchDurableOperation` non trasformano una rejection in conferma di salvataggio attraverso messaggi o codici dell'errore.
- I fallback Zod mantengono la logica di validazione e recupero prevista dagli schemi, senza callback o emissioni diagnostiche.

**MUST:** `cloudflare/_headers` non autorizza endpoint esterni di monitoraggio degli errori in `connect-src`; il workflow Cloudflare non richiede DSN, token, organization/project o upload di source map diagnostiche. `scripts/check-production-build-secrets.mjs` impedisce la reintroduzione di variabili o segreti non approvati nel workflow.

## Statistiche native dei fornitori — decisione PO 15/12/2026

**MUST:** usare solo i report aggregati già disponibili nel pannello Cloudflare (Zone Analytics/metriche infrastrutturali necessarie) e Kinde (totali account e attività). Nessuna nuova raccolta sul terminale, beacon Cloudflare Web Analytics/RUM, manuale o automatico, SDK analytics, cookie statistico, evento applicativo personalizzato, session replay, fingerprinting, identificatore aggiuntivo o incrocio di dati individuali. La precedente autorizzazione prospettica del 17/11 è superata. Non usare dati personali per pubblicità personalizzata, profilazione commerciale, vendita o addestramento IA. Nessun costo o piano aggiuntivo.

I visitatori unici Cloudflare sono stime basate sulle richieste/IP, non persone o account univoci; Kinde non misura gli ospiti. Non creare un contatore lato client per correggere questa differenza. Consultare solo aggregati e non esportare dati identificabili per fini statistici. Fonti: [Zone Analytics](https://developers.cloudflare.com/analytics/account-and-zone-analytics/zone-analytics/), [FAQ Cloudflare](https://developers.cloudflare.com/analytics/faq/about-analytics/). Verificare condizioni dei report, trattamento sottostante, basi/necessità, trasferimenti e retention; il fatto che le statistiche presentate siano aggregate non esonera il trattamento sottostante dal GDPR.

**MUST (integrità del rilascio):** non iniettare script nell'HTML. Il readback del 14/11/2026 dopo la correzione riportava `auto_install=false`, ruleset `enabled=false`, `rum=manual`. Verificare configurazione attuale, asset costruiti e richieste effettive del browser; non presumere che una configurazione storica escluda un beacon manuale. Non modificare la configurazione live o eliminare il sito Analytics storico senza mandato specifico. Mantenere lo smoke byte-esatto dei documenti/shortcut PWA e i gate CSP; uno script iniettato dall'edge resta un errore anche se la CSP lo blocca.

**MUST:** non trasferire salute, contenuti fitness, UID, email, token o URL sensibili per statistiche; preservare log tecnici minimi per erogazione, sicurezza e prevenzione degli abusi, senza telemetria aggiuntiva. Qualunque cambiamento futuro richiede nuova decisione PO, verifica ePrivacy/GDPR, privacy by design, limiti Free, informative/versioni legali e controlli end-to-end. Nessuna autorizzazione tecnica implicita.

## Servizi tecnici necessari

Kinde e Cloudflare possono trattare metadati tecnici per il servizio, da verificare con contratti e impostazioni live. Nessun SDK di Error Monitoring client esterno deve essere aggiunto.

Il client non scrive raccolte diagnostiche e il backend non ha più processi di retention dedicati a diagnostica pre-lancio. Le Security Rules negano per impostazione predefinita gli accessi a raccolte non previste. Cancellazione account, erasure dei dati salute, isolamento owner e verifica fail-closed delle sottoraccolte inattese restano invariati.

## Verifica e conformità

- Cercare import dei pacchetti di monitoraggio, variabili di build, chiamate outbound, code residue, CSP, test/fixture e riferimenti documentali.
- Mantenere regressioni per marker, blocco dell'avvio non sicuro, errore React e fallimenti di salvataggio/sync, anche se il precedente test includeva uno spy del trasporto esterno.
- Le modifiche materiali dell'informativa incrementano `LEGAL_VERSIONS.privacy`, indipendente dalla versione della PWA.
- I valori/configurazioni eventualmente presenti in GitHub o nel vecchio provider non dimostrano che il client li usi; la cancellazione dei dati storici e la chiusura del provider richiedono verifica separata.

Collegamenti: [Servizi esterni](external-services.md), [Verifica CI](ci-verification.md), [Storage e sync](storage-and-sync.md), [Registro servizi](../../docs/operations/external-services-register.md).
