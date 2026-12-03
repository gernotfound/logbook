# Cloudflare/Kinde — guida operativa

[La #1063](https://github.com/gernotfound/logbook/issues/1063) raccoglie lavori attivi, blocchi, criteri di accettazione e decisioni del product owner. [AGENTS.md](../../AGENTS.md) e i contratti specialistici governano il processo e gli invarianti.

## Come riprendere un lavoro

1. Individuare nella #1063 il risultato da ottenere, la PR o il referente, la prova mancante e l'operazione che ne dipende. Leggere su GitHub l'HEAD di `main`, la PR per numero e la run per ID. Confrontare il delta con l'ultima prova citata. Una ricerca vuota richiede una verifica diretta prima di concludere che una PR o una run manchi.
2. Seguire i chiamanti e i test della funzione interessata. Per l'ingresso pubblico partire da `src/main.tsx`, `src/contexts/auth/KindeAccountSessionProvider.tsx`, `src/App.tsx` e `cloudflare/auth-proxy.mjs`. Registrare quale proprietà copre una prova, su quale SHA e in quale ambiente. Un nuovo candidato richiede la CI prescritta sul suo SHA.
3. Per un fatto live consultare il provider competente e le sole risorse interessate. Il preflight completo prima del collaudo comprende i quattro Worker, D1 applicativa e Recovery, versioni, ledger/schema, binding, segreti per nome e tipo, route, cron, IAM, quote e configurazione Kinde/email/Google. Completare i controlli non interattivi disponibili prima di chiedere un intervento al proprietario.

## Ordine vincolante per schema D1 e Worker Auth

Il ledger remoto, non la presenza di migrazioni nel repository, certifica
lo schema disponibile prima di un deploy. Per nuovi contratti verificare
sempre il preflight e il postflight D1 applicativa e Recovery separata,
i binding e il lease exact-main, senza rieseguire migrazioni già applicate.

**Checkpoint concluso 03/12/2026:** [migrazione Production `0022` #46988425724](https://github.com/gernotfound/logbook/actions/runs/46988425724)
`success`; readback D1 applicativa `22/22` con indice e colonne del
witness, Recovery `5/5 sealed/generation 1`. [PR #1655](https://github.com/gernotfound/logbook/pull/1655)
integrata in `main 1e59bbfb` (v2.897.0);
[CI main #47072131341](https://github.com/gernotfound/logbook/actions/runs/47072131341),
[API/AuthGate #47072600979](https://github.com/gernotfound/logbook/actions/runs/47072600979),
[Kinde #47072795577](https://github.com/gernotfound/logbook/actions/runs/47072795577)
e [Static Assets/smoke #47072960003](https://github.com/gernotfound/logbook/actions/runs/47072960003)
`success`. Il login **ordinario** post-schema era stato verificato
dal proprietario prima del rollout; lo smoke HTTP non costituisce un
collaudo reale del witness guest→Kinde.

**Codice integrato con PR #1660, pannello UI isolato e pubblico ancora bloccato:**
`kindeCandidateGuestTransferStart.ts` prepara la navigazione OAuth
esplicita della scheda guest con `POST` same-origin e header di intento,
verifica la risposta JSON, l'issuer HTTPS atteso e il callback dell'app,
poi ricontrolla la sorgente guest prima della navigazione. Il
recupero in `kindeCandidateGuestTransferPreflight.ts` ricostruisce
l'archivio dopo sblocco del vault guest e verifica una ricevuta
locale della scheda. Questa ricevuta può essere copiata dal browser:
non prova una scheda unica né autorizza il trasferimento;
verifica la sessione Kinde e il witness server anche prima del consenso
account e ricontrolla identità e archivio prima di restituire la sola
osservazione. Fallimenti, cambio scheda o sorgente non autorizzano
trasferimento, purge o retry automatici. La prenotazione resta per recupero/annullamento esplicito.
La UI candidata `KindeCandidateGuestTransitionGate` distingue
tentativo originale, di altra scheda e scaduto; avvio, verifica e
annullamento sono azioni esplicite. Il chiamante pubblico non passa
`candidateIssuerOrigin`, quindi `GuestKindeTransitionGate` mantiene
il blocco guest→account e non carica questo pannello.
**Step successivo solo candidato (v2.900.0):**
`kindeCandidateGuestTransferCollision.ts` rifiuta l'importazione
automatica quando l'account contiene dati business o recuperi pendenti,
senza applicare la precedenza guest del merge legacy. Il caso account
apparentemente vuoto è soltanto una constatazione in memoria, non
un consenso, un commit o una ricevuta D1. La scelta e la conservazione
di ogni eventuale conflitto richiedono ancora la transazione futura.
**Codice integrato con [PR #1665](https://github.com/gernotfound/logbook/pull/1665) (v2.903.0, main `882c948a`):** il trasferimento guest→account dispone di escrow cifrato indipendente dal guest, commit account+journal+marker atomico, preflight D1 pristine, staging durevole AEAD, sender receipt-first e ACK D1 scritto nella stessa transazione che ritira il prefisso locale. La sorgente guest e l'escrow sono conservati anche dopo la ricevuta. Questa è una capacità **candidata non montata nella UI**, non un'importazione Production osservata, né autorizza il cutover o il purge.

**[PR draft #1666](https://github.com/gernotfound/logbook/pull/1666) (v2.904.0):** aggiunge un nuovo readback D1 completo post-ACK, autenticato con ADK, e una prova indipendente del prefisso ACK parziale ricostruito dall'escrow e dal journal causale originale. Verifica business, metadati writer/clock, revisione, inventario D1, baseline e continuità del suffisso; distingue un guest modificato da un account letto correttamente. Il preflight rileva gli import con più di otto documenti e li blocca **prima** dello staging parziale. Il candidato ha avuto CI e CodeQL riusciti sullo SHA `719ec33c`; nuovi commit richiedono gate exact-SHA aggiornati. Non è integrato, non è distribuito e non rappresenta una prova Safari/iOS reale.

**Evoluzione multi-batch candidata su questo branch (non integrata né distribuita):** il primo prefisso di un archivio oltre otto documenti resta bloccato nel percorso standard, ma può essere sigillato tramite opt-in esplicito solo dopo preflight completo. Dopo una ricevuta reale e l'ACK locale del prefisso, `stageNextKindeGuestImportD1Batch` pretende una nuova scansione ADK dell'intero prefisso, conferma la stessa revisione D1 e un journal suffisso integro prima del successivo IDB CAS. Il sender usa solo il ciphertext già sigillato, verifica di nuovo il prefisso D1 prima del commit e, in caso di risposta ambigua, recupera prima la ricevuta originale. La revoca del consenso sanitario **guest** è una barriera indipendente dal consenso Kinde: se compare nel browser dopo l'escrow, nessun batch nuovo viene spedito anche se il ciphertext non è cambiato; il readback dell'account resta diagnostico e segnala guest divergente. `acknowledgeThrough` aggiorna il testimone guest solo per una revisione/lastSeq strettamente crescente, in una singola transazione owner-scoped; preserva l'ordine originale del business anche sull'ultimo ACK. Il readback finale distingue i writer causali di ogni documento, non suppone che tutti provengano dall'ultimo batch.

**Orchestrazione candidata aggiunta (non montata):** `runKindeGuestImportD1Candidate` autentica prima Kinde/consenso, poi osserva lo stato durevole owner-scoped ad ogni passaggio. Riprende il ciphertext già sigillato tramite receipt-first; in assenza di intento e ACK prepara il primo prefisso, mentre dopo un ACK parziale richiede il readback D1 completo prima di sigillare il successivo. Ogni esecuzione è limitata a 1–16 batch; può fermarsi con prefisso autenticato e riprendere esplicitamente senza un secondo journal. Un errore di rete o una risposta persa **termina** la chiamata e conserva intenti/byte per il recupero; un risultato completo richiede un nuovo readback ADK dell'intero inventario. Non attiva la UI, non concede cutover né purge.

**Limiti ancora aperti:** l'orchestratore non blocca ancora gli editor guest concorrenti con un fence durevole cross-owner, non risolve conflitti/account già popolati e non autorizza cancellazione guest. La suite sintetica e la CI devono essere verificate sull'esatto SHA corrente; non esiste prova del trasferimento su D1 Production né del recupero su Safari/iOS reale. Prima di un cutover servono freeze dei writer, scelta di prodotto per i conflitti, test reali e GO C6 separato.

**Gate successivo:** preservare gli editor guest concorrenti con fence cross-owner e una scelta esplicita per conflitti/account già popolati, seguita da readback completo e verifica reale solo dopo C0–C5 e GO C6 per il collaudo sanitario. Nessun cleanup guest, attivazione fitness o scrittura sanitaria Production è implicito nel completamento del codice. Lo stato e la priorità operativa sono nella #1063.

## Entrare nel collaudo

Preparare e testare in A/B il candidato con il percorso sanitario pubblico chiuso, compresa l'ammissione trusted, revocabile e limitata all'owner autorizzato. Il trasferimento dei dati guest richiede scelta esplicita, consenso dell'account e conferma durevole. Guest locale, isolamento fra owner e journal restano protetti durante retry e arresto.

La #1063 definisce C0–C5 e le prove necessarie prima della prima scrittura sanitaria. Dopo il loro PASS, C6 è la decisione del PO sul solo collaudo ristretto. In C si raccolgono le prove sul percorso reale e sui dispositivi. Per la revoca usare lo scenario GO-2 del [registro di accettazione](https://github.com/gernotfound/logbook/issues/1063#issuecomment-7353479258). Apertura pubblica, cancellazioni, modifiche a Recovery/chiavi, DNS, cron, billing e dismissioni seguono i rispettivi permessi. Entrambe le D1 sono Production. Stress, reset e restore di prova si esercitano in locale/CI con fixture sintetiche.

## Dove conservare le prove

La PR conserva diff, SHA, CI e prove del singolo intervento. Una chat coordina gli aggiornamenti della #1063 quando cambia un risultato, un blocco o una decisione. Le altre chat collegano le prove dalle proprie PR. Prima di salvare, il coordinatore rilegge la versione corrente e conserva gli aggiornamenti concorrenti. Guide e contratti cambiano quando cambia la procedura o un invariante.

| Attività | Fonte |
|---|---|
| Rilascio, readback e rollback | [Verifica CI](../../.agents/rules/ci-verification.md) e [runbook Cloudflare](cloudflare-workers-migration.md) |
| Kinde e posta | [Setup Kinde](kinde-auth-setup.md) |
| Recovery e cancellazione | [Recovery D1](cloudflare-d1-recovery.md), [rollout sui Worker](cf03-recovery-identity-rollout.md) e [CF-06](../../.agents/rules/account-cf06-erasure.md) |
| Quote e capacità | [Fattibilità Free](cf00-free-capacity.md) |
| Provenienza di una prova datata | [Checkpoint Cloudflare](cloudflare-current-state.md) e [registro servizi](external-services-register.md) |
