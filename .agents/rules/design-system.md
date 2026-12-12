# Design System — TheLogBook

**Quando leggere:** tema, CSS/token, bootstrap iniziale, viewport, focus e accessibilità.
**Non inferire:** un test WebKit non certifica una PWA installata su iPhone reale.

**Autorità:** [`AGENTS.md`](../../AGENTS.md). Questo contratto ne specializza gli invarianti; non amplia autorizzazioni o perimetro.

## Continuità dell'interfaccia (decisione PO 12/12/2026)

La grafica e l'esperienza d'uso precedenti alla migrazione sono il riferimento approvato (baseline di confronto [`9fe52da`](https://github.com/gernotfound/logbook/commit/9fe52da92bc3df8494b9fec4514c39864f205e5b), non una versione da ridistribuire). La modalità ospite e l'account devono usare la stessa presentazione per le funzioni equivalenti: layout, gerarchia, navigazione, controlli, tema e componenti visuali. Adattare i controller al rispettivo archivio e riutilizzare i componenti originali. Correggere le difformità effettive; non ricostruire le schermate per il provider, non inventare un nuovo design system o un'interfaccia parallela. Modifiche sostanziali al design approvato richiedono una decisione distinta del PO. I checkpoint e le fixture con schermate candidate/tecniche non costituiscono riferimenti UX. Le nuove funzioni di sicurezza o recupero restano disponibili nel contesto appropriato, senza esporre strumenti di collaudo nel percorso ordinario. La condivisione della presentazione non autorizza il riuso dei writer o delle capability tra owner.

Le Impostazioni mantengono le quattro sezioni condivise: il backup personale JSON è accessibile direttamente in Dati e backup; la copia facoltativa prima della revoca resta in Privacy. Il cambio di sottosezione smonta anteprime/file temporanei, ma la sottosezione selezionata resta montata mentre un'operazione account sospende il realm. Durante trasferimenti o recuperi, usare messaggi orientati all'utente che distinguano copia locale, verifica in corso, salvataggio remoto confermato e finalizzazione: nessuna semplificazione grafica autorizza un successo presunto o la rimozione dei controlli di recupero.

Il diario pubblico entra direttamente nella Home dopo le verifiche di accesso, salvo una scorciatoia PWA esplicita verso Allenamento o Nutrizione, che seleziona la sezione solo dopo gli stessi gate; durante l'apertura mostra uno stato di attesa, non una seconda pagina di login o un archivio non ancora verificato. Le azioni di riapertura e recupero restano disponibili quando necessarie, e il ritorno dalle Impostazioni ripristina il diario senza un passaggio intermedio quando può eseguire una nuova readiness sicura.

## Tema adattivo

La presentazione usa superfici, controlli e navigazione ispirati alle app iPhone, conservando un layout leggibile su schermi piccoli e desktop. `src/styles/global.css` importa, nell'ordine, `tokens.css`, `base.css`, `sub-nav.css`, `components.css`, `utilities.css`, `context-menu.css` e `ui-surfaces.css`. Le sezioni possono importare il proprio CSS.

`tokens.css` definisce i temi dark e light. Usare token semantici, non colori di testo fissati per il solo tema scuro:

- Superfici e testo: `--bg-color`, `--surface-color`, `--surface-light`, `--text-main`, `--text-muted`, `--glass-border`.
- Azioni e relativi colori leggibili: `--primary-color`/`--on-primary`, `--accent-color`/`--on-accent`, `--warning-color`/`--on-warning`, `--success-color`/`--on-success`, `--danger-color`/`--on-danger`.
- Grafici e mappa: `--chart-grid`, `--muscle-base`, `--muscle-outline`, `--muscle-active`, `--muscle-recent`, `--muscle-pain`.

La scelta `system | light | dark` è una preferenza del dispositivo salvata best-effort nella sola chiave `logbook:appearance:v1`. `index.html` carica `public/appearance.js` e `public/appearance.css` prima del bundle React: lo script imposta il tema e il CSS colora la pagina già al primo disegno.
La splash di caricamento segue il tema risolto ed è esclusivamente in bianco e nero: in tema scuro usa sfondo nero, mascotte e scritta bianche; in tema chiaro usa sfondo bianco, mascotte e scritta nere, senza riquadri cromatici attorno all'SVG. Il titolo di caricamento è intenzionalmente “CARICAMENT” in maiuscolo grassetto, seguito da uno spinner circolare che rappresenta la O finale; lo spinner ruota senza pulsazioni o bagliori e diventa una O ferma con le preferenze di movimento ridotto.
Il markup bootstrap di `index.html` e gli stati React bloccanti/lazy usano le stesse classi `brand-loading-screen*` definite in `public/appearance.css`; il componente React canonico è `src/components/UI/BrandLoadingScreen.tsx`.
La variante `content` mantiene esattamente proporzioni, spaziatura, testo e spinner della variante fullscreen e riduce uniformemente l'intero gruppo, centrandolo nell'area utile sopra la bottom navigation; non ridimensionare separatamente mascotte o testo.
La mascotte condivide fra bootstrap e React un limite di larghezza e altezza utile: anche su viewport basse/orizzontali immagine e wordmark devono restare interamente visibili e centrati. Il limite responsive precede la scala uniforme della variante content.
Entrambe le varianti sono overlay fissi e non scrollabili: durante la loro presenza il documento non deve poter scorrere, mentre la variante `content` lascia accessibile la bottom navigation. `useAppearanceStore` ascolta le variazioni del sistema e delle altre schede. **MUST:** non mettere questa scelta in `UserData`, nel backend o nei backup.
Se lo storage non è scrivibile, il tema scelto resta applicato per la sessione e la UI comunica il limite.

**MUST:** i token critici del tema duplicati nel CSS di bootstrap `public/appearance.css` devono restare coerenti con i corrispondenti token runtime in `src/styles/tokens.css`, sia per dark sia per light e per la preferenza di sistema. Quando cambia uno dei due file, verificare anche l'altro: sfondo, superfici, testo, colori delle azioni, bordi e `color-scheme` devono restare coerenti fra bootstrap e app montata. La splash di caricamento è anch'essa theme-aware e deve mantenere piena continuità cromatica con il tema risolto.

## Tipografia

La scala tipografica ha come fonte canonica `src/styles/tokens.css`. Per il primo disegno, `public/appearance.css` ne replica i token, che devono restare identici fra bootstrap e runtime. **MUST:** usare `--font-size-body` per testo normale, `--font-size-secondary` per testo secondario, `--font-size-meta`/`--font-size-micro` per metadati e badge, e `--font-size-control`, `--font-size-section`, `--font-size-page` per titoli nella corretta gerarchia. Dati numerici e timer usano soltanto i token display/timer dedicati. Il marchio nella schermata iniziale e nel dialogo guest usa `--font-size-brand-title`, peso 800, adattato alla larghezza senza spezzare il nome; non si applica a normali titoli di pagina.

- **MUST:** una stessa funzione visiva mantiene lo stesso token fra pagine: titoli di riga/card = `--font-size-control`, descrizioni = `--font-size-body`, metadati = `--font-size-meta`/`--font-size-secondary`. Non introdurre `fontSize` numerici inline o dimensioni arbitrarie; la misura di 16 px per input/select/textarea iOS è un'eccezione intenzionale descritta nella sezione accessibilità.
- **MUST:** nessun testo informativo ordinario scende sotto 12 px; i token display non sostituiscono il testo discorsivo.
- **SHOULD:** preferire classi/selector semantici e token, senza creare nuove misure per replicare una singola schermata.

## Layout, controlli e accessibilità

- **MUST:** controlli principali e navigazione con area di tocco almeno 44×44 px; mantenere il rispetto delle safe area e uno spazio in fondo ai contenuti sopra la barra fissa.
- **MUST:** la schermata di accesso ha un unico scorrimento verticale sull'overlay (inclusi tastiera mobile, zoom e registrazione), senza tagliare il titolo o annidare scroll nella card. Il titolo TheLogBook e la card mantengono le stesse posizioni iniziali passando tra accesso e registrazione; l'overlay dedicato ancora il contenuto in alto, nel rispetto della safe area. Il selettore Accedi/Registrati indica la modalità senza competere cromaticamente con l'azione primaria; la modalità senza account rimane un'azione secondaria evidente con la nota sui dati locali **all'interno dello stesso pulsante**, leggibile e associata anche per le tecnologie assistive. Le etichette dei campi rimangono visibili durante la digitazione.
- **MUST:** nella schermata iniziale di accesso e registrazione non esporre il marchio del fornitore di autenticazione; usare azioni orientate all'utente, lasciando invariati il flusso ospitato e le informative sui fornitori.
- **MUST:** i documenti legali aperti dalla schermata di accesso nella PWA si leggono nel dialogo interno, senza perdere le scelte di registrazione né navigare via dalla sessione corrente. Su mobile il documento occupa la viewport, con chiusura sempre raggiungibile, safe area e scorrimento del solo contenuto; ripristinare il focus al link di origine. Gli URL pubblici `/privacy`, `/terms` e `/about` restano documenti statici indipendenti, con ritorno esplicito a `/` sempre visibile anche senza i controlli del browser o JavaScript.
- **MUST:** la PWA non deve bloccare una singola orientazione dello schermo salvo una necessità essenziale documentata e testata; il manifest corrente lascia l'orientazione al dispositivo/utente.
- **MUST:** input, select e textarea a `font-size: 16px !important` dove applicabile per evitare lo zoom automatico di iOS Safari.
- **MUST:** usare nomi accessibili, stato e focus visibile per tab, menu, dialoghi, mappe interattive e pulsanti a icona. `SubNav<T>` fornisce il pattern condiviso dei tab.
- **MUST:** il dettaglio dello Storico Dati acquisisce e trattiene il focus, chiude con Esc e restituisce il focus al comando di origine ancora presente. Blocca lo scroll sottostante e mantiene tutte le azioni sopra navigazione fissa e indicatori di stato; il contenuto lungo scorre dentro la scheda senza nascondere chiusura e modifica.
- **MUST:** layout, overflow orizzontale, indicatori di bordo e stile base di `SubNav<T>` vivono esclusivamente in `src/styles/sub-nav.css`; i CSS delle singole sezioni non devono ridefinire `.sub-nav*`. Questo mantiene identici scroll e comportamento fra Allenamento, Nutrizione, Dati e future sezioni.
- **NOTE:** `@axe-core/playwright` protegge automaticamente stati rappresentativi e un progetto WebKit/Mobile Safari mirato, ma non sostituisce verifica manuale di tastiera, focus, screen reader e comportamento iOS reale.
- **SHOULD:** usare classi e token per gli stili statici; lasciare inline solo valori realmente dinamici o codice legacy non ancora migrato. Preferire `rem` per le dimensioni che devono seguire le preferenze di carattere; il valore di 16 px degli input è un'eccezione intenzionale.
- **SHOULD:** applicare `min-width: 0` ai figli di layout flex/grid soggetti a overflow e controllare le viewport da 320 px in su.
- **MUST:** testo rivolto all'utente in sentence case italiano, salvo sigle, nomi propri, marchi e il wordmark maiuscolo della splash di caricamento. Icone UI `lucide-react` di norma da 20 o 24 px.

## Stato React, dialoghi e schede mantenute vive

- **MUST:** dialoghi tramite `GlobalDialog`/`useDialogStore`, senza `window.alert`/`window.confirm`; preferire superfici inline/full-screen per editor mobili complessi.
- **MUST:** i selettori Zustand non creano nuove referenze a ogni render. Nelle schede mantenute vive sotto `Suspense`, preservare `style={{ display: ... }}`; l'attributo HTML `hidden` richiede una migrazione esplicitamente testata.
- **MUST:** recovery e render React non mutano lo store globale. `useRef(initialValue)` non è lazy initialization: preservare owner/session fencing e commit React per bozze device-critical.

## PWA, Service Worker e icone

- `@unplugin-pwa/vite` usa `buildSW` e il Service Worker classico `/sw.js`, con manifest e scope alla radice `/`. Le icone con parametro `?v` restano nel manifest, mentre il precache usa i file senza query per evitare lookup inesistenti nel build.
- La sorgente vettoriale approvata `assets/brand/thelogbook-icon-master.svg` è canonica; `scripts/resize_icons.mjs` pubblica la copia scalabile `public/icon.svg` e genera direttamente dal master favicon, Apple touch, PNG PWA, variante maskable e card social PNG lossless. Quando cambia l'artwork, i riferimenti HTML/manifest devono cambiare revisione per invalidare le cache degli icon consumer.
- Il manifest deve mantenere gli asset PNG standard 192×192 e 512×512 richiesti per la compatibilità/installabilità, la copia SVG scalabile `icon.svg` con `sizes: any` e il dedicato `icon-maskable-512.png` per `purpose: maskable`; evitare duplicati semantici oltre queste varianti necessarie.
- **MUST:** una modifica all'icon pipeline va verificata attraverso build/gate, non solo guardando il file sorgente.
- **MUST:** il reload/update della PWA rispetta il reload barrier di persistenza prima di applicare una nuova versione.

**Comportamento montato:** `src/sw.ts` precachea gli asset del build e risolve le navigazioni SPA (anche le scorciatoie `/?tab=training` e `/?tab=nutrition`) tramite `/index.html` quando è disponibile la copia offline. Le route HTTP `/api/auth/*`, `/v1/*`, lo spazio `/__/` e le pagine pubbliche autonome (`about`, `privacy`, `terms`, `verifica-accesso`) sono escluse dal fallback SPA: una risposta offline della shell non deve simulare un callback OAuth o un successo API. Il Service Worker non riproduce il journal né garantisce sincronizzazione a PWA sospesa o chiusa.

**Aggiornamento e installazione:** il prompt `ReloadPrompt` richiede un'azione esplicita, verifica l'attivazione del worker e ricontrolla `prepareForReload()` prima della navigazione; un'altra scheda che riceve `controllerchange` non può ricaricarsi automaticamente. Il pulsante di installazione appare soltanto se il browser emette `beforeinstallprompt`; su iPhone/iPad `KindeAccountEntry` e Impostazioni illustrano il percorso manuale Safari «Condividi → Aggiungi alla schermata Home». Il manifest o `display-mode: standalone` non dimostrano l'installazione né la durabilità dei dati.

**Funzioni dipendenti dal dispositivo:** `src/main.tsx` invoca `requestDurableStorage()` (`src/lib/storageStatus.ts`), che tenta `navigator.storage.persisted()`/`persist()` e pubblica l'esito in Impostazioni → Diagnostica archiviazione. La richiesta non garantisce il permesso, la conservazione dei dati o il recupero se il profilo del browser viene eliminato. Durante l'allenamento attivo `WorkoutSessionEditor` usa `useWakeLock()` come tentativo *best-effort* di tenere lo schermo acceso: API assente, rifiuto del sistema operativo, sospensione e ritorno in foreground non assicurano l'acquisizione continuativa. Non presentare il wake lock come una garanzia di non sospensione o di salvataggio.

**MUST:** il banner globale distingue una release pubblicata da un aggiornamento applicato. Controllo di rete al mount, al ritorno visibile, al ritorno del focus anche senza cambio di visibilità, ripristino `pageshow` da BFCache, riconnessione, cambio controller e ogni dieci minuti se la pagina è visibile; richieste concorrenti accorpate, ricerca manuale guest/account sullo stesso boundary. Chiudere l'avviso invalida i risultati pendenti; la rilevazione non ricarica mai automaticamente. Conservare il rilevamento nativo del Service Worker come segnale indipendente. Prima del reload controllato verso una release nota, verificare l'identità della shell HTML installata senza confonderla con quella pubblicata; la ricerca manuale confermata può anche ritirare un avviso obsoleto. Ogni azione di aggiornamento (anche da un segnale waiting nativo) riconferma la release di rete se disponibile; se una nuova release sostituisce quella mostrata, aggiornare il target e non attivare un Worker incompatibile. L'utente può annullare la verifica di rete senza riaprire l'avviso per un risultato tardivo. Durante l'aggiornamento distinguere verifica, ricerca/download, installazione, attivazione e controllo finale dei dati secondo lo stato realmente osservato, senza percentuali stimate. L'attesa ordinaria usa testo neutro; soltanto un errore effettivo usa il colore di pericolo e consente di riprovare.

Per errori, protezioni owner/epoch e seconda barriera di reload il contratto autorevole resta [Storage e sincronizzazione](storage-and-sync.md#pwa-update-barrier).

## Verifica

- **MUST:** durante i refactor dei token, controllare la sintassi CSS e che ogni custom property utilizzata sia definita o abbia un fallback deliberato.
- **VERIFY:** testare light/dark e preferenza di sistema, caricamento iniziale senza flash, cambio di tema e indisponibilità dello storage; confrontare i token critici di `public/appearance.css` e `src/styles/tokens.css` dopo ogni modifica alla palette.
- **VERIFY:** controllare navigazione, timer sticky, report e mappa muscolare su viewport strette e desktop. Playwright WebKit è una verifica preventiva; la PWA installata su iPhone richiede accettazione reale sul dispositivo.
