# Da fare — TheLogBook

Miglioramenti dell’app emersi in chat. La lista non autorizza modifiche al codice, merge o deploy. I collaudi manuali non sono in questa lista.

## 1. Un solo flusso per gli account

- [ ] Mappare su TST cosa serve ancora al flusso online e cosa appartiene solo a P3: pannello residuo di gestione delle repliche nelle impostazioni, API di registrazione e ritiro, limite di cinque repliche, modalità di test e componenti condivisi. Non classificare un file come obsoleto solo dal nome.
- [x] Dopo conferma, rimuovere i percorsi esclusivi di P3 e i relativi test; mantenere i componenti ancora usati da accesso, consenso, cifratura, esportazione e recupero. Nessuna modifica a database o migrazioni in questa fase.
- [ ] Mantenere un solo flusso per gli account: dato online come riferimento, una sola sessione attiva e bozze locali cifrate. La modalità ospite resta separata. I formati dei file scaricabili non devono mantenere in vita un secondo flusso di sincronizzazione.
- [ ] Tenere il test dei sei browser finché esiste il vecchio limite. Dopo il ritiro, valutare un test più corto che protegga comunque nuovo accesso, sessione unica, archivio verificato senza registrare repliche e isolamento tra account. Preservare i test di riconnessione, revoca del consenso e recupero.
- [x] Allineare commenti e documenti alla logica rimasta: descrivere il comportamento attuale e rimuovere i rimandi operativi ai percorsi ritirati.

## 2. Bozze negli editor: verificare la copertura

- [x] Applicare la stessa regola a tutti gli editor dell’account: quando il confronto conferma che il dato online è cambiato rispetto alla base della vecchia bozza, vince il server. Scartare la vecchia bozza in conflitto senza avvisi, scelta, esportazione o riscrittura del dato online. Non scartare perché la verifica è fallita, la rete manca o l’esito di un salvataggio è ancora incerto. Gli errori e le conferme mancanti di un salvataggio appena richiesto restano visibili.
- [x] Nelle verifiche automatiche distinguere bozza compatibile (può riaprirsi), vecchia bozza in conflitto confermato (si scarta senza alterare dati o totali) e salvataggio corrente fallito o non confermato (va segnalato). Coprire almeno un valore semplice e un dato composto. Aggiornare in particolare il test automatico delle porzioni: oggi verifica che la bozza in conflitto resti cifrata; deve invece verificare che venga rimossa dopo un conflitto confermato, senza invii o sovrascritture.
- [x] Simulare la perdita e il ritorno della connessione durante un allenamento: se l’app ha già conservato sul dispositivo le 10 ripetizioni inserite, non perderle né presentarle come salvate online. Alla riconnessione, riprendere la bozza se compatibile; se la base risulta cambiata, lasciare il dato online intatto e scartare la vecchia bozza in conflitto.
- [x] Nei moduli con più campi o voci, scartare solo la parte per cui il conflitto è confermato; una pulizia tardiva non deve cancellare modifiche compatibili, input più recenti o salvataggi ancora in verifica. Coprire il caso con un test automatico.
- [ ] Cambio di dispositivo: se l’utente chiede di salvare e il server non conferma, mostra subito «Salvataggio online non confermato»; non indicare successo. Se la nuova sessione sostituisce quella precedente, alla prima verifica certa scartare sul vecchio dispositivo la bozza non caricata di quella sessione, anche se il valore online non è cambiato. Non importarla, non inviarla e non mostrare un secondo avviso sulla vecchia bozza. Se cade solo la rete e la sessione non è stata sostituita, mantenere la ripresa della bozza compatibile.
- [ ] Verificare anche la risposta persa: se il server salva ma la conferma non arriva, l’esito iniziale è «non confermato», non «fallito». Alla riconnessione o al cambio di dispositivo, verificare il tentativo prima di trattare la bozza come non caricata; se il salvataggio è presente, mostrarlo senza rispedirlo o duplicarlo.
- [ ] Rimuovere «Recupera modifiche interrotte» dalle Impostazioni, insieme al confronto dei valori e al ripristino manuale. Mantenere la verifica automatica che controlla se il server aveva già salvato, per evitare doppioni.
- [ ] Se restano eccezioni o regole duplicate, correggere solo quei punti. Riutilizzare la regola comune senza riscrivere il salvataggio né appiattire le differenze tra un campo singolo e dati composti, come un allenamento.

## 3. Sorgenti obsoleti: continuare un file alla volta

- [ ] Cercare commenti e messaggi superati, schermate non più raggiungibili e percorsi usati solo da test di funzionalità ritirate. Verificare chi li richiama e quali collaudi automatici li coprono prima di proporre la rimozione; lasciare intatti codice e test che servono ancora.

- [ ] Rimuovere la vecchia schermata di recupero della migrazione Firebase, non collegata all’app pubblica, e i test che verificano solo quella schermata. Lasciare intatti il passaggio da ospite a Kinde e il blocco del diario se l’accesso non è verificato. Non è un ritiro generale di Firebase.

## 4. Dati scaricabili, nessun ripristino da file

- [ ] Per gli account, mantenere il download dei propri dati, anche dopo la revoca del consenso. L’esportazione è consultabile, non reimportabile.
- [ ] Ritirare il backup ripristinabile del diario e il relativo flusso di caricamento, anteprima e ripristino. Verificare anche che il percorso non resti utilizzabile dal server solo perché sparisce il pulsante.
- [ ] Non offrire sezioni, pulsanti o download per le copie di recupero delle bozze; non includerle nell’esportazione dei dati del diario. Nelle impostazioni dell’account esiste già «Scarica copia di recupero»: rimuovere quel percorso e verificare che il normale export, anche dopo la revoca, contenga solo i dati del diario.
- [ ] Aggiornare i messaggi che rimandano alla copia di recupero, per esempio nei Passi. Per un’azione corrente dire solo cosa è riuscito, fallito o non confermato, senza rimandare a una funzione rimossa.
- [ ] Mantenere separati l’esportazione dopo la revoca, la ripresa interna delle bozze compatibili e il ripristino tecnico del servizio. Non cambiare database, migrazioni o modalità ospite.

## 5. Creazione account da ospite

- [ ] Se la creazione dell’account non va a buon fine, non attivare il diario online e riportare l’utente alla modalità ospite con tutti i dati intatti. Mostrare solo «Non è stato possibile creare l’account. Puoi riprovare» e lasciare disponibile «Crea un account», senza dettagli tecnici.
- [ ] Se l’esito di Kinde è incerto, verificare dietro le quinte se l’identità esiste già prima di riprovare. Non creare duplicati né trasferire dati parziali.
- [ ] Dopo il consenso, usare un solo pulsante: «Passa all’account e porta con te i tuoi dati». Eliminare i pulsanti tecnici intermedi, non le verifiche; consenso separato. Mostrare soltanto le fasi effettive, senza percentuali stimate. Mostrare «Trasferimento completato» solo quando il server ha confermato il salvataggio e l’app ha verificato i dati.
- [ ] Conservare il diario ospite sul dispositivo finché il trasferimento non è confermato dal server e verificato per intero. Se fallisce o resta incerto, non cancellare nulla e consentire di riprovare. Se riesce, eliminare solo la vecchia copia dei dati già trasferiti, senza toccare la modalità ospite né eventuali dati locali più recenti.

## 6. Verifica finale della PR

- [ ] A fine intervento, rivedere il diff completo di TST e far passare tutta la CI sul commit finale, inclusi i controlli che leggono documentazione e file di contesto. I test mirati non sostituiscono la suite completa; non serve aspettare la CI dopo ogni piccola modifica.

Non rifare le rimozioni già presenti su TST: schermata di preparazione delle repliche e schermata che chiedeva di liberare una delle cinque registrazioni. Riutilizzare la gestione silenziosa già implementata, aggiornando la decisione sulle vecchie bozze in conflitto: scartarle anziché conservarle.
