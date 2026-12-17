# Da fare — TheLogBook

Miglioramenti dell’app emersi in chat. La lista non autorizza modifiche al codice, merge o deploy. I collaudi manuali non sono in questa lista.

## 1. Un solo flusso per gli account

- [ ] Mappare su TST cosa serve ancora al flusso online e cosa appartiene solo a P3: pannello residuo di gestione delle repliche nelle impostazioni, API di registrazione e ritiro, limite di cinque repliche, modalità di test e componenti condivisi. Non classificare un file come obsoleto solo dal nome.
- [ ] Dopo conferma, rimuovere i percorsi esclusivi di P3 e i relativi test; mantenere i componenti ancora usati da accesso, consenso, cifratura, esportazione e recupero. Nessuna modifica a database o migrazioni in questa fase.
- [ ] Mantenere un solo flusso per gli account: dato online come riferimento, una sola sessione attiva e bozze locali cifrate. La modalità ospite resta separata. I formati dei file scaricabili non devono mantenere in vita un secondo flusso di sincronizzazione.
- [ ] Tenere il test dei sei browser finché esiste il vecchio limite. Dopo il ritiro, valutare un test più corto che protegga comunque nuovo accesso, sessione unica, archivio verificato senza registrare repliche e isolamento tra account. Preservare i test di riconnessione, revoca del consenso e recupero.
- [ ] Allineare commenti e documenti alla logica rimasta: descrivere il comportamento attuale e rimuovere i rimandi operativi ai percorsi ritirati.

## 2. Bozze negli editor: verificare la copertura

- [ ] Verificare che tutti gli editor dell’account rispettino la regola già applicata da Codex: una vecchia bozza divergente non genera avvisi né scelte, non sovrascrive il dato online e rimane cifrata. Gli errori e le conferme mancanti di un salvataggio appena richiesto restano visibili.
- [ ] Nelle verifiche automatiche distinguere bozza compatibile (può riaprirsi), bozza divergente (non altera dati o totali e non è scaricabile) e salvataggio corrente fallito o non confermato (va segnalato). Coprire almeno un valore semplice e un dato composto.
- [ ] Simulare la perdita e il ritorno della connessione durante un allenamento: se l’app ha già conservato sul dispositivo le 10 ripetizioni inserite, non perderle né presentarle come salvate online. Alla riconnessione, riprendere la bozza se compatibile; se diverge, lasciare il dato online intatto e tenere la bozza in silenzio.
- [ ] Se restano eccezioni o regole duplicate, correggere solo quei punti. Riutilizzare la regola comune senza riscrivere il salvataggio né appiattire le differenze tra un campo singolo e dati composti, come un allenamento.

## 3. Sorgenti obsoleti: continuare un file alla volta

- [ ] Cercare commenti e messaggi superati, schermate non più raggiungibili e percorsi usati solo da test di funzionalità ritirate. Verificare chi li richiama e quali collaudi automatici li coprono prima di proporre la rimozione; lasciare intatti codice e test che servono ancora.

## 4. Dati scaricabili, nessun ripristino da file

- [ ] Per gli account, mantenere il download dei propri dati, anche dopo la revoca del consenso. L’esportazione è consultabile, non reimportabile.
- [ ] Ritirare il backup ripristinabile del diario e il relativo flusso di caricamento, anteprima e ripristino. Verificare anche che il percorso non resti utilizzabile dal server solo perché sparisce il pulsante.
- [ ] Non offrire sezioni, pulsanti o download per le copie di recupero delle bozze; non includerle nell’esportazione dei dati del diario. Se esiste già un percorso di download dedicato, ritirarlo.
- [ ] Mantenere separati l’esportazione dopo la revoca, la ripresa interna delle bozze compatibili e il ripristino tecnico del servizio. Nessuna decisione in questa voce sulla durata delle bozze divergenti; non cambiare database, migrazioni o modalità ospite.

## 5. Verifica finale della PR

- [ ] A fine intervento, rivedere il diff completo di TST e far passare tutta la CI sul commit finale, inclusi i controlli che leggono documentazione e file di contesto. I test mirati non sostituiscono la suite completa; non serve aspettare la CI dopo ogni piccola modifica.

Non rifare le rimozioni già presenti su TST: schermata di preparazione delle repliche e schermata che chiedeva di liberare una delle cinque registrazioni. La gestione silenziosa già implementata va verificata per copertura, non rifatta.
