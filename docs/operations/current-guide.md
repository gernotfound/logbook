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
**Candidato v2.902.0 non montato:** una preparazione
atomica `guestKindeHandoff` è memorizzata nel vault guest
AEAD solo dopo doppia verifica HTTP account+consenso Kinde e
witness OAuth. Il record è rileggibile dopo reload se resta
attiva la medesima generazione guest; digest dell'intero envelope e revisione rilevano
modifiche, e un annullamento esplicito ritira solo il marker.
La revoca locale del consenso salute guest sospende il passaggio e preserva le copie cifrate.
**Nuovo step v2.902.0 ancora candidato:** dopo il marker guest,
uno snapshot senza consenso guest viene sigillato sotto la chiave
del vault Kinde, separata da quella guest. L'account può
**osservare** la copia cifrata dopo un cambio di modalità e
riapertura del proprio vault con consenso autonomo verificato.
Sono coperti dalla stessa politica di recupero e cancellazione
anche i ciphertext escrow, senza dati salute in chiaro sul server.
Il ritiro della preparazione segue l'ordine: copia cifrata account
con sessione Kinde valida → verifica dell'eliminazione IDB →
marker guest; nessuna delle due azioni elimina i dati business guest.
**Non è stato attivato il cutover automatico:** manca il commit
business+journal account con checkpoint/ACK autentico D1, scelta
dei conflitti e cleanup guest dopo prova server. Nessun path Production viene aperto.
Il flusso completo richiede ancora consenso account autonomo, merge
causale, journal owner-scoped e ACK reale; fitness pubblico NO-GO.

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
