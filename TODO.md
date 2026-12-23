# TheLogBook · Rinnovo grafico e manutenzione degli stili

**Obiettivo** — Rinnova l’intera interfaccia della PWA `gernotfound/logbook` in stile terminale, solo scuro. Semplifica la manutenzione degli stili mentre preservi pagine, dati, comportamenti e manichino originale. Consegna un ramo verificabile con prove e anteprime. Esegui il lavoro, le verifiche e le correzioni fino ai criteri di chiusura.

**Base dello studio** — [TheLogBook 3.0.0 · 11a7cb3](https://github.com/gernotfound/logbook/tree/11a7cb3d9eb7bfbd86b0938c2339386666d77fb5), 20 dicembre 2026. Le misure e le simulazioni descrivono quella revisione. Ricontrollale se la base cambia. Il piano contiene le specifiche necessarie anche senza il prototipo HTML, i PDF o la conversazione originale.

## Avvio in Codex

Apri il ramo `redesign/terminal-ui` e usa il seguente comando solo quando vuoi iniziare l’implementazione.

```text
/goal Leggi TODO.md dalla radice di redesign/terminal-ui ed esegui le fasi 0–6 di TheLogBook. Consegna il rinnovo grafico e il riordino degli stili con i criteri di chiusura della sezione 4 e le prove della sezione 6. Procedi tra le fasi senza attendere conferme ordinarie. Solo commit locali sul ramo dedicato. Nessun push, merge o deploy. Resoconto in italiano.
```

**Ordine di lettura** — [Mandato](#1-perimetro-e-autonomia) · [Specifiche](#2-specifica-visiva-da-applicare) · [Fasi](#3-sequenza-di-lavoro) · [Chiusura](#4-quando-terminare-il-goal) · [Misure](#5-misure-e-motivazioni) · [Verifiche](#6-matrice-di-verifica) · [Fonti](#7-percorsi-e-test-di-riferimento).

L’inserimento del file su GitHub documenta il lavoro da fare. Le caselle riguardano la futura implementazione. Il loro stato iniziale è aperto, anche dove lo studio ha già prodotto una simulazione.

## 1. Perimetro e autonomia

- Il mandato, quando avviato dal proprietario, comprende l’implementazione dell’aspetto terminale, il riordino del CSS, i relativi test e l’aggiornamento mirato delle indicazioni di design. L’unica variazione funzionale prevista è ritirare il selettore del tema e usare sempre il tema scuro. Questa decisione sostituisce le precedenti indicazioni grafiche incompatibili sulla grafica pre-migrazione e sulle tre modalità di aspetto. Restano valide le altre garanzie.
- Lavora in un worktree isolato riprendendo il ramo `redesign/terminal-ui` che contiene questo piano. Se il checkout iniziale è su `main`, individua e leggi `origin/redesign/terminal-ui:TODO.md` prima di iniziare. Non ricreare il ramo da zero. Verifica prima origine, SHA di main, stato locale, rami e PR esistenti. Se esiste già lavoro pertinente, confrontalo e prosegui senza sovrascriverlo. Conserva modifiche altrui. Se il ramo omonimo è estraneo, usa un nome distinto.
- Limita il lavoro al ramo. Crea commit locali piccoli e reversibili. Il comando sopra autorizza modifiche locali. Il commit del piano su GitHub e l’eventuale PR documentale non autorizzano ulteriori push. Se il proprietario autorizza esplicitamente il lavoro remoto, usa solo il ramo dedicato e riutilizza la PR in bozza pertinente, senza duplicarla. In ogni caso sono esclusi merge, auto-merge, modifiche dirette a main, deploy, operazioni Cloudflare e prove su dati reali.
- Non modificare calcoli, struttura dati, API, database, archivi locali, autenticazione, sincronizzazione, cifratura, consenso, gestione delle bozze, logica del timer, aggiornamenti PWA, backup, testi legali o procedure di recupero. Ospite e account devono condividere l’aspetto delle funzioni equivalenti e conservare controller, permessi e scritture separati.
- Usa React, TypeScript, CSS nativo, Lucide e Chart.js già presenti. Evita framework aggiuntivi, font remoti, librerie di componenti, doppie versioni dell’interfaccia e riscritture delle pagine. Mantieni il caricamento separato delle sezioni e il funzionamento offline.
- Procedi autonomamente tra le fasi. A ogni tappa annota in chat commit, controlli superati, differenze e prossima azione. Non attendere conferme ordinarie. Se un controllo fallisce, riproduci, correggi e ripeti. Se una dipendenza esterna manca, completa le attività indipendenti e segnala con precisione il limite. Non aggirare test, regole di sicurezza o permessi.
- Conserva questo `TODO.md`, richiesto espressamente dal proprietario, come unica copia del piano nel repository. Lascia fuori dal repository i registri temporanei, le catture e gli inventari. Per le regole permanenti aggiorna i documenti canonici pertinenti. Segna le attività concluse solo dopo averne verificato l’esito. Per le prove sull’ultimo SHA registra lo stato in chat, evitando un nuovo commit solo per spuntare le caselle dopo la validazione. Dopo un’interruzione, rileggi lo stato Git e riprendi dalla prima condizione ancora da soddisfare.

## 2. Specifica visiva da applicare

| Ruolo | Valori e comportamento |
| --- | --- |
| Fondo e pannelli | Fondo `#000000`, schede `#050505`, superfici interne `#0B0B0B`, pressione `#171717`. Bordi sottili, angoli retti, niente gradienti, vetro, bagliori o ombre decorative. |
| Testi e linee | Testo principale `#F5F5F5`, secondario `#B7B7B7`, metadati `#929292`. Separatore decorativo `#303030`, bordo necessario a riconoscere un campo `#777777`. |
| Azione e selezione | Azione principale a contorno bianco. Scelta attiva bianca con testo nero. Focus bianco visibile di 2 px con spazio di separazione scuro. Conserva nome, icona e stato accessibile. |
| Caratteri e spazi | Monospaziato locale di sistema con fallback e numeri tabellari. Corpo 15 px, controlli 16, titoli di sezione 18, pagina circa 22, etichette 12–14. Usa rem, salvo eccezioni iOS. Ritmo base 4, 8, 12, 16 e 24 px. Maiuscole solo per etichette brevi, sigle e marchio dove previsto. |
| Grafici | Serie singola bianca. Nel grafico misto usa barre `#666666` e linea `#A9D8FF`. Mantieni leggibili punti, assi, tooltip e legenda. Non usare il grigio delle barre per piccoli testi. |
| Messaggi | Attenzione `#FACC15`, conferma `#59DF9B`, errore `#FF8392`. Conserva testo e simboli. Non scambiare salvataggio locale e conferma remota. |
| Manichino | Base `#222222`, contorno `#828282`, separazione delle zone personalizzate `#050505`. Recupero recente `#FFE393`, dolore `#E84362`. Negli esercizi usa `#B5F5FF` per i primari e `#9C69EF` per i secondari. |

Applica queste scelte alla PWA reale. Mantieni anelli, grafici, icone, mascotte e spinner nelle forme originali. Se un abbinamento non supera i controlli di contrasto, correggi il valore nel ruolo interessato e documenta la variazione. I colori sono valori iniziali del tema, da definire in un solo punto per ruolo.

### Composizione della Home e scelte del prototipo

- Usa il carattere monospaziato fin dall’avvio. Prova lo stack locale `"IBM Plex Mono", "SFMono-Regular", Consolas, "Liberation Mono", monospace` senza richiedere download. Controlla cifre, accenti italiani, unità e ritorni a capo quando il primo carattere manca.
- Parti da una larghezza massima di 60 rem, margini laterali da 16 px e griglia con spazio da 16 px. Data e titolo a sinistra, statistiche e Impostazioni nelle aree esistenti. Aumenta le righe se serve. Sotto o a 30 rem verifica la colonna singola, attorno a 360 px riduci gli spazi prima dei caratteri. Adatta il risultato alle dimensioni reali della PWA, mantenendo sequenza e funzioni.
- Rispetta la gerarchia di schede e titoli. Usa contorni sottili per l’azione principale, segmenti adiacenti con inversione per il periodo selezionato e sfondo premuto solo durante l’interazione. Non sostituire i testi esistenti con esempi del prototipo.
- Il prototipo usa una barra da 64 px e una figura anatomica semplificata. Mantieni la misura reale della barra, oggi `--nav-height: 3.25rem`, insieme alle aree sicure e al margine degli avvisi. Usa solo il manichino del repository. Correggi le etichette da 8–10 px e le aree di tocco da 28 o 34 px del prototipo secondo i minimi della fase 6.
- Il perimetro grafico riguarda l’app e i dialoghi integrati. Le pagine statiche autonome `/privacy`, `/terms` e `/about` devono continuare ad aprirsi direttamente senza JavaScript, con ritorno a `/` sempre raggiungibile. Verificale come percorsi separati. Non trascinare il CSS di React nei documenti legali.

## 3. Sequenza di lavoro

I percorsi che iniziano con `Training/` o `Data/` sono relativi a `src/components/`. Se la struttura del repository è cambiata, individua i componenti equivalenti prima di intervenire.

### Fase 0 · Stabilire la base di confronto

- [x] Leggi `AGENTS.md`, `.agents/rules/design-system.md`, il contratto CI e le ulteriori regole pertinenti. Verifica gli script reali e le versioni richieste di Node e npm. Identifica i test che controllano file, ordine degli import e singoli selettori.
- [ ] Mappa tutte le sezioni, sottoviste, finestre, schermate di accesso, blocco, caricamento, errore e recupero. Prepara dati sintetici ripetibili con ora e dimensioni controllate. Conserva fuori dal codice le schermate iniziali più rappresentative.
- [ ] Rileva sul ramo di partenza test già rossi, CSS e JavaScript compressi all’avvio e dopo tutte le sezioni, stili statici inline, duplicazioni e `!important`. Registra comando, ambiente, versione e metodo per ripetere il confronto. Usa la stessa procedura sul candidato.
- [x] Lo studio ha trovato 25 fogli CSS, 714 attributi di stile, 516 oggetti con valori letterali, 207 ripetizioni testuali e 52 `!important`. Riconta sulla revisione effettiva. I 132 stili dinamici dei tracciati SVG vanno preservati. Le quantità dello studio sono riferimenti, non obiettivi da azzerare.

**Uscita** — SHA di partenza identificato, inventario verificato e casi riproducibili. Distingui sempre i difetti già presenti dalle regressioni introdotte.

### Fase 1 · Accorpare a grafica invariata

- [ ] Parti da `src/components/UI/HistoryCalendar.tsx`, `Training/training-history.css`, `Data/data-history.css` e `Data/data-responsive.css`. Le 24 regole centrali per vista includono 20 corrispondenze identiche e quattro equivalenti con i valori iniziali dello studio. Verifica queste ultime anche in caso di import diretti e variabili mancanti.
- [ ] Porta la base comune accanto al calendario condiviso. Mantieni le differenze dei riepiloghi e delle azioni. Controlla entrambe le classi `has-data` e `has-workout`, i prefissi della vista account, la specificità e le regole mobili. Prova Dati → Allenamento e l’ordine inverso, incluso il primo accesso diretto.
- [x] In `Training/session/SessionSetRow.tsx` e `Training/training-session.css` sostituisci le dichiarazioni statiche e i selettori per posizione con nomi espliciti per numero, campi e azioni. Elimina le forzature diventate superflue. Mantieni i riferimenti dei campi, la gestione del focus e la conferma di rimozione.
- [ ] Ripeti in browser la prova preliminare della riga dentro la scheda esercizio. Alla base di 16 px verifica spazio di 5 px fino a 390 px, poi 8 px, bordo assente e larghezza minima dell’etichetta di 28 px, se ancora corrispondenti alla base. Prova 320, 360, 390, 391, 430, 768 e 1024 px. Includi serie a tempo, ripetizioni, menu aperto e segmenti avanzati.

**Uscita** — Un solo insieme di regole di base del calendario e una sola definizione per ciascuna proprietà della riga in ogni variante. Confronta gli stili calcolati e le immagini prima e dopo. Risolvi ogni differenza involontaria prima del rinnovo visivo. Le simulazioni precedenti erano statiche.

### Fase 2 · Preparare stili e componenti condivisi

- [ ] Mantieni `src/styles/global.css` come punto di ingresso. Definisci in `tokens.css` le variabili comuni per superfici, testo, azioni, focus, messaggi, spazi, raggi, altezze, livelli di sovrapposizione e navigazione. Mantieni separati grafici, anatomia e stati. Riusa la scala tipografica e le varianti di pulsante già valide.
- [ ] Assegna ogni stile al componente che lo usa. Mantieni globali soltanto basi e strutture trasversali. Sposta griglia Home, messaggi di aggiornamento e regole della barra fuori dalle utilità generiche quando l’ordine di caricamento lo consente. Mantieni `SubNav` e il suo foglio come riferimento unico delle sottosezioni.
- [ ] Deriva lo spazio inferiore per i tre avvisi da altezza barra, area sicura e distanza. Verifica separatamente aggiornamento, stato di sincronizzazione ed errore. Non cambiare precedenze o interazioni.
- [ ] Sostituisci le classi numerate con nomi funzionali. Accorpa i due stili identici dei link del consenso lasciando distinte azioni, testi e finestre. Conserva `GlobalDialog`, la restituzione del focus e lo scorrimento corretto.
- [ ] Lascia inline valori realmente dinamici come progressi, posizioni, geometria e visibilità delle schede mantenute montate sotto Suspense. Conserva le eccezioni iOS per i campi a 16 px. Evita accorpamenti basati sulla sola coincidenza numerica.

**Uscita** — Cambiare un bordo, una distanza o un livello tipografico comune richiede una sola modifica alla fonte. Nessuna nuova dipendenza. Import e caricamento differito verificati.

### Fase 3 · Applicare il tema alla Home e proteggere il manichino

- [ ] Usa la vera `src/components/Home/HomeDashboard.tsx` condivisa. Mantieni intestazione, allenamento, nutrizione, biometria, recupero e grafici nella sequenza esistente. Conserva due colonne per biometria e recupero quando c’è spazio, una sui telefoni stretti. Nessun dato dimostrativo nel prodotto.
- [ ] Verifica la Home con dati assenti, completi, in caricamento, riposo, sessione attiva e testi lunghi. Mostra nel resoconto le anteprime mobile e desktop della stessa revisione. Prosegui con le fasi successive senza richiedere un’approvazione intermedia.
- [ ] Intervieni esclusivamente sui colori della mappa. Confronta con la base i 132 tracciati, identificativi, ordine, attributi `d`, `viewBox 0 0 70 94`, dimensioni e spessori 0,3 e 0,5. Mantieni gruppi muscolari, selezione, legenda, aree sensibili, suggerimenti, vista interattiva e sola lettura. Non sostituire l’SVG con la figura del prototipo.
- [ ] Verifica su dati sintetici neutro, recente, dolore, sovrapposizione e rimozione. Il dolore prevale. Dopo la rimozione torna il colore recente se ancora valido. Verifica limite delle 72 ore incluso e sessioni future escluse, senza cambiare la logica. Prova separatamente primari e secondari negli esercizi.
- [x] Controlla se la legenda interna annuncia erroneamente “Nessun muscolo evidenziato” quando la Home passa colori personalizzati. Distingui difetto preesistente da regressione. Segnala separatamente un eventuale problema preesistente fuori dal mandato cromatico.
- [x] Separa in `getChartColors()` i colori delle serie dai pulsanti. Verifica `useChartAppearance`, `muscleMapPresentation.ts` e la legenda. Con un test cambia temporaneamente il colore dell’azione principale e dimostra che grafici e mappe restano identici. Ripristina il valore prima del commit.

**Uscita** — Home completa e leggibile, SVG invariato salvo colori, grafici indipendenti e confronti conservati. Esamina anche una versione in scala di grigi per distinguere i significati.

### Fase 4 · Rendere coerente l’avvio solo scuro

- [ ] Coordina `index.html`, `public/appearance.js`, `public/appearance.css`, `src/styles/tokens.css`, `src/store/useAppearanceStore.ts`, Impostazioni, colore del browser e manifest. Preserva markup iniziale, mascotte e spinner, inclusa la riduzione del movimento.
- [x] Mantieni un’unica fonte dei valori condivisi fra primo disegno e React. Genera o deriva il blocco critico con gli strumenti esistenti, mantenendo il CSS disponibile prima del bundle, anche offline. Verifica la parità automatica e la disponibilità in sviluppo, build e precache. Evita richieste remote aggiuntive.
- [x] Ritira la scelta del tema dall’interfaccia. Ignora vecchie preferenze chiare o di sistema senza cancellarle, senza introdurre migrazioni e senza toccare altri eventi di archiviazione. Verifica sistema chiaro e scuro, preferenze precedenti, storage indisponibile, più schede e riavvio a freddo.
- [ ] Aggiorna i test della vecchia selezione del tema con prove del nuovo comportamento. Mantieni controlli di tipografia, coerenza, assenza di lampi chiari, callback, avvio offline e aggiornamenti. Allinea in modo circoscritto le sole istruzioni grafiche superate, senza alterare regole operative o di sicurezza.

**Uscita** — Il primo fotogramma, la schermata di caricamento e la pagina montata hanno lo stesso fondo scuro in tutti i casi verificabili. Nessun selettore inattivo o valore chiaro riapplicato.

### Fase 5 · Completare tutte le sezioni

Usa gli elementi condivisi con gli stessi dati e le stesse azioni di prima. Le cinque righe sono altrettante consegne verificabili.

| Ordine | Lavoro | Prove obbligatorie |
| --- | --- | --- |
| **1. Elementi comuni** | Pulsanti, campi, tab, schede, menu, finestre, messaggi, barra inferiore. Condividi il selettore del periodo per peso, volume e correlazione mantenendo le opzioni proprie. | Stati normale, premuto, selezionato, disabilitato, errore e focus. Navigazione, secondo tocco, ritorno, conferme e tastiera. |
| **2. Nutrizione** | Parti da pianificazione, riepiloghi dei macronutrienti, pasti, archivio, storico e integratori. Condividi righe con etichetta, campo e unità. | Inserimento, modifica e annullamento, validazione, unità, totali e ritorno alla vista corretta. |
| **3. Allenamento** | Consolida il timer tra componenti comuni, panoramica, sessione e metronomo. Uniforma esercizi, routine, cicli, selettori, schede, storico e report. | Timer fisso e comandi, ripresa, sessione libera, bozze, serie speciali, dolore, menu non tagliati e report finale. |
| **4. Dati** | Uniforma campi, misurazioni, sonno, attività, calendario, riepilogo ed editor di dettaglio. | Data coordinata, scorrimento, dettaglio, Esc, ripristino del focus e ritorno allo storico. |
| **5. Impostazioni e accesso** | Applica lo stile alle quattro sottosezioni, accesso, modalità ospite, account, consenso, blocchi, stati operativi, messaggi offline e recupero. | Parità visiva delle funzioni equivalenti, nessuna azione nuova, testi e avvisi completi, accesso ai documenti legali e comandi sempre raggiungibili. |

- [ ] **5.1** Controlli comuni verificati su tutte le varianti, compresi caricamento e disabilitazione.
- [ ] **5.2** Nutrizione verificata con campi vuoti, zero, decimali e nomi lunghi. Nessun cambiamento alle quantità.
- [ ] **5.3** Allenamento verificato con sessione attiva, editor, timer e report. Nessuna perdita di stato durante il passaggio fra viste.
- [ ] **5.4** Dati verificati per ospite e account, inclusi dettaglio e ritorno allo Storico.
- [ ] **5.5** Impostazioni, accesso e stati operativi verificati con flussi equivalenti e azioni correttamente distinte.

Per ciascun gruppo riordina prima gli stili e applica poi la grafica in modifiche distinguibili. In Nutrizione e Allenamento lo studio ha trovato 371 dei 516 oggetti statici. Usali per stabilire le priorità. Rimuovi vecchie regole solo dopo aver verificato classi dinamiche, viste caricate su richiesta e stati poco frequenti. Conserva le differenze motivate. Non fermarti dopo la Home.

**Uscita** — Tutte le superfici censite sono state verificate o hanno un limite documentato. Non restano schermate della vecchia grafica nei percorsi inclusi.

### Fase 6 · Controlli finali e consegna

- [ ] Aggiungi controlli mirati per variabili prive di definizione o riserva, coerenza dell’avvio, calendario, indipendenza dei colori e integrità del manichino. Segnala nuove duplicazioni statiche e `!important` evitabili senza vietare in blocco gli stili dinamici. Usa la strumentazione esistente.
- [ ] Confronta 320, 360, 390, 391, 430, 768 e 1024 px, orientamento orizzontale, testo al 200%, tastiera e movimento ridotto. Verifica assenza di tagli e scorrimento orizzontale indesiderato, aree sicure, comandi principali di almeno 44 × 44 px e campi iOS di almeno 16 px. Controlla contrasto del testo ordinario almeno 4,5 a 1 e dei segni grafici necessari almeno 3 a 1.
- [ ] Usa fixture sintetiche per ospite offline e account con connessione variabile. Verifica primo accesso, sessione esistente, cambio scheda, percorsi diretti, salvataggi, errori, riapertura, aggiornamento e recupero. Usa Chromium, WebKit e i controlli di accessibilità disponibili. Distingui WebKit da Safari e dalla PWA installata su iPhone reale.
- [ ] Confronta con la base le dimensioni compresse iniziali e a regime, le dipendenze, i caricamenti e i conteggi CSS con lo stesso metodo. Spiega e correggi eventuali regressioni evitabili. Non dedurre un guadagno di velocità dalla sola riduzione del sorgente.
- [ ] Verifica il diff completo. Applica la regola di versione vigente al candidato finale, calcolando la patch dal main remoto aggiornato e allineando `package.json`, `package-lock.json` e `packages[""].version` dello stesso lockfile. Esempio se la base è ancora 3.0.0, il candidato applicativo è 3.0.1. Il solo commit del piano resta documentale. Non modificare la versione a ogni fase. Registra lo SHA finale prima dei controlli. Se cambia, ripeti la validazione sulla nuova revisione.
- [ ] Esegui i test mirati, la build, `npm run verify:m8` e le prove end-to-end previste dal repository, verificando gli script correnti. Se il candidato è stato pubblicato su una PR autorizzata, verifica anche CI, shard, E2E e CodeQL sullo stesso SHA. Una CI sul solo commit del piano non valida le modifiche locali. Mantieni la copertura dei test che leggevano i vecchi file per percorso e ordine. Non indebolire le asserzioni per ottenere il verde.
- [ ] Consegna anteprime affiancate prima e dopo, almeno per Home, mappe, calendario, serie e Nutrizione, usando dati fittizi. Elenca il commit di ciascun gruppo per consentire il ripristino selettivo. In caso di regressione all’avvio, ripristina insieme i file del tema e del primo disegno, senza interventi sui dati.

## 4. Quando terminare il goal

**Completato sul ramo** solo se sono stati realizzati il rinnovo completo e il riordino, i controlli obbligatori del perimetro autorizzato sono superati sullo stesso SHA e non restano regressioni note introdotte dal lavoro. L’accettazione su iPhone reale va indicata separatamente se manca il dispositivo. Non dichiarare pronto al rilascio ciò che è stato verificato soltanto in emulazione.

**Parziale o bloccato** se rimane un requisito del ramo non soddisfatto. Conserva i commit, specifica quale prova manca, il motivo, i tentativi effettuati e il primo passo utile per riprendere. Non interromperti per la sola mancanza di un dispositivo quando puoi completare altri controlli.

### Resoconto finale in italiano

1. Stato, ramo, SHA iniziale e finale, eventuale PR autorizzata. Esplicita che il lavoro non è stato integrato né pubblicato.
2. Tabella delle fasi con esito, commit, test e prove visive. Elenca le verifiche non eseguite.
3. Tabella prima/dopo con conteggi e peso compresso, distinguendo misure da stime.
4. Guida breve alle modifiche future. Indica il file e la variabile o il componente da modificare per font, spazi, bordi, pulsanti, calendario, timer, grafici e colori anatomici.
5. Rischi residui, difetti preesistenti, controlli manuali su iPhone e modalità di ripristino. Nessun dato personale o segreto nel resoconto.

## 5. Misure e motivazioni

### 5.1 Perimetro riproducibile

L’albero Git completo alla [revisione di riferimento](https://github.com/gernotfound/logbook/commit/11a7cb3d9eb7bfbd86b0938c2339386666d77fb5) contiene 26 file CSS. Lo studio della PWA comprende i 24 fogli sotto `src/` e `public/appearance.css`, per 190.696 byte di sorgente. Il ventiseiesimo è `public/legal-pages.css`, autonomo. I tre punti di ingresso CSS con soli import concorrono al conteggio dei file. Il peso trasferito va misurato sul prodotto compilato.

La verifica dei 193 file `.tsx` sotto `src/`, esclusi i suffissi `.test.tsx` e `.spec.tsx`, trova 73 file con almeno un attributo `style={…}`. Su 714 occorrenze, 568 iniziano con un oggetto letterale. Il criterio conservativo seguente ne classifica 516 come candidate. Delle altre 198, 132 sono assegnazioni dinamiche dei tracciati anatomici e 66 richiedono un esame manuale. Un valore letterale come `var(--text-muted)` può e deve continuare a seguire il tema anche dopo lo spostamento in CSS.

| Area | Attributi di stile | Oggetti con soli numeri o stringhe |
| --- | ---: | ---: |
| Nutrizione | 209 | 199 |
| Allenamento, esclusi i tracciati | 192 | 172 |
| Interfaccia comune | 79 | 62 |
| Home | 34 | 28 |
| Dati | 23 | 21 |
| Altri componenti e pagine | 45 | 34 |
| Tracciati SVG | 132 | 0 |
| **Totale** | **714** | **516** |

**Metodo per il confronto** — Usa i file tracciati da Git alla base e sul candidato. Conta le occorrenze, comprese quelle sulla stessa riga. Per riprodurre la misura storica seleziona gli oggetti semplici `style={{…}}` senza altre graffe. Per riconoscere i valori, sostituisci temporaneamente le stringhe fra apici con un segnaposto, poi verifica che ogni proprietà con nome semplice contenga soltanto una stringa o un numero. Per il confronto testuale riparti dal contenuto originale, elimina spazi iniziali e finali, comprimi le sequenze di spazi e preserva ordine e valori. Le 516 occorrenze corrispondono a 309 forme distinte, con 207 ripetizioni oltre la prima. Un controllo basato sull’albero sintattico TypeScript può affinare la stima. In tal caso usalo su entrambe le revisioni e separa le due serie di risultati.

Nutrizione e Allenamento rappresentano 371 candidati su 516, il 71,9%. Il calendario è il primo intervento perché offre un confronto circoscritto a due schermate già costruite con lo stesso componente. La prima anteprima del rinnovo rimane la Home. Non estrarre una nuova classe per ciascun valore né un componente per ogni coincidenza.

### 5.2 Punti di intervento e motivazioni

| Caso osservato | Intervento e prova di manutenzione |
| --- | --- |
| Avvio e tema | In `appearance.css` e `tokens.css` coincidono le 55 variabili di base, 29 chiare esplicite e 29 per il sistema chiaro. La duplicazione oggi è coerente. Evita che una modifica futura richieda due interventi manuali. Cambia per prova un valore nella fonte, ricostruisci e verifica sia l’avvio sia React. |
| Colori | Lo studio ha contato 154 riferimenti testuali a `var(--primary-color)` in 19 fogli CSS. Questa variabile colora anche muscoli e serie. Assegna ruoli indipendenti a comando, focus, serie, recupero, primari e secondari. Mantieni i nomi utili già esistenti. |
| Spazi e raggi | Nei 25 fogli sono presenti 200 dichiarazioni `border-radius`, 291 `gap` e 22 `z-index`. Unifica le misure di uso comune lasciando geometrie, cerchi, anelli, grafici e livelli funzionali espliciti. Evita la regola universale che azzera tutti gli angoli. |
| Priorità CSS | Dei 52 `!important`, 22 sono in `training-session.css`, 12 in `components.css` e 6 in `utilities.css`. Le 14 dichiarazioni `font-size: 16px !important` sono un gruppo da verificare separatamente per gli input iOS. Non rimuoverle in blocco. |
| Controlli ripetuti | Lo stile “micro + testo attenuato” compare 18 volte in 7 file, “meta + testo attenuato” 16 volte in 8. Inizia da `NutritionPlanningFields.tsx`, `NutritionPlanningForm.tsx`, `CustomFoodForm.tsx` e `InlineEditMealItem.tsx`. Riusa strutture di etichetta e valore distinguendo i due livelli tipografici. |
| Finestre | In `ui-surfaces.css` 35 classi numerate nascondono il ruolo del controllo. Le classi `.ui-consent-overlay-6` e `.ui-consent-overlay-7` hanno gli stessi stili. Un solo stile per il collegamento, due azioni separate per Privacy e Termini. Aggiorna il controllo dei selettori orfani. |
| Timer | La regola globale usa `--font-size-timer`, la panoramica imposta `1.875rem` tramite `font`, la sessione usa `--font-size-display-md` da `1.5rem`. Il metronomo modifica il layout stretto. Misura il valore effettivo in ciascun contesto, poi definisci una base e le sole varianti necessarie. Il valore della variabile globale da solo non descrive quello visibile. |
| Barra e avvisi | `.sync-indicator`, `.sync-error-toast` e `.reload-prompt-toast` replicano il calcolo con altezza barra, area sicura e 0,5 rem. Centralizza questa misura mantenendo i livelli relativi. Controlla la doppia regola di `.nav-item` a 380 px e 23,75 rem anche con carattere predefinito ingrandito. |
| Ordine di caricamento | La Home importa il proprio CSS, Allenamento e Dati usano punti d’ingresso con import ordinati e alcune viste account importano direttamente i moduli. Uno stile comune deve funzionare al primo ingresso, prima che una visita ad altra sezione carichi fogli aggiuntivi. Verifica anche il precaricamento in background. |

### 5.3 Due simulazioni da confermare nel browser

**Calendario.** Confronta in [Allenamento](src/components/Training/training-history.css) e [Dati](src/components/Data/data-history.css) i blocchi da `.history-period-button` fino a `.history-day.selected .history-day-count`, escluso `.history-month-summary`. Uniforma per il solo confronto il prefisso `:is(#view-data, .kinde-measurement-history)`, i nomi degli stati popolati e gli spazi. Ventiquattro blocchi per parte, venti con dichiarazioni identiche. Le quattro differenze sono le seguenti.

| Selettore | Differenza da preservare o risolvere |
| --- | --- |
| `.history-period-button` | Ordine di `min-width` e riserva del raggio di controllo da 0,875 rem. |
| `.history-year-picker, .history-calendar-panel` | Riserva del raggio della scheda da 1,25 rem. |
| `.history-icon-button` | Ordine di `place-items` e dimensioni. |
| `.history-day` | Ordine di `width` e `min-width`. |

La simulazione ha riunito anche le due regole di base dei pulsanti, mantenuto i comandi dei singoli record nelle sezioni e usato `:is(.has-workout,.has-data)` per gli indicatori. Ha prodotto **6.233 byte in meno di CSS sorgente**. Il risultato dipende dalla formattazione e dalla soluzione adottata. Verifica la cascata, la specificità, i valori di riserva, gli pseudo-elementi e le regole mobili nel browser. In particolare i riepiloghi hanno spaziature diverse.

**Riga di una serie.** La regola di base di `.set-row` viene modificata in [SessionSetRow](src/components/Training/session/SessionSetRow.tsx) con spazio da 10 px, bordo da 1 px e contenitore del numero largo almeno 75 px. [La sessione](src/components/Training/training-session.css) annulla o sostituisce quei valori. Nella simulazione il layout statico dei tre contenitori passa al foglio della sessione con classi dedicate. Si rendono superflui cinque `!important` su spazio e bordo della riga, larghezza minima del numero e due spaziature strette. La regola che governa la visibilità dell’azione di rimozione è un’altra questione e va controllata separatamente.

| Contesto con base 16 px | Spazio riga | Bordo | Minimo numero | Spazio fra campi |
| --- | ---: | ---: | ---: | ---: |
| 320, 360, 390 px | 5 px | 0 px | 28 px | 5 px |
| 391, 430, 768, 1024 px | 8 px | 0 px | 28 px | 5 px |

Il cambio avviene a `24.375rem`. Ripeti con base ingrandita. Durante lo studio il browser locale non era disponibile. Il confronto ha verificato dichiarazioni e proprietà selezionate in un modello statico della cascata. Restano da verificare rendering, interazioni e prestazioni della PWA.

### 5.4 Perché questi colori

Rapporti di contrasto calcolati sui colori pieni in sRGB. Per replicarli, normalizza ogni canale a 0–1, linearizzalo dividendo per 12,92 fino a 0,04045 e usando `((c + 0.055) / 1.055)^2.4` oltre tale soglia. Con `L = 0.2126 R + 0.7152 G + 0.0722 B`, calcola `(Lmax + 0.05) / (Lmin + 0.05)`. Valori arrotondati qui solo per lettura.

| Coppia | Rapporto | Implicazione |
| --- | ---: | --- |
| Vecchi dolore e recente, `#FF8392` e `#FFAD57` | 1,28∶1 | Separazione debole in scala di grigi. |
| Nuovi dolore e recente | 3,08∶1 | Più facile distinguere i due stati. Conserva etichette e campioni. |
| Primari e secondari | 3,08∶1 | Separazione distinta dalla coppia del recupero. |
| Dolore, recente, secondario e contorno sulla base anatomica | 4,10 · 12,62 · 4,30 · 4,14∶1 | Controlla a dimensioni reali anche le zone piccole e i bordi antialias. |
| Testo principale e metadati su pannello | 18,69 · 6,55∶1 | Mantiene leggibilità senza usare il bianco ovunque. |
| Separatore e bordo campo su pannello | 1,54 · 4,55∶1 | Il separatore tenue è solo decorativo. |
| Barre su pannello e linea sopra le barre | 3,55 · 3,82∶1 | Verifica anche dove le due serie si sovrappongono. |

I rapporti tra riempimenti sono un controllo aggiuntivo. Esamina contrasto effettivo, contesto, testo, stato accessibile e resa senza colore. Riferimenti W3C per [testo](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html), [grafica necessaria](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html), [uso del colore](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html) e [adattamento dello schermo](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html).

## 6. Matrice di verifica

Esegui i casi interessati da ogni fase, poi ripeti l’insieme sul candidato finale. Per ogni prova conserva in chat o negli artefatti locali revisione, modalità, viewport, dati sintetici, azione, esito atteso e osservato. Usa prima e dopo la stessa data, lo stesso fuso, gli stessi dati e lo stesso browser. Attendi il caricamento reale dei componenti. Evita schermate del solo stato di attesa.

| ID | Preparazione e azione | Risultato da dimostrare |
| --- | --- | --- |
| V01 | Avvio a freddo con sistema chiaro e scuro, chiave `logbook:appearance:v1` assente, `light`, `dark`, `system`, non valida e storage negato. Rallenta il caricamento di React. | Nessun fotogramma chiaro, errore o cambio di sfondo. Splash coerente. Alla rotazione la mascotte resta intera. Con movimento ridotto la O resta ferma. |
| V02 | Apri Home come ospite e con account equivalente. Verifica zero, valori assenti, obiettivi superati, seduta attiva, giorno di riposo e testi lunghi. | Le quattro destinazioni, le informazioni e le azioni restano quelle iniziali. I valori zero si distinguono dai dati assenti. Nessuna sovrapposizione con la barra. |
| V03 | Fissa l’istante T. Prova T meno 72 ore, un millisecondo prima del limite e T più un millisecondo. Aggiungi e rimuovi dolore sullo stesso muscolo. | Solo la seduta esattamente sul limite conta tra i tre casi. Rosso se dolore presente, ambra al ritorno se la seduta è recente. Nessun nuovo algoritmo di recupero. |
| V04 | Confronta coppie ordinate di identificativo logico e attributo `d` dei 132 percorsi. Monta due mappe insieme. Prova tocco ed elenco nelle viste interattive. | Vista frontale e posteriore identiche alla base. Nessuna collisione tra istanze. Home in sola lettura. Esercizi e routine distinguono primari e secondari. Mantieni la semantica specifica del ciclo. |
| V05 | Alterna i periodi dei tre grafici, con settimane mancanti, una sola rilevazione e valori elevati. Controlla la lettura del grafico misto su telefono. | Volume e correlazione usano 4, 8, 12, 24 settimane. Il peso usa `7d`, `30d`, `180d`, `365d`. Stati separati, pulsanti con `aria-pressed`, gruppo con nome specifico. Scala, unità, tooltip e interruzioni invariati. |
| V06 | Dopo il montaggio cambia solo il colore di un’azione nella fixture. Forza una nuova lettura dei colori e ricrea il grafico. Verifica i colori risolti dello SVG. | Il comando cambia. Serie, assi, tooltip e anatomia restano invariati. Evita un falso positivo dovuto alla cache di `useChartAppearance`. Ripeti con il colore di una serie e controlla che i comandi restino uguali. |
| V07 | Apri i due storici a freddo e in entrambi gli ordini. Seleziona un giorno del mese precedente, oggi, un giorno vuoto, uno con una voce e uno con più voci. Cambia mese e anno. | Griglia, indicatori, conteggio, selezione, focus e descrizioni accessibili coincidono nei ruoli comuni. Le azioni e i riepiloghi specifici rimangono distinti. |
| V08 | Modifica una serie con tastiera aperta. Avvia il timer, apri il metronomo e un menu, passa di scheda e rientra. Verifica la rimozione annullata e confermata con dati fittizi. | Campi e menu restano raggiungibili. Nessuna azione duplicata o persa. Timer, stato della seduta e conferme invariati. La vista inattiva non trattiene focus o blocco dello scorrimento. |
| V09 | Modifica un alimento dall’archivio e una misurazione dallo storico. Prova sia annullamento sia conferma. Apri un dettaglio lungo e chiudilo con Esc. | Ritorno alla sezione corretta, data del sonno coerente, valori e bozze conservati, focus restituito al comando di origine. |
| V10 | Prova accesso, cambio sottosezione in Impostazioni, informative, consenso, avvisi di spazio, aggiornamento e sincronizzazione tramite fixture. | Nessuna scelta di tema residua. Informative interne leggibili e chiudibili. Nessun comando di ripristino nascosto. Un errore resta distinguibile da un’attesa o da una conferma. |
| V11 | Usa orientamento orizzontale, zoom al 200%, carattere grande, movimento ridotto, navigazione con Tab e secondo tocco sulla destinazione corrente. | Focus visibile, titoli leggibili, niente testo troncato nei comandi, ritorno alla sottosezione iniziale e in cima dove previsto. Scorrimento locale solo nelle aree che lo richiedono. |
| V12 | Compila il prodotto, avvia una sessione ospite, completa il caricamento, passa offline e ricarica. Confronta separatamente una sessione account che richiede riverifica. | Risorse locali e stili disponibili al guest. L’account mostra i blocchi e le attese già previsti, senza esporre in anticipo dati precedenti. Nessun cambiamento alle barriere di aggiornamento. |

### Criteri tecnici per accettare l’accorpamento

1. **Manutenzione.** Dimostra con modifiche temporanee isolate che una sola regola cambia il contatore in entrambi gli storici, una variabile modifica le schede e una modifica dei comandi lascia invariati i dati colorati. Ripristina le mutazioni di prova.
2. **Cascata.** Controlla valori calcolati e rettangoli degli elementi. Includi `::after` per i puntini del calendario. Verifica prima e dopo il caricamento delle altre viste. Rifiuta correzioni che richiedono un secondo override per la stessa proprietà nello stesso stato.
3. **Accessibilità.** Per `#666666` e tinte attenuate controlla anche le scritte sugli assi. Nella base alcuni grafici indicano 11 px direttamente nella configurazione Canvas. Porta i testi informativi al minimo di 12 px e riduci il numero di etichette visibili se necessario, conservando dati e tooltip. Non affidarti alla sola eredità CSS del canvas.
4. **Prestazioni.** Usa due build equivalenti e lo stesso profilo di rete. Separa risorse iniziali, moduli caricati in seguito e precache. Riporta byte sorgente, byte compressi con lo stesso algoritmo e richieste effettive senza contare due volte lo stesso URL. Per i tempi indica numero di prove e mediana a cache fredda e calda. Non dichiarare miglioramenti se la differenza rientra nella variabilità osservata.
5. **Ripristino.** Se la regressione è circoscritta, isola il commit che l’ha introdotta. Ripristina solo modifiche proprie e verifica di nuovo l’area. Non usare reset distruttivi o riscritture della cronologia condivisa. Se il problema riguarda il tema, considera insieme avvio, stile runtime e impostazioni.

### Esecuzione dei controlli

Dopo aver verificato le versioni richieste da `.node-version`, `package.json` e dai workflow, esegui `npm ci` nel worktree isolato. Prepara la configurazione locale descritta nelle regole CI. Non usare segreti di produzione. Controlla prima i test interessati, poi l’intero candidato. Esempi di gruppi mirati per la revisione dello studio, da adattare se cambiano i percorsi o i runner.

```sh
npm run test -- tests/training/history/training_history_calendar.test.tsx tests/ui/data/data_history_live_detail.test.tsx tests/training/sessions/session_set_row_callbacks.test.tsx
npm run test -- tests/training/shared/training_css_modules.test.ts tests/ui/data/data_css_modules.test.ts tests/ui/visual/ui_surface_class_ownership.test.ts
npm run test -- tests/ui/visual/appearance_redesign.test.ts tests/ui/visual/typography_system.test.ts tests/ui/navigation/bottom_nav_safe_area.test.tsx
npm run test -- tests/ui/home/muscle_model_and_home_metrics.test.tsx tests/training/exercises/muscle_map_presentation.test.ts tests/training/cycles/cycle_muscle_map_semantics.test.tsx
npm run test -- tests/nutrition/nutrition_style_refactor.test.tsx tests/ui/home/home_analytics_efficiency.test.tsx tests/ui/settings/settings_view_refactor.test.tsx
```

Per la verifica conclusiva usa gli script del repository in vigore. Nella revisione dello studio sono `npm run build`, `npm run verify:m8` e `npm run test:e2e`. Controlla quali prove sono già comprese negli script aggregati. Distingui sempre esito del comando, browser effettivamente usati e casi saltati. Il controllo versione è previsto per il candidato applicativo. Un fallimento della sola versione sul commit documentale va riportato separatamente.

## 7. Percorsi e test di riferimento

I collegamenti identificano i punti di partenza nella revisione dello studio. Segui tutti i chiamanti nell’albero effettivo. Le prove mirate completano il controllo generale del progetto.

| Ambito | Sorgenti e test prioritari |
| --- | --- |
| Regole | [Istruzioni del repository](AGENTS.md) · [Design system](.agents/rules/design-system.md) · [CI](.agents/rules/ci-verification.md) · [Script](package.json) · [Versione](scripts/check-version-bump.mjs) |
| Avvio | [HTML](index.html) · [Script](public/appearance.js) · [CSS iniziale](public/appearance.css) · [Inizializzazione React](src/appBootstrap.tsx) · [Token](src/styles/tokens.css) · [Tema e parità](tests/ui/visual/appearance_redesign.test.ts) · [Tipografia](tests/ui/visual/typography_system.test.ts) · [Splash](e2e/ui/brand-loading-layout.spec.ts) |
| Impostazioni | [Scheda condivisa](src/components/Settings/ApplicationSettingsTab.tsx) · [Ospite](src/components/SettingsView.tsx) · [Account](src/components/UI/KindeCandidateSettings.tsx) · [Test Impostazioni](tests/ui/settings/settings_view_refactor.test.tsx) |
| Stili comuni | [Import](src/styles/global.css) · [Base](src/styles/base.css) · [Componenti](src/styles/components.css) · [Utilità](src/styles/utilities.css) · [Finestre](src/styles/ui-surfaces.css) · [Proprietà delle classi](tests/ui/visual/ui_surface_class_ownership.test.ts) |
| Navigazione | [Schede mantenute montate](src/App.tsx) · [Barra inferiore](src/components/UI/BottomNavContent.tsx) · [SubNav](src/components/UI/SubNav.tsx) · [CSS di SubNav](src/styles/sub-nav.css) · [Aree sicure](tests/ui/navigation/bottom_nav_safe_area.test.tsx) · [Tastiera](tests/ui/navigation/a11y_subnav.test.tsx) |
| Calendario | [Componente](src/components/UI/HistoryCalendar.tsx) · [Storico allenamenti](src/components/Training/history/TrainingHistoryView.tsx) · [Storico dati](src/components/Data/DataHistory.tsx) · [Regole mobili](src/components/Data/data-responsive.css) · [Test calendario](tests/training/history/training_history_calendar.test.tsx) · [Dettaglio mobile](e2e/ui/data-history-mobile.spec.ts) |
| Ordine degli stili | [Import Allenamento](src/components/Training/training.css) · [Import Dati](src/components/Data/data.css) · [Test moduli Allenamento](tests/training/shared/training_css_modules.test.ts) · [Test moduli Dati](tests/ui/data/data_css_modules.test.ts) |
| Serie e timer | [Campi](src/components/Training/session/SessionSetPrimaryFields.tsx) · [Menu](src/components/Training/session/SessionSetOptionsMenu.tsx) · [Timer](src/components/Training/WorkoutTimerControls.tsx) · [Panoramica](src/components/Training/training-overview.css) · [Metronomo](src/components/Training/metronome.css) · [Callback](tests/training/sessions/session_set_row_callbacks.test.tsx) · [Regressioni timer](tests/training/sessions/workout_timer_boundary_regressions.test.tsx) |
| Home e recupero | [Home reale](src/components/Home/HomeDashboard.tsx) · [Stili](src/components/Home/home.css) · [Recupero](src/components/Home/widgets/RecoveryBentoCard.tsx) · [Finestra delle 72 ore](src/lib/calc/homeTrainingMetrics.ts) · [Test metriche](src/lib/calc/homeTrainingMetrics.test.ts) · [Persistenza dolore](tests/ui/home/home_pain_persistence.test.tsx) |
| Anatomia | [Componente](src/components/Training/MuscleModel.tsx) · [Tracciati](src/components/Training/muscleModelPaths) · [Colorazione](src/lib/calc/muscleMapPresentation.ts) · [Priorità](tests/training/exercises/muscle_map_presentation.test.ts) · [Cicli](tests/training/cycles/cycle_muscle_map_semantics.test.tsx) · [Larghezza](tests/ui/visual/svg_width.test.tsx) |
| Grafici | [Colori risolti](src/store/useAppearanceStore.ts) · [Hook](src/hooks/useChartAppearance.ts) · [Periodi del peso](src/components/Home/HomeWeightTrendCard.tsx) · [Peso](src/components/Home/WeightChart.tsx) · [Volume](src/components/analytics/WeeklyVolumeChart.tsx) · [Correlazione](src/components/analytics/VolumeCaloriesCorrelationChart.tsx) · [Periodi e unità](src/components/analytics/analyticsChartPresentation.ts) |
| Nutrizione | [Pianificazione](src/components/Nutrition/NutritionPlanningFields.tsx) · [Modifica](src/components/Nutrition/InlineEditMealItem.tsx) · [Stili attuali](src/components/Nutrition/TrackingViews.css) · [Test degli stili incorporati](tests/nutrition/nutrition_style_refactor.test.tsx) |
| Browser | [Accessibilità](e2e/ui/accessibility.spec.ts) · [Interazioni](e2e/ui/refactoring-surfaces.spec.ts) · [Esperienza mobile](e2e/ui/redesign-ux.spec.ts) · [Documenti esterni](e2e/ui/public-legal.spec.ts) · [Controlli di larghezza](tests/stress/ui/challenger_viewport_overflow_adversarial.test.tsx) |

**Attenzione ai test che dipendono dalla forma del codice.** Alcuni test di Nutrizione leggono direttamente `element.style.color`. Dopo l’estrazione in CSS, verifica la classe corretta e il colore calcolato con i fogli caricati in un browser reale. I test delle classi numerate devono continuare a rilevare dichiarazioni mancanti o orfane anche dopo la rinomina. I test dei moduli devono continuare a verificare ordine, assenza di doppioni e isolamento. Mantieni separati test funzionali e verifiche visive, così un aggiornamento delle immagini non può nascondere la perdita di una funzione.
