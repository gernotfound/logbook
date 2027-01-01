import React, { useId, useRef } from 'react';
import { X } from 'lucide-react';
import { useScrollLock } from '../hooks/useScrollLock';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';

export const PrivacyPolicy: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  useScrollLock();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  useModalFocusTrap({ containerRef: dialogRef, initialFocusRef: closeButtonRef, onEscape: onClose });
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="legal-document-overlay" style={{ zIndex: 100000 }}>
      <div className="legal-document-sheet">
        <div className="legal-document-header">
          <div>
            <h2 id={titleId} style={{margin: 0,color: 'var(--text-main)'}}>
              Informativa sulla privacy
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
              Versione 2.5.0 · In vigore dal 24 dicembre 2026 · Revisione 6 del 1 gennaio 2027
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Chiudi informativa"
          >
            <X size={20} aria-hidden="true" />
            <span>Chiudi</span>
          </button>
        </div>

        {/* Body scrollabile */}
        <div className="legal-document-content">
          <p>TheLogBook è un'applicazione web progressiva per allenamento, nutrizione e misurazioni corporee. Questa informativa descrive quali dati sono trattati, per quali finalità, per quanto tempo e come puoi esercitare i tuoi diritti.</p>

          <Section title="Titolare e contatti">
            <p>Il titolare del trattamento è <strong>Gerardo Califano</strong>, persona fisica che mette a disposizione gratuitamente TheLogBook. Per informazioni sul servizio e per esercitare i diritti relativi ai dati personali puoi scrivere a <a href="mailto:thelogbook.privacy@gmail.com">thelogbook.privacy@gmail.com</a>.</p>
            <p>TheLogBook è un progetto personale e amatoriale, gestito da una sola persona e non da un'azienda. Nonostante le misure di protezione adottate, possono verificarsi errori, interruzioni o perdita di dati: ti consigliamo di esportare periodicamente quelli importanti. Questo non riduce i tuoi diritti né gli obblighi del titolare in materia di protezione dei dati personali.</p>
            <p>TheLogBook è riservato ai maggiorenni (18 anni o più). È un diario di registrazione e monitoraggio delle attività e dei progressi, senza finalità mediche, diagnostiche o terapeutiche. È rivolto principalmente alle persone che vivono in Italia, senza escludere l'accesso dall'estero.</p>
            <p>Non è stato designato un responsabile della protezione dei dati (DPO): per ogni questione relativa ai dati personali il riferimento è il titolare.</p>
          </Section>

          <Section title="Dati trattati e finalità">
            <h3 style={h3Style}>Modalità ospite</h3>
            <p>Senza account, allenamenti, alimentazione, misurazioni, routine, bozze e preferenze sono conservati sul dispositivo; i contenuti fitness non sono inviati a un archivio cloud. La visita al sito comporta comunque il trattamento dei dati tecnici necessari a erogare e proteggere il servizio.</p>
            <h3 style={h3Style}>Registrazione, email e accesso con Google</h3>
            <p>Con un account trattiamo identificativo utente, email, stato di verifica, informazioni di autenticazione e sessione e metadati necessari a gestire l'accesso e prevenire gli abusi. Kinde gestisce email/password, verifica dell'email e recupero delle credenziali. Registriamo la dichiarazione di maggiore età, le scelte relative ai Termini e al consenso, le rispettive versioni e le date necessarie a documentarle.</p>
            <p>La creazione di un account è riservata alle persone invitate dal gestore e richiede un codice invito personale, verificato online quando lo inserisci. La modalità ospite e l'accesso a un account già creato non richiedono un codice. Conserviamo un'impronta del codice che non permette di risalire al codice, i suoi ultimi quattro caratteri e le date di creazione, primo inserimento, eventuale revoca e collegamento all'account. Se crei un account, il codice è collegato al suo identificativo pseudonimo. Questi dati servono a gestire le registrazioni e a impedire il riutilizzo del codice; restano anche dopo la cancellazione dell'account, finché servono a questo scopo, e il titolare ne verifica la necessità ogni anno. Il codice completo può restare per un periodo limitato nel registro tecnico di Cloudflare della sua creazione.</p>
            <p>Se scegli Google Sign-In, Google comunica a Kinde i dati essenziali dell'identità autorizzati per l'accesso, tra cui l'identificatore univoco, l'email e, se disponibili, nome e immagine del profilo. L'accesso non autorizza TheLogBook a leggere i messaggi Gmail, i file Google Drive o i contatti.</p>
            <p>I dati del diario provengono dalle informazioni che inserisci o importi. I dati di accesso provengono da te e dai servizi di autenticazione utilizzati; le informazioni tecniche sono generate dall'uso del servizio. Quando ci contatti trattiamo il tuo recapito, il contenuto del messaggio e le informazioni necessarie per gestire la richiesta.</p>
            <p>La modalità ospite è utilizzabile anche senza connessione quando l'app è disponibile sul dispositivo. Le funzioni fitness con account richiedono invece una connessione a Internet e una sessione verificata, salvo le funzioni utilizzabili anche senza rete, come la sessione di allenamento. È consentita una sola sessione applicativa per account, utilizzabile in più schede dello stesso browser. Un nuovo accesso verificato sostituisce la sessione precedente.</p>
            <p>Ciò che inserisci con un account resta cifrato soltanto sul dispositivo finché il server non ne conferma il salvataggio: vale per le bozze, per i salvataggi interrotti e per ciò che registri senza connessione. I salvataggi avviati e gli allenamenti terminati senza rete vengono inviati automaticamente quando la connessione è di nuovo verificata, anche dopo un nuovo accesso dallo stesso dispositivo se la sessione era scaduta o era stata sostituita. Fino alla conferma questi dati non sono disponibili su altri dispositivi e non sono recuperabili se esci dall'account, cancelli i dati del browser o perdi il dispositivo.</p>
            <p>Quando esci dall'account, l'app elimina da quel dispositivo i dati dell'account, comprese le bozze e le modifiche non ancora salvate online, e la chiave che li decifra; se ci sono modifiche non salvate ti avvisa prima. Se l'eliminazione viene interrotta, è completata alla riapertura dell'app con la connessione attiva. I dati salvati online restano nel tuo account. Se il trasferimento del diario ospite non è ancora concluso, le copie cifrate necessarie a completarlo restano sul dispositivo. Una sessione scaduta o sostituita non elimina questi dati. Sul dispositivo possono restare indicazioni tecniche senza contenuti del diario.</p>
            <p>Per consentire l'uso senza connessione, dopo ogni verifica online il dispositivo conserva una prova tecnica della sessione, del consenso e della loro scadenza. Fino a quella scadenza, chi può usare il tuo browser può aprire le funzioni utilizzabili senza rete, con i dati del diario che mostrano. L'uscita dall'account o la revoca del consenso su quel dispositivo interrompono subito questa possibilità; se avvengono da un altro dispositivo, hanno effetto al ritorno della connessione.</p>
            <p>Se nel frattempo i dati sul server sono cambiati, le modifiche che riguardano dati diversi vengono unite; sullo stesso dato prevale l'ultima modifica scritta, secondo l'ora del server, e l'altro valore viene sostituito senza avviso e senza possibilità di recupero. Le bozze non ancora salvate, diverse dall'allenamento in corso, possono essere eliminate senza avviso se i dati sul server sono cambiati o se un nuovo accesso ha sostituito la sessione.</p>
            <p>Il trasferimento del diario ospite verso un nuovo account richiede una scelta espressa. Il consenso sanitario dell'ospite non viene trasferito automaticamente all'account.</p>
            <h3 style={h3Style}>Dati fitness e salute</h3>
            <p>Puoi registrare informazioni del profilo (ad esempio data di nascita, altezza e genere), allenamenti, esercizi, serie, carichi, ripetizioni, programmi, alimenti, pasti, obiettivi nutrizionali, peso, composizione corporea, circonferenze, sonno, fatica, dolori, recupero e annotazioni. In base al contenuto e al contesto queste informazioni possono rivelare dati relativi alla salute.</p>
            <p>Per gli account, i dati fitness confermati dal server sono conservati in forma cifrata presso Cloudflare. Trattiamo anche le informazioni tecniche necessarie a proteggere i dati, verificare i salvataggi, recuperare le modifiche interrotte, documentare il consenso e gestire le cancellazioni. I dati del diario non vengono venduti. Non condividiamo gli archivi fitness con altri utenti, allenatori o palestre attraverso il servizio e non li utilizziamo per pubblicità personalizzata. Non utilizziamo i dati personali per finalità commerciali, profilazione commerciale o addestramento di sistemi di intelligenza artificiale. Puoi scegliere di esportare e condividere contenuti mediante file.</p>
            <h3 style={h3Style}>Sicurezza e dati tecnici</h3>
            <p>Per distinguere le persone dai programmi automatici, Cloudflare può sottoporre a verifica le richieste relative all'account, compreso il controllo della sessione nella schermata iniziale. In tal caso il browser carica Cloudflare Turnstile, che tratta indirizzo IP, caratteristiche tecniche della connessione cifrata, tipo di browser e sito di provenienza. Di norma la verifica è automatica; talvolta può essere richiesta una conferma. I contenuti del diario non sono usati per la verifica. Un dispositivo già in modalità ospite usa il diario senza questa verifica.</p>
            <p>Cloudflare e Kinde possono trattare indirizzi IP, informazioni sulle richieste, eventi di autenticazione e registri tecnici per erogazione e sicurezza. Per conoscere l'andamento del servizio e dimensionare le risorse, il gestore può consultare esclusivamente le statistiche aggregate di base già disponibili nei pannelli dei fornitori: traffico e stime di visitatori per Cloudflare, account registrati e attivi per Kinde. Non aggiungiamo strumenti di tracciamento delle visite, cookie statistici o script di analisi nel browser. Non utilizziamo strumenti di analisi comportamentale o profilazione pubblicitaria. Non inviamo automaticamente a servizi esterni report degli errori dell'applicazione. Per gestire l'inattività registriamo, associati all'account, gli istanti del primo e dell'ultimo utilizzo autenticato rilevato online. A tale scopo non conserviamo una cronologia delle singole interazioni, il contenuto dei tasti premuti o i movimenti del puntatore.</p>
          </Section>

          <Section title="Basi giuridiche">
            <ul style={ulStyle}>
            <li><strong>Servizio e account:</strong> esecuzione del rapporto richiesto dall'utente, art. 6, par. 1, lett. b GDPR, limitatamente ai trattamenti necessari per accesso, diario, conservazione, recupero e assistenza richiesta.</li>
            <li><strong>Dati relativi alla salute:</strong> per le informazioni che rivelano salute, oltre alla base applicabile ai sensi dell'art. 6, consenso esplicito e separato, art. 9, par. 2, lett. a GDPR. Senza questo consenso le funzioni fitness non sono disponibili.</li>
            <li><strong>Sicurezza e prevenzione degli abusi:</strong> legittimo interesse a proteggere utenti, account, dati e infrastruttura e a riservare gli account alle persone invitate, art. 6, par. 1, lett. f GDPR, limitato a quanto necessario e proporzionato.</li>
            <li><strong>Statistiche aggregate di base:</strong> legittimo interesse a conoscere l'utilizzo del servizio e adeguare le risorse, art. 6, par. 1, lett. f GDPR, per i trattamenti personali sottostanti imputabili al gestore, nei limiti della necessità e proporzionalità.</li>
            <li><strong>Cancellazione per inattività o disposta dal gestore e relative prove:</strong> esecuzione del rapporto e dei Termini, art. 6, par. 1, lett. b GDPR, e legittimo interesse a non conservare account inutilizzati, far rispettare i Termini, documentare le operazioni e impedire il ripristino di dati cancellati, art. 6, par. 1, lett. f GDPR. Se queste prove rivelano informazioni sulla salute, sono trattate soltanto quando necessario per accertare, esercitare o difendere un diritto, art. 9, par. 2, lett. f GDPR.</li>
            <li><strong>Consensi, diritti e obblighi legali:</strong> art. 6, par. 1, lett. c GDPR nella misura necessaria per documentare le scelte, rispondere alle richieste e rispettare gli obblighi applicabili; eventuale tutela di diritti sulla base e nei limiti previsti dalla legge.</li>
            </ul>
            <p>Le singole annotazioni del diario sono facoltative. Senza i dati indispensabili all'autenticazione non è possibile usare l'account; senza il consenso sanitario non è possibile usare le funzioni fitness. La revoca non pregiudica la liceità dei trattamenti effettuati prima di essa.</p>
          </Section>

          <Section title="Archivi locali, cifratura ed esportazioni">
            <p>Gli archivi fitness locali e i contenuti sincronizzati sono protetti con cifratura. La protezione non costituisce <strong>cifratura end-to-end</strong>. Componenti autorizzati del servizio possono gestire le chiavi necessarie al funzionamento, alla conservazione, al recupero e alla cancellazione dei dati. Nessuna protezione elimina ogni rischio, in particolare in caso di compromissione del dispositivo o delle credenziali.</p>
            <p>Le esportazioni JSON e CSV, se scaricate, sono file leggibili in chiaro e possono contenere dati relativi alla salute. Custodiscili in modo sicuro e condividili soltanto con destinatari di tua scelta. Il recupero di dati presenti soltanto sul dispositivo dipende dalla disponibilità dell'archivio locale.</p>
          </Section>

          <Section title="Cookie e archiviazione locale">
            <p>TheLogBook utilizza cookie e strumenti di archiviazione del browser necessari a fornire e proteggere il servizio richiesto. Per gli strumenti strettamente necessari non è richiesto un consenso separato ai sensi dell'art. 122 del Codice in materia di protezione dei dati personali. Non utilizziamo cookie o altri strumenti di tracciamento per pubblicità, profilazione o statistiche aggiuntive delle visite. Il consenso sanitario riguarda un trattamento distinto.</p>
            <ul style={ulStyle}>
            <li><strong>__Host-logbook_session</strong> e <strong>__Host-logbook_csrf</strong>: identificazione della sessione e protezione delle richieste; durata nel browser: 7 giorni dall'accesso. Una sessione revocata non consente l'accesso anche se il cookie è ancora presente.</li>
            <li><strong>__Host-logbook_oauth</strong>: protezione del passaggio al servizio di autenticazione, 10 minuti.</li>
            <li><strong>__Host-logbook_oauth_claim</strong>: completa l'accesso dopo il ritorno dal servizio di autenticazione, 10 minuti.</li>
            <li><strong>__Host-logbook_oauth_p</strong> seguito dal numero del tentativo: conserva i dati dell'accesso più recente se un ritorno precedente arriva in ritardo, 10 minuti.</li>
            <li><strong>__Host-logbook_delete_oauth</strong>: protezione della verifica di identità per la cancellazione dell'account, 5 minuti.</li>
            <li><strong>__Host-logbook_delete_receipt</strong>: consultazione dello stato della cancellazione, 45 giorni.</li>
            <li><strong>__Host-logbook_invite</strong>: contiene il codice invito inserito, per completare la creazione dell'account, 7 giorni.</li>
            <li><strong>cf_clearance</strong>: impostato da Cloudflare dopo una verifica superata, per non ripeterla a ogni richiesta. La verifica vale di norma 4 ore, fino a un'ora in più per le richieste inviate dall'app già aperta; poi può esserne necessaria una nuova.</li>
            </ul>
            <p>IndexedDB, localStorage, sessionStorage e la cache della PWA sono utilizzati per archivi e bozze locali, preferenze, sicurezza e funzionamento dell'applicazione. I dati possono restare sul dispositivo fino all'eliminazione nell'app o nel browser, salvo scadenze specifiche. Rimuovere o bloccare questi strumenti può impedire il funzionamento del servizio o causare la perdita dei dati locali.</p>
            <p>Le pagine di autenticazione esterne possono utilizzare propri cookie. Per informazioni consulta le informative dei rispettivi fornitori: <a href="https://kinde.com/privacy-policy/">Kinde</a> e <a href="https://policies.google.com/privacy?hl=it">Google</a>.</p>
          </Section>

          <Section title="Conservazione, inattività e cancellazione">
            <p>I dati ospite restano sul dispositivo fino alla loro eliminazione nell'app o nel browser. La revoca del consenso sanitario avvia la cancellazione locale; se la rimozione non è completata, le funzioni fitness restano sospese. I dati necessari all'account e i contenuti fitness autorizzati sono conservati per la durata del rapporto, salvo revoca, cancellazione o inattività.</p>
            <p>La cancellazione automatica dell'account può essere avviata dopo <strong>12 mesi senza attività autenticata rilevata online</strong>, senza email preventiva. Se non è mai stato registrato un utilizzo, il termine decorre dalla creazione verificata dell'account; altrimenti dall'ultima attività registrata. Un nuovo utilizzo autenticato del servizio rinnova il termine. Le operazioni automatiche in background e il solo mantenimento della connessione non lo rinnovano. Una sessione applicativa ancora valida impedisce l'avvio della cancellazione. La modalità ospite non è soggetta a questa scadenza. In caso di cessazione definitiva del servizio, il gestore cerca di informare preventivamente gli utenti e consentire il recupero dei dati quando possibile. La chiusura può anche essere improvvisa; i dati sotto il controllo del gestore sono eliminati quando non più necessari, fatti salvi gli obblighi di conservazione previsti dalla legge.</p>
            <p>La cancellazione per inattività è automatica e dipende soltanto dal tempo trascorso dall'ultimo utilizzo: non valuta caratteristiche personali né il contenuto del diario. La conseguenza è l'eliminazione definitiva dell'account e dei dati conservati online. Per evitarla è sufficiente accedere e utilizzare il servizio prima della scadenza. Puoi scrivere al titolare per ottenere chiarimenti, chiedere un intervento umano, esprimere la tua opinione o contestare la decisione; la sola email non rinnova il termine e, a cancellazione completata, i dati non possono essere ripristinati.</p>
            <p>Se revochi il consenso per i dati relativi alla salute da Impostazioni → Privacy, le funzioni fitness vengono sospese. Per gli account, la revoca comunicata al server avvia automaticamente la cancellazione dei dati fitness e delle relative chiavi cloud. L'identità di accesso rimane attiva, salvo cancellazione separata o inattività. Se sei offline, la revoca impedisce subito l'accesso locale alle funzioni fitness; per avviare la cancellazione sul server occorre comunicare la revoca non appena è disponibile una connessione e, se necessario, confermarne nuovamente l'invio. In modalità ospite la revoca avvia la cancellazione dei dati locali pertinenti. Una nuova attivazione richiede il completamento della cancellazione e un nuovo consenso.</p>
            <p>Prima di revocare il consenso puoi esportare facoltativamente i dati; l'esportazione non è una condizione per esercitare il diritto di revoca. Puoi richiedere separatamente la cancellazione dell'account. Una richiesta in elaborazione non equivale a una cancellazione completata.</p>
            <p>Il gestore può disporre la cancellazione di un account, e dei relativi dati, su richiesta dell'utente, per violazione dei Termini o per altri motivi compatibili con i Termini e con la legge. L'accesso è bloccato subito. Salvo che la cancellazione sia stata chiesta dall'utente, l'eliminazione inizia dopo 7 giorni, durante i quali il gestore può annullarla. In questo caso il gestore ti avvisa via email del blocco e del motivo e, entro gli stessi 7 giorni, puoi chiedergli una copia dei tuoi dati. Il gestore conserva un registro di queste operazioni con un identificativo pseudonimo dell'account, il motivo, le date e l'esito, senza email né contenuti del diario. Per chiedere chiarimenti o contestare la decisione puoi usare i contatti del titolare indicati in questa informativa.</p>
            <p>I principali periodi e criteri di conservazione sono:</p>
            <ul>
            <li><strong>Sessioni:</strong> ogni accesso è valido per 7 giorni; le registrazioni tecniche delle sessioni scadute non consentono l'accesso e sono eliminate con l'account.</li>
            <li><strong>Istanti del primo e dell'ultimo utilizzo:</strong> fino alla cancellazione dell'account.</li>
            <li><strong>Contenuti del diario e chiavi cloud:</strong> fino alla revoca del consenso, alla cancellazione dell'account o alla scadenza per inattività.</li>
            <li><strong>Copie tecniche del database:</strong> Cloudflare consente il ripristino dei database per un massimo di 7 giorni; trascorso questo periodo i dati cancellati non sono più recuperabili da tali copie.</li>
            <li><strong>Prove di consenso, revoca e cancellazione, registro delle cancellazioni disposte dal gestore e blocchi contro il ripristino:</strong> identificativo pseudonimo, versioni dei documenti, date ed esiti, senza email né contenuti del diario. Sono conservati anche dopo la cancellazione, finché servono a dimostrare le scelte e le operazioni eseguite, a tutelare diritti e a impedire che dati cancellati vengano ripristinati; il titolare ne verifica la necessità ogni anno.</li>
            <li><strong>Identità presso Kinde:</strong> eliminata dal servizio attivo con la cancellazione dell'account; le copie di backup cifrate, conservate nell'Unione europea, restano fino alla scadenza del relativo backup.</li>
            </ul>
            <p>I registri minimi necessari a documentare le operazioni, garantire la sicurezza e impedire il ripristino di dati cancellati sono conservati separatamente dai contenuti fitness per il tempo necessario alle finalità e agli obblighi applicabili. Log e copie tecniche dei fornitori seguono cicli di conservazione distinti; la cancellazione dai sistemi in uso non equivale all'immediata rimozione di ogni copia tecnica. I file già esportati e le copie su dispositivi che non si riconnettono non possono essere cancellati a distanza.</p>
            <p>Le comunicazioni privacy sono conservate per gestire la richiesta e documentarne l'esito e sono eliminate entro 12 mesi dalla sua chiusura, salvo ulteriori obblighi di legge o esigenze concrete di tutela dei diritti.</p>
          </Section>

          <Section title="Fornitori e trasferimenti internazionali">
            <ul style={ulStyle}>
            <li><strong>Cloudflare, Inc. (Stati Uniti):</strong> distribuzione dell'applicazione, protezione delle richieste, API e database D1, in qualità di responsabile del trattamento. Per la verifica contro i programmi automatici Cloudflare agisce come responsabile; tratta inoltre gli stessi dati tecnici come titolare autonomo, in base al proprio legittimo interesse, per migliorare il riconoscimento dei programmi automatici, secondo la <a href="https://www.cloudflare.com/turnstile-privacy-policy/">informativa di Turnstile</a>. I database applicativi e di recupero sono configurati in giurisdizione UE; questo non significa che l'intera rete, i log o tutti i trattamenti collegati siano limitati all'UE.</li>
            <li><strong>Kinde Australia Pty Ltd (Australia):</strong> gestione dell'identità, delle credenziali, delle sessioni, della verifica dell'email e del recupero dell'accesso, in qualità di responsabile del trattamento. I dati degli utenti sono ospitati in Irlanda. Kinde si avvale anche di Amazon Web Services (AWS); le email di autenticazione sono inviate tramite servizi AWS in Australia.</li>
            <li><strong>Google:</strong> accesso facoltativo con Google e servizio Gmail utilizzato per ricevere richieste di assistenza e privacy. I due trattamenti sono distinti; in entrambi Google tratta i dati anche come titolare autonomo, secondo la propria <a href="https://policies.google.com/privacy?hl=it">informativa</a>.</li>
            </ul>
            <p>Alcuni dati di identità, corrispondenza e metadati tecnici possono essere trattati al di fuori dello Spazio economico europeo, anche in Australia o negli Stati Uniti.</p>
            <p>Garanzie per i trattamenti svolti fuori dallo Spazio economico europeo: per Cloudflare, il Data Privacy Framework UE-USA e, in subordine, le clausole contrattuali tipo approvate dalla Commissione europea, come previsto dal suo <a href="https://www.cloudflare.com/cloudflare-customer-dpa/">accordo sul trattamento dei dati</a>; per Google, il Data Privacy Framework e le altre garanzie descritte nella pagina sui <a href="https://policies.google.com/privacy/frameworks?hl=it">trasferimenti di dati</a>. Per i propri trattamenti, Kinde mette a disposizione un accordo sul trattamento dei dati che comprende le clausole contrattuali tipo.</p>
            <p>Puoi contattare il titolare per informazioni sui trasferimenti e per richiedere copia delle garanzie applicabili. I dati possono inoltre essere comunicati alle autorità competenti quando richiesto dalla legge.</p>
          </Section>

          <Section title="Diritti dell'interessato">
            <p>Nei casi previsti dal GDPR puoi esercitare i diritti di accesso, rettifica, cancellazione, limitazione e portabilità e revocare il consenso relativo alla salute in qualsiasi momento. Il diritto di accesso comprende la copia dei dati personali e le informazioni sui relativi trattamenti. Le esportazioni del diario non sostituiscono necessariamente una richiesta di accesso. Il diritto alla portabilità comprende, quando applicabile, la trasmissione diretta a un altro titolare se tecnicamente fattibile.</p>
            <p><strong>Diritto di opposizione:</strong> puoi opporti in qualsiasi momento ai trattamenti fondati sul legittimo interesse per motivi connessi alla tua situazione particolare. Il titolare interrompe tali trattamenti salvo che dimostri motivi legittimi cogenti prevalenti o la necessità di accertare, esercitare o difendere un diritto in sede giudiziaria, nei limiti dell'art. 21 GDPR.</p>
            <p>Puoi correggere i dati modificabili, esportare i dati disponibili, revocare il consenso dalle impostazioni ed eliminare separatamente l'account. Puoi esercitare i diritti anche se non riesci ad accedere all'applicazione, scrivendo a <a href="mailto:thelogbook.privacy@gmail.com">thelogbook.privacy@gmail.com</a>. Evita di inviare dati sanitari, copie di archivi o altri allegati sensibili via email: descrivi soltanto la richiesta e le informazioni minime necessarie. Il titolare risponde alle richieste relative ai diritti nei termini previsti dall'art. 12 GDPR, senza ingiustificato ritardo e di regola entro un mese dalla ricezione. Nei casi previsti il termine può essere prorogato di altri due mesi, informandoti entro il primo mese e indicandone il motivo.</p>
            <p>L'esercizio dei diritti è di regola gratuito, compresa la prima copia dei dati oggetto di una richiesta di accesso. Per ulteriori copie può essere richiesto un contributo ragionevole nei casi previsti dall'art. 15 GDPR. Se vi sono ragionevoli dubbi sulla tua identità, possiamo chiederti soltanto le informazioni ulteriori necessarie per verificarla. Per richieste manifestamente infondate o eccessive, nei soli casi previsti dall'art. 12, par. 5 GDPR, il titolare può chiedere un contributo ragionevole basato sui costi amministrativi oppure rifiutare di dare seguito alla richiesta. Se non dà seguito a una richiesta, il titolare comunica i motivi e la possibilità di presentare reclamo e ricorso giurisdizionale senza ritardo e al più tardi entro un mese dalla ricezione.</p>
            <p>Puoi presentare reclamo al <a href="https://www.garanteprivacy.it/">Garante per la protezione dei dati personali</a> o all'autorità di controllo competente, fatto salvo il diritto a un ricorso giurisdizionale.</p>
          </Section>

          <Section title="Aggiornamenti dell'informativa">
            <p>L'informativa viene aggiornata quando cambiano le modalità di trattamento, i fornitori o le condizioni rilevanti. Le modifiche sostanziali sono comunicate agli interessati secondo le modalità applicabili. Le correzioni, i chiarimenti e gli aggiornamenti della descrizione delle funzioni che non cambiano quali dati trattiamo, perché, dove, per quanto tempo e con quali destinatari sono pubblicati in questa pagina con un nuovo numero di revisione e non richiedono una nuova conferma. Prima di trattare i dati per una nuova finalità, quando previsto dalla legge, forniamo le relative informazioni e richiediamo un nuovo consenso se necessario.</p>
          </Section>

          <div style={{ marginTop: '32px', paddingTop: '16px', borderTop: '1px solid var(--glass-border)', textAlign: 'center' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Chiudi
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// --- Componenti e stili di supporto ---

const h3Style: React.CSSProperties = {
  color: 'var(--primary-color)',
  fontSize: 'var(--font-size-body)',
  fontWeight: 600,
  marginTop: '16px',
  marginBottom: '6px',
};

const ulStyle: React.CSSProperties = {
  paddingLeft: '20px',
  marginTop: '8px',
  marginBottom: '8px',
};

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div style={{ marginBottom: '28px' }}>
    <h3 style={{color: 'var(--text-main)',fontWeight: 700,
      marginTop: 0,
      marginBottom: '10px',
      paddingBottom: '6px',
      borderBottom: '1px solid var(--glass-border)'}}>
      {title}
    </h3>
    {children}
  </div>
);