# Mappa dell'app

**Stato:** attiva, voluta dal product owner (PO, Gerardo) il 24/12/2026. **Scopo:** dire quali pagine e funzioni ha TheLogBook, perché nessuno ne aggiunga o ne tolga di propria iniziativa.
**Limiti:** elenco ricavato dalla lettura del codice, non da un collaudo sul telefono. Descrive le funzioni, non l'aspetto grafico né il funzionamento tecnico, che restano nei [contratti](../../AGENTS.md#mappa-dei-contratti).

## Regola

- **MUST:** aggiungere, togliere o cambiare in modo sostanziale una funzione richiede prima il sì esplicito del PO. Il sì già contenuto nella sua richiesta basta.
- **MUST:** dopo il sì, aggiornare questa mappa nella stessa PR.
- Correzioni di errori, prestazioni, test e aspetto grafico non richiedono un sì in base a questa mappa, se le funzioni restano le stesse.
- Se il codice e la mappa non coincidono, segnalarlo al PO: la differenza non autorizza a cancellare o ricostruire nulla.
- Una funzione trovata nel codice ma assente qui non è per questo voluta. Una funzione utile ma assente si propone, non si realizza.

## Tutta l'app

- **Serve a:** tenere un diario personale di allenamento, alimentazione e misure del corpo.
- **Quattro pagine principali:** Home, Allenamento, Nutrizione, Dati. Le Impostazioni si aprono dalla Home.
- **Inserimenti e modifiche:** con l'account ogni modulo si abbandona con «Annulla»; se l'app si chiude a metà, si può riprendere da dove si era (PO 28/12/2026). Se quella copia non si legge più, l'app lo dice e propone di eliminarla. «Annulla», «Chiudi» e la X chiedono conferma se si è scritto qualcosa, anche da ospite.
- **Eliminazioni:** togliere qualcosa già inserito, anche con una X (un dolore, un pasto, un muscolo, una scheda dal ciclo), chiede sempre conferma (PO 28/12/2026).
- **Due modi d'uso, con le stesse pagine:** ospite (funziona anche senza rete, dati solo sul dispositivo) e account (dati cifrati online; senza rete funziona solo la sessione di allenamento).
- **Funziona da sé:** ricaricando si resta nella pagina e nella scheda in cui si era.
- **Non deve:**
  - mostrare conflitti, chiedere quale valore tenere o far scaricare file di recupero: nell'account i dati diversi si uniscono e sullo stesso dato vince l'ultimo valore scritto;
  - dire «salvato» prima della conferma. Nell'account, se la rete manca o il salvataggio fallisce, lo dice, riprova da sola e, se il salvataggio non riesce, offre «Riprova»;
  - dare indicazioni mediche, mostrare pubblicità o tracciare il comportamento.

## Accesso

- **Serve a:** entrare nel diario.
- **Si può:**
  - continuare senza account, come ospite;
  - registrarsi con email o Google: serve un codice invito, solo alla creazione dell'account;
  - accedere a un account esistente, senza codice invito;
  - passare da ospite a un nuovo account portando con sé i dati;
  - riprendere un trasferimento interrotto accedendo di nuovo dallo stesso dispositivo (PO 28/12/2026);
  - riaprire un diario ospite rimasto sul dispositivo e non più collegato, dalla schermata iniziale («Continua senza account») o dall'account («Riapri il diario senza account», PO 28/12/2026);
  - uscire dall'account o dalla modalità ospite;
  - leggere Privacy e Termini, dichiarare di avere almeno 18 anni e dare il consenso sui dati di salute; quando i testi cambiano in modo sostanziale la stessa schermata riappare con quelli nuovi: chi conferma continua con tutti i suoi dati, chi non conferma può revocare.
- **Schermata iniziale:** «Accedi al tuo account» porta subito all'accesso; «Crea un account» apre il passo con codice invito e dichiarazione dei 18 anni, da cui si può tornare indietro. Non ci sono schede da scegliere prima (PO 28/12/2026).
- **Non deve:** chiedere il codice invito a chi ha già un account; trasferire i dati dell'ospite in un account già esistente; aprire il diario senza consenso.

## Home

- **Serve a:** vedere la situazione di oggi e l'andamento.
- **Si può vedere:**
  - giorni consecutivi di allenamento («Streak») e numero totale di sessioni;
  - calorie e macro di oggi rispetto all'obiettivo;
  - ultimo peso, media settimanale e massa grassa;
  - sulla figura del corpo, i muscoli allenati di recente e quelli doloranti;
  - grafici di volume settimanale, volume rispetto alle calorie e peso;
  - andamento di energia, stress, motivazione e recupero («Andamento readiness»).
- **Si può fare:** iniziare o riprendere l'allenamento, aprire lo storico se quello di oggi è concluso, aprire il diario dei pasti, segnare o togliere i dolori muscolari, cambiare il periodo dei grafici, aprire le Impostazioni.
- **Non deve:** riunire energia, stress, motivazione e recupero in un punteggio unico; inventare il peso dei giorni non registrati; scrivere sotto la figura l'elenco dei muscoli evidenziati (PO 28/12/2026: resta solo per i lettori di schermo).

## Allenamento

### Sessione

- **Serve a:** scegliere, svolgere e concludere un allenamento.
- **Prima, si può:**
  - avviare la scheda suggerita dal ciclo attivo, un'altra scheda del ciclo o una qualsiasi dell'archivio, con la durata stimata quando ci sono sedute precedenti;
  - iniziare un allenamento libero;
  - compilare o saltare il check-in «Come arrivi oggi?».
- **Durante, si può:**
  - registrare serie con chili e ripetizioni, a tempo o cardio (durata, distanza, velocità, inclinazione, kcal);
  - indicare le ripetizioni rimaste (RIR) e usare dropset, rest-pause, cluster, rep-match, diminishing set e isometria; per toglierli serve una conferma;
  - aggiungere, togliere e spostare esercizi;
  - vedere le ultime due volte dello stesso esercizio e la nota lasciata la volta precedente;
  - scrivere note sull'attrezzo (restano sull'esercizio) e promemoria per la prossima volta;
  - usare il cronometro di recupero, con i centesimi di secondo, vedere la durata totale e usare il metronomo;
  - eliminare la sessione in corso.
- **Alla fine, si può:** valutare umore, pump, stanchezza, acqua e dolori; vedere il report con record e confronti; salvare come scheda un allenamento libero.
- **Funziona da sé:** lo schermo resta acceso dall'inizio della sessione fino a quando la si salva o la si elimina, anche nelle altre pagine dell'app, dove il dispositivo lo permette (PO 28/12/2026); una sessione in corso si ritrova alla riapertura, con i dati già inseriti; tutta la sessione, dall'inizio alla fine, funziona senza rete anche con l'account, senza avvisi: la rete mancante è segnalata solo se si apre un'altra pagina o se il salvataggio finale non riesce. Con l'account si salva online una volta sola, alla fine: se manca la rete l'allenamento resta sul dispositivo, è indicato come «non ancora salvato online» e parte da solo quando la rete torna.
- **Accesso da un altro dispositivo:** il nuovo accesso governa il diario. Quando il dispositivo precedente rileva la sostituzione, elimina la propria copia dell’allenamento e del timer. Lo storico già salvato online resta disponibile.
- **Non deve:** obbligare a seguire la scheda suggerita o a compilare il check-in; confrontare come equivalenti prestazioni con standard tecnici diversi; elencare durante la seduta i muscoli di ogni esercizio (PO 28/12/2026).

### Pianificazione

- **Serve a:** organizzare le schede in cicli.
- **Si può:** creare, modificare, duplicare ed eliminare cicli; attivarne o disattivarne uno; scegliere date, durata, sedute a settimana e ordine delle schede; indicare obiettivo, muscoli prioritari e note; vedere avanzamento, mappa muscolare e serie settimanali.
- **Non deve:** assegnare giorni fissi o rendere obbligatorie le sedute; cambiare da sola schede, serie o frequenza in base all'obiettivo; scrivere sotto la mappa muscolare l'elenco dei muscoli (PO 29/12/2026: resta solo per i lettori di schermo).

### Schede

- **Serve a:** preparare gli allenamenti.
- **Si può:** creare, cercare, modificare, duplicare ed eliminare schede; aggiungere e ordinare esercizi; impostare serie, ripetizioni, tecnica e recupero; indicare per ogni esercizio ruolo, cosa migliorare ed esecuzione da mantenere.
- **Non deve:** cambiare da sola carichi o serie in base a ruolo e obiettivo dell'esercizio; scrivere sotto la figura, mentre si modifica una scheda, l'elenco dei muscoli (PO 29/12/2026: resta solo per i lettori di schermo).

### Esercizi

- **Serve a:** gestire la propria libreria di esercizi.
- **Si può:** creare, cercare, modificare ed eliminare esercizi; indicare muscoli primari e secondari, note, tipo (peso e ripetizioni, tempo, cardio), corpo libero e peso dell'attrezzo.

### Storico

- **Serve a:** rivedere gli allenamenti conclusi.
- **Si può:** scorrere il calendario, vedere il riepilogo del mese, aprire il report, modificare o eliminare un allenamento. Con l'account si può riprendere una modifica lasciata a metà.

## Nutrizione

### Pasti

- **Serve a:** registrare cosa si mangia in un giorno.
- **Si può:** cambiare giorno; indicare se è ON (allenamento), OFF o non specificato (tasto «Altro»); cercare un alimento e aggiungerlo a Colazione, Pranzo, Cena o Spuntini; creare un alimento (le calorie si calcolano dai macro e si possono sovrascrivere); cambiare quantità o pasto; rimuovere; vedere calorie e macro rispetto all'obiettivo e gli integratori assunti.

### Pianificazione

- **Serve a:** fissare gli obiettivi di calorie e macro.
- **Si può:** scegliere i giorni ON a settimana, i grammi per kg di proteine, carboidrati e grassi, la variazione nei giorni ON e le note; confrontare la media impostata con le calorie di mantenimento stimate (TDEE).
- **Oggi funziona così:** il TDEE si calcola da peso e calorie registrati. Se i dati recenti non bastano (meno di 7 giornate valide) mostra 2500 kcal.

### Alimenti

- **Serve a:** gestire i propri alimenti.
- **Si può:** creare, cercare, modificare, duplicare ed eliminare alimenti, con valori per grammi, millilitri o pezzo; aggiungerli direttamente a un pasto.

### Integratori

- **Serve a:** seguire le assunzioni del giorno.
- **Si può:** creare, modificare, duplicare ed eliminare integratori; indicare dose singola e obiettivo giornaliero; registrare e togliere assunzioni.

### Storico

- **Serve a:** rivedere i giorni registrati, dal più recente.
- **Si può:** vedere calorie e macro di ogni giorno e aprire quel giorno in Pasti.

## Dati

### Misurazioni

- **Serve a:** registrare e vedere le misure del corpo di un giorno.
- **Si può:** vedere peso e altre misure già registrate nel giorno scelto; inserire, correggere ed eliminare peso (da 20 a 500 kg), orario e circonferenze (da 5 a 300 cm); indicare la massa grassa scrivendola a mano (da 2 a 75%, per esempio quella della bilancia) oppure calcolandola con il metodo US Navy (PO 28/12/2026).
- **Non deve:** rendere obbligatoria la massa grassa o presentare la stima come una misura esatta.

### Sonno

- **Serve a:** registrare e vedere il riposo della notte.
- **Si può:** vedere i valori già registrati nella notte scelta; inserire le ore totali e, se si vuole, sonno profondo, leggero, REM e tempo sveglio.

### Attività

- **Serve a:** registrare passi e cardio svolto fuori dagli allenamenti.
- **Si può:** inserire a mano i passi; aggiungere, modificare ed eliminare sessioni cardio con tipo, durata, intensità e dettagli facoltativi; vedere il riepilogo della settimana e il confronto con gli allenamenti su 8 settimane.
- **Non deve:** stimare le calorie consumate, dare prescrizioni o unire passi, cardio e allenamento in un punteggio di fatica.

### Biometria

- **Serve a:** conservare i dati del profilo usati nei calcoli.
- **Si può:** indicare data di nascita, altezza (da 50 a 250 cm) e sesso.

### Storico

- **Serve a:** rivedere misure e sonno nel tempo.
- **Si può:** scorrere il calendario, vedere le medie del mese, aprire il dettaglio di un giorno, modificare o eliminare una misurazione.

## Impostazioni

### Account e accesso

- **Con l'account si può:** uscire, eliminare definitivamente l'account e controllare lo stato della richiesta. Per chiudere il diario si usa «Esci»: il tasto separato è stato tolto (PO 28/12/2026).
- **Uscendo:** i dati dell'account e la chiave che li apre si eliminano dal dispositivo; online restano. Se c'è qualcosa di non ancora salvato online, l'app avvisa prima. Una sessione scaduta non elimina nulla.
- **Come ospite si può:** passare a un account ed eliminare i dati dal dispositivo.
- **Funziona da sé:** un account senza attività per 12 mesi può essere eliminato, senza email di avviso. Non vale per l'ospite.

### Applicazione

- **Si può:** installare l'app; cercare aggiornamenti; vedere spazio occupato e stato della memoria del dispositivo.
- **Dove il telefono le supporta:** scorciatoie dall'icona verso Allenamento e Nutrizione.
- **Non deve:** ricaricare l'app per un aggiornamento mettendo a rischio dati non salvati.

### Dati e backup

- **Si può:** condividere esercizi, schede e cicli scelti con un file e importare quelli ricevuti; scaricare una copia personale in JSON; esportare in CSV per un foglio di calcolo.
- **Non deve:** ripristinare il diario da un file (la copia personale serve solo da consultare); mettere storico o alimentazione nel file da condividere; richiedere copie periodiche.

### Privacy

- **Si può:** leggere Privacy e Termini; revocare il consenso sui dati di salute, esportandoli prima se si vuole. La revoca sospende il diario e avvia la cancellazione dei dati di salute, non quella dell'account.
- **Non deve:** ostacolare la revoca o legarla all'accettazione di nuovi documenti.

## Presenti nel codice ma non utilizzabili

Non sono funzioni attive. Non completarle né toglierle senza il sì del PO.

- Catalogo comune di alimenti ed esercizi, con «Ripristina originale»: è vuoto e rimandato a un progetto futuro.
- Calorie di mantenimento impostate a mano: il calcolo le prevede, ma manca il campo per inserirle.
