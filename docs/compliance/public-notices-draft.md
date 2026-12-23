# TheLogBook — consenso e adempimenti redazionali residui

> Documento interno, revisione professionale non attestata. I testi definitivi di Privacy e Termini sono direttamente nei file delle informative: [Privacy HTML](../../public/privacy.html) e [Privacy React](../../src/pages/PrivacyPolicy.tsx), [Termini HTML](../../public/terms.html) e [Termini React](../../src/pages/TermsAndConditions.tsx). Non duplicarli qui. Le due rappresentazioni di ciascun documento devono essere equivalenti. I gate per gli utenti reali restano in [riconciliazione](public-notice-runtime-reconciliation.md). Il presente file conserva soltanto le formule e le verifiche che non appartengono direttamente alle due informative.

## Formule di consenso e testi collegati

**Verifica aperta C-01:** validare libertà, specificità, informazione e separazione delle dichiarazioni; verificare disponibilità dei percorsi di revoca/diritti e coordinare versioni e accettazioni. Le formule non sono un ordine di modificare il codice.

### Dichiarazioni e consenso

- Dichiaro di avere almeno 18 anni.
- Ho letto l'Informativa sulla privacy e accetto i Termini e condizioni.
- Acconsento esplicitamente al trattamento dei miei dati relativi alla salute, inclusi quelli che possono emergere da allenamenti, alimentazione, misurazioni e annotazioni, per le funzioni del diario descritte nell'Informativa sulla privacy.

Il consenso è necessario per usare le funzioni fitness. Puoi revocarlo in qualsiasi momento da Impostazioni → Privacy: la revoca sospende il diario e avvia la cancellazione dei dati fitness locali in modalità ospite. Per gli account la cancellazione dei dati fitness e delle chiavi cloud è avviata quando la revoca viene comunicata al server; l'identità di accesso non viene eliminata dalla sola revoca. L'esportazione prima della revoca è facoltativa.

Prima di continuare, leggi i documenti e conferma separatamente la maggiore età, l'accettazione dei Termini e il consenso per i dati relativi alla salute.

### Informazioni presso la revoca del consenso

- Ospite: Esportazione facoltativa prima della revoca; la revoca avvia la cancellazione dei dati ospite dal dispositivo.
- Account: Esportazione facoltativa prima della revoca; quando comunicata al server, la revoca avvia la cancellazione dei dati fitness senza eliminare l'account.

### Informazioni presso l'esportazione

- Account: Con un account, le funzioni del diario richiedono una connessione a Internet. I dati confermati sono conservati in forma cifrata sul server. Non sono necessarie esportazioni periodiche per il normale utilizzo. Le modifiche non ancora confermate possono esistere soltanto sul dispositivo e non sono recuperabili se questo perde tutte le copie prima del salvataggio sul server.
- Backup JSON: Il Backup JSON è facoltativo e consente di conservare o trasferire una copia personale dei dati disponibili nella modalità in uso. Verifica che il file contenga i dati che desideri conservare.
- CSV: Crea file tabellari dai dati attualmente caricati su questo dispositivo. Il CSV è pensato per analisi in un foglio di calcolo e non sostituisce un backup JSON ripristinabile.
- Avvertenza: I file JSON/CSV esportati sono leggibili in chiaro e possono contenere dati relativi alla salute. Conservali in un luogo protetto.

**Verifica aperta C-02:** verificare sul prodotto definitivo che questi testi corrispondano alla funzione offerta, distinguendo backup ripristinabile, esportazione per diritti e recupero; non fissare logiche tecniche in questo documento.

## Chiusura redazionale

**Verifica aperta L-01:** revisione giuridica competente: revisore, data, versione, esito motivato, condizioni residue.

**Verifica aperta L-03 (PO 23/12/2026):** la data «In vigore dal» delle due informative è un segnaposto; fissarla prima dell'apertura agli utenti, nelle quattro rappresentazioni HTML/React.

**Verifica aperta L-02:** approvazione del titolare, data, versioni, evidenza di corrispondenza al prodotto definitivo e GO di pubblicazione definitiva secondo la scheda di riconciliazione; non è richiesta una firma separata per il presente documento interno.

