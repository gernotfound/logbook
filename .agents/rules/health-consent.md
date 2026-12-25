# Consenso salute, diritti e cancellazione dei dati — TheLogBook

**Quando leggere:** primo consenso trusted, revoca/riaccettazione, generazioni offline, export diritti e health-data erasure.

**Non inferire:** cache locale, consenso guest o sola uguaglianza UID non attestano un'autorizzazione cloud corrente.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

**Stato:** fitness pubblico dal 12/12; [account P4 online-only](account-online-sync.md) distribuito dal 17/12. I gate tecnici e legali restano distinti. Prove nella [guida operativa](../../docs/operations/current-guide.md).

I percorsi consenso, revoca ed erasure Kinde/D1 hanno ingressi distinti e gate separati; nessuna attivazione dello scheduler o GO implicito.

## Percorso Cloudflare

I confini CF-05/06 per consenso Kinde, revoca, rights-only, erasure D1 e recovery sono nel [contratto Cloudflare candidato](health-cloudflare-candidate.md). Leggerlo per ogni modifica a questi boundary; non confondere la sua disponibilità in codice con il GO account pubblico. Qui restano le decisioni di prodotto e gli invarianti comuni.

## Decisione di prodotto e boundary

**Decisione trasversale:** la revoca sospende il fitness, il consenso guest non si trasferisce all'account e i dati si eliminano soltanto con prove di completamento pertinenti. Il contratto server è [CF-05/06](health-cloudflare-candidate.md); non attribuisce da solo GO, prova di release o autorizzazione a scritture protette.

La revoca sospende tutte le funzioni fitness; prima della conferma l'utente può esportare facoltativamente i dati. La revoca account confermata accoda il job trusted di cancellazione dei dati applicativi e della chiave cloud, separato dall'eliminazione dell'identità. La revoca guest termina la sessione e purga i dati locali, senza server. Un consenso locale sospeso o corrotto nega l'export ordinario prima dell'I/O: una risposta `active` server su un altro dispositivo non riattiva da sola la copia locale. La verifica della revisione e le scelte esplicite restano nel percorso consenso, distinto dal backup. Nuova accettazione account solo dopo completamento trusted e archivio locale ripulito. Nessuna modalità fitness ridotta.

Guest: consenso e revoca sono locali alla generazione del dispositivo. Account: lo stato autorevole è nel backend trusted D1; `legalConsent` business non lo sostituisce.

**MUST (aggiornamenti legali):** il rinnovo delle versioni Privacy/Termini di un account con consenso salute attivo è distinto sia dalla prima accettazione sia dalla riaccettazione dopo erasure. Il consenso originale e le prove delle generazioni sono immutabili; non riscriverli, non incrementare artificialmente la generazione sanitaria, non richiedere revoca o purge per adeguare i documenti. Le versioni nuove non sono autorizzate da una semplice lettura, da `legalConsent` locale o da un login. Ogni versione nuova usa `POST /v1/consent/renew`, prova trusted di accettazione esplicita vincolata a owner, generazione sanitaria, sessione/CSRF e versione esatta, con readback, guard di revoca/Recovery e verifica di tutti i consumer AuthGate, ADK, sync e diritti. Preservare archivio, chiavi, journal, ricevute e intenti immutabili anche durante adeguamento locale, lost ACK, cambio sessione e multi-tab. Un dispositivo con versioni precedenti non ottiene accesso per il solo aggiornamento dell'altro dispositivo. Non rendere la cancellazione dei dati una condizione del rinnovo legale. Coordinare testi HTML/React, versioni e Worker, rollout, test e revisione competente prima del rilascio legale definitivo.

**Decisione PO 23/12/2026:** Privacy e Termini sono testi definitivi, versioni in `src/lib/legalVersions.ts`, senza segnaposto né indicazioni di bozza, in vigore dal 24 dicembre 2026; sostituisce il mandato del 16/12. Nessun utente reale, solo account di prova: nessuna compatibilità o migrazione per versioni pre-lancio. Le versioni precedenti non autorizzano accesso; client e Worker restano allineati. Non riscrivere prove già registrate, non eliminare account o dati senza mandato specifico. Per ogni versione successiva applicare il rinnovo non distruttivo sopra descritto. La versione definitiva dei testi non attesta revisione professionale, DPIA, adesione al DPA Kinde o GO per utenti reali, che restano da documentare. [Riconciliazione](../../docs/compliance/public-notice-runtime-reconciliation.md).

**MUST (PO 24/12/2026 — versione o revisione):** non chiedere nuove accettazioni per modifiche che non toccano dati o diritti. Privacy e Termini restano due documenti, accettati in un'unica schermata; il consenso salute resta una scelta distinta (art. 7 e 9 GDPR).

- **Sostanziale → nuova versione in `LEGAL_VERSIONS`, nuova accettazione:** nuove categorie di dati, finalità, basi giuridiche, destinatari, fornitori o trasferimenti; cambio del titolare; dati prima solo locali inviati online; conservazione più lunga; minore protezione; ambito più ampio del consenso salute; diritti ridotti o esercitati in modo diverso; nuovi obblighi, costi o requisiti di accesso nei Termini.
- **Minore → stessa versione, `Revisione N del <data>` incrementata nelle coppie HTML/React:** correzioni, chiarimenti, riordino, descrizione di funzioni che non cambia quali dati si trattano, perché, dove, per quanto e con chi. Nessuna modifica a client, Worker o preflight.
- **Nel dubbio è sostanziale.** La PR motiva la classificazione. Raggruppare le modifiche sostanziali in una sola versione; mai rimandare la correzione di un testo non più vero.
- **Redazione:** descrivere dati, luoghi, destinatari, durate ed effetti per la persona, non il funzionamento tecnico delle singole funzioni. La prova di accettazione conserva versione e istante; il testo esatto si ricava da revisione e storia Git.

Rinnovo account (PO 24/12/2026): con il consenso attivo e una versione nuova riappare la stessa schermata di accettazione; `POST /v1/consent/renew` aggiunge una prova immutabile in `health_legal_renewals` (migrazione 0032) per owner, generazione e coppia esatta di versioni. Generazione, sessione, archivio e chiavi non cambiano; `legalConsent` resta la prima accettazione, che il documento cifrato contiene. Una revoca o cancellazione iniziata prevale.

**MUST (rilascio di una nuova versione legale):** aggiornare `PRIOR_LEGAL_BINDINGS` in `scripts/verify-cloudflare-api-provider.mjs` con la coppia **già online**, non con la nuova, e le versioni precedenti citate in `tests/cloudflare/cf02-provider-bindings.node.mjs` e `cf08-recovery-phase-readback.node.mjs`; altrimenti la pubblicazione si ferma.

Fonti: [WP260 rev.01, parr. 29–31](https://www.edpb.europa.eu/system/files/2023-09/wp260rev01_en.pdf), [EDPB 05/2020, parr. 81, 84 e 110](https://www.edpb.europa.eu/documents/215_en).

Fonti: `src/lib/guestHealthConsent.ts` (gate generazione e consenso guest), `src/lib/sync/guestJournalStatus.ts` (prova durevole). Per endpoint, ricevute, SQL e client Kinde leggere CF-05/06.

## Matrice sintetica delle autorizzazioni

La matrice descrive invarianti di prodotto; per stati esatti, guard e ricevute Kinde/D1 applicare [CF-05/06](health-cloudflare-candidate.md).

| Stato | Fitness locale | Cloud e diritti |
|---|---|---|
| Primo consenso account non confermato dal backend trusted | Bloccato | Nessun dato inviato; informativa e diritti applicabili disponibili |
| Consenso account attivo, vault e sessione coerenti | Disponibile solo online dopo readiness trusted; sospesa durante disconnessione, tranne la [sessione di allenamento](device-drafts.md#sessione-di-allenamento-dellaccount-anche-senza-rete) | Salvataggio e recupero degli intenti già durevoli solo con guard sessione/consenso correnti |
| Consenso account attivo con documenti legali aggiornati | Bloccato | Si riapre dopo l’accettazione esplicita dei nuovi testi, senza perdere dati; la sessione verificata consente anche di chiedere la revoca e verificarne lo stato senza accettarli |
| Revoca locale pendente | Sospeso | Nessuna nuova scrittura fitness; la revoca cloud e il job si riconciliano al ritorno online |
| Revoca confermata | Sospeso | Job di cancellazione accodato atomicamente; esportazione completa non garantita durante il job |
| Cancellazione sanitaria in corso | Bloccato | Nessun export dichiarato completo e nessuna riaccettazione che bypassi il job |
| Cancellazione sanitaria `complete` | Purge locale protetto prima di ripartire | L'identità account rimane; le vecchie generazioni non possono sincronizzare dati eliminati |

La tabella non autorizza prime attivazioni offline né replay automatici di journal appartenenti a revisioni precedenti. Le condizioni della transazione e le prove server delle sezioni seguenti sono normative.

## Primo consenso e prove server

**MUST:** nessun primo consenso implicito o offline. Il backend trusted valida owner, sessione, email verificata, decisione esplicita, maggiore età, revisioni e versioni legali; il client verifica la prova autorevole prima di accedere ai dati o eseguire I/O cloud. Il guest può riaprire la generazione locale verificata dal vault sicuro; l'account richiede nuova verifica online dopo disconnessione. Il flusso guest→account preserva l'intento e i dati fino ai gate del cutover.

L'email non verificata non concede fitness; non deve però escludere i diritti, la consultazione e revoca consentite a una sessione valida secondo CF-05/06. Il percorso rights-only usa owner derivato dalla sessione, scope separato e copertura esplicita, senza creare nuove chiavi o concedere fitness.

## Riconciliazione delle revisioni e revoca durante disconnessione

Applicare le invarianti locali; per stati, revisioni, ricevute e retry server fanno fede i contratti correnti CF-05/06, non i DTO delle fixture isolate.

**MUST (revoca con cancellazione):** il dispositivo registra il marker di revoca prima di qualsiasi I/O e interrompe subito mutazioni e sync. Una revoca locale pending non autorizza cancellazione cloud né una riaccettazione offline di dati da eliminare. Il backend registra revoca ed erasure job **nella stessa transazione**; GET/retry/cron gestiscono la ripresa. La scrittura cloud resta vietata durante la cancellazione, anche dopo ritorno online. La PWA non propone riaccettazione dei dati precedenti: nuovo consenso solo dopo prova trusted `complete` e cancellazione/assenza locale verificata. Dopo la retention del job, il GET trusted può ricostruire tale prova soltanto dal consenso server ancora `withdrawn`, con `revision = erasedBeforeRevision + 1`, UID coerente e chiave cloud assente; non basta un marker del client.

Nessun account ottiene riattivazione fitness offline, neppure con consenso già attestato, salvo la sola [sessione di allenamento](device-drafts.md#sessione-di-allenamento-dellaccount-anche-senza-rete) entro la scadenza dell’ultima sessione verificata su quel dispositivo; primo consenso, nuova identità, revisione o versioni legali non attendibili non concedono accesso. Una revoca più recente da un altro dispositivo sospende l'accesso; un'accettazione più recente richiede una scelta esplicita. Per le scelte esplicite sul consenso, l'UID invariato non dimostra continuità della sessione: una transizione Auth A→B→A durante GET o adozione IndexedDB deve invalidare la scelta precedente prima di modificare il journal o inviare il POST.

Durante una revoca locale pending, journal e ciphertext restano protetti dai fence fino alla prova trusted del completamento; non possono essere ripubblicati. Dopo il completamento della cancellazione sono eliminati con un purge owner-scoped verificato, compresi device-critical e altri archivi riconosciuti. Non esiste recupero di dati fitness della generazione cancellata. I dati account senza origine verificabile non sono caricati automaticamente.

Anche una copia IndexedDB senza pending può contenere dati cancellati dal server: se il limite trusted `erasedBeforeRevision` include la revisione dell'envelope esistente, la transizione alla nuova revisione rimane bloccata **dentro la transazione locale**, conservando l'originale senza autorizzare accesso fitness o invio. Questo stato è distinto dal recupero dei journal già durevoli: i dati cancellati non possono essere reimportati automaticamente. La cancellazione locale richiede la prova server protetta e non può essere sostituita da un logout ordinario che conservi copie vecchie.

## Sessione e compensazione


**MUST (owner e consenso asincroni):** risposte trusted e scelte esplicite del consenso non possono pubblicare revisioni o modificare IndexedDB dopo un cambio UID; ricontrollare identità/decisione dopo le attese e nel commit locale.

**MUST (export vs cancellazione):** il backup JSON facoltativo va proposto prima della revoca; non può essere richiesto come condizione per revocare. Per Kinde/D1, il backup ordinario e l'export rights-only seguono [CF-05](health-cloudflare-candidate.md): owner, sessione, revisione, stato di erasure e fence Recovery sono verificati ai boundary pertinenti. L'export rights-only non attesta la completezza dell'archivio originario; rifiutare checkpoint incompleti o incoerenti. Non bypassare il fence per salvare una copia parziale dichiarata completa.

**MUST:** per i contratti Kinde/D1 di job, cutoff, retention, chiave e ricevute usare CF-05/06, non una scadenza o un marker locale come prova di cancellazione. L'erasure sanitaria conserva l'identità, i fence e i dati/chiavi necessari finché la cancellazione non è terminale verificata. Un purge nuovo dei soli dati salute richiede prova trusted della revisione corrente sotto il lock owner immediatamente prima del fence; i retry già fenced rispettano i guard di sessione e integrità. Nessuna cancellazione parziale è `complete`. I dispositivi offline possono conservare copie impossibili da eliminare da remoto: impedire ripubblicazione delle generazioni cancellate, non promettere cancellazione universale.

## Relazioni e limiti delle verifiche

- [Ciclo account](account-lifecycle.md): verifica email, guest→account, revoca globale sessioni, logout e account deletion sono failure path distinti.
- [Storage e sync](storage-and-sync.md): commit atomico, letture cloud e reload; [Bozze e stato device](device-drafts.md): provenienza anche per modifiche non ancora nel journal.
- [Portabilità](backup-and-portability.md): backup normale, copia device-only e export rights-only restano percorsi separati.
- [Archivio e cifratura](secure-storage.md): nessuna distruzione anticipata della chiave cloud o locale.
- [Decisione e gate](../../docs/compliance/health-consent-release-gate.md), [protocollo distribuito](../../docs/compliance/health-consent-technical-protocol.md) e [pacchetto compliance](../../docs/compliance/README.md) distinguono contratto tecnico, prove storiche e revisione legale/manuale ancora da eseguire. Non certificano conformità o runtime.
