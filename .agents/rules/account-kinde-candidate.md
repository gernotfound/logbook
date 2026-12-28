# Integrazione account Kinde — guida corrente

**Ambito:** client React e passaggi tra ospite locale e account pubblico P4. Leggere solo il contratto relativo al task. I nomi `candidate` nel codice non indicano lo stato del rilascio. La [guida operativa](../../docs/operations/current-guide.md) distingue prove live, autorizzazioni e collaudo.

| Per il lavoro su | Fonte normativa |
| --- | --- |
| Accesso, OAuth, email, sessione, CSRF e logout | [Ciclo account](account-lifecycle.md), [Auth e sessioni private](../../cloudflare/api/auth-session-candidate.md) |
| Account P4, scritture, ripresa, trasferimento ospite | [Contratto P4](account-online-sync.md) |
| Vault, chiavi, timer, bozze e aggiornamenti PWA | [Archivio e cifratura](secure-storage.md), [Bozze e stato device](device-drafts.md) |
| Consenso, diritti, revoca e cancellazione account | [Consenso salute](health-consent.md), [Confine Cloudflare](health-cloudflare-candidate.md), [CF-06](account-cf06-erasure.md) |
| Home, schermate e navigazione | [Design system](design-system.md) |

## Invarianti di integrazione

- **Identità ≠ accesso.** `src/main.tsx` monta i provider ospite e Kinde. UID persistito, sola presenza Kinde, stato guest o binding API non abilitano il diario. Per il fitness verificare sessione, owner, consenso, Recovery e archivio; invalidare azioni o risultati legati a una sessione obsoleta. Non mostrare dati prima che l’archivio sia pronto.
- **Sessione al ritorno in primo piano.** `useKindeAccountSession` controlla il testimone CSRF e riconcilia la sessione dopo cambio cookie o foreground. Se la sessione appare invariata, la vista può restare durante la rivalidazione; scartarla se la prova fallisce. Da utente uscito, con lo stesso cookie e senza un'uscita da completare, focus e ritorno della rete non ripetono la verifica: sostituirebbero la schermata di accesso mentre la si preme, perdendo la prima pressione. Le schermate che attendono una scelta sul consenso (prima accettazione, nuovi testi, riaccettazione dopo la cancellazione) si riverificano senza essere sostituite: le spunte restano solo se cookie, owner, epoca, revisione e stato sono gli stessi; altrimenti si riparte da caselle vuote. Azioni e risposte della vecchia sessione non valgono per la nuova.
- **Consenso prima del diario.** Per un owner noto, `POST /v1/consent/status` rilegge l’accesso fitness con il CSRF della sessione corrente. Non riusare questa prova come autorizzazione al login, alla creazione del vault o alla cancellazione: i rispettivi passaggi verificano i propri gate.
- **Home.** Nel percorso fitness, l’apertura automatica usa lo stesso `realm.open()` dell’azione manuale dopo i gate, online e in primo piano. Non aggirare trasferimento ospite o preparazione obbligatoria di una nuova generazione. Preservare la UI approvata; separare dati e writer di ospite e account.
- **Trasferimento ospite.** Solo verso una nuova registrazione legata all’intento originale, mai al semplice login. Proteggere copia ospite ed escrow. Per dati trasferiti: ricevuta autentica e rilettura verificata; per ospite vuoto: prova del vuoto, senza ricevuta fittizia. Stato incompleto, divergenza o perdita della risposta non autorizzano reinvio fra sessioni né purge. Dopo receipt, rilettura verificata e sorgente ancora quella trasferita, ritirare soltanto quella copia ospite; escrow e prove account restano. Dettagli nel contratto P4.
- **Scritture e revoca.** Il server P4 è autorevole. Applicare guard e limiti della singola route; un timeout o un 429 non è una ricevuta. Bozze e conflitti seguono il [contratto P4](account-online-sync.md). Revoca salute, esportazione diritti e cancellazione account sono percorsi distinti: seguire i contratti specialistici.
- **Prove.** Usare browser e fixture isolati per ingresso, trasferimento, reingresso e bozze. CI o test sintetici non attestano un login reale, Safari su iPhone o un’operazione Production.
