import React, { useId, useRef } from 'react';
import { X } from 'lucide-react';
import { useScrollLock } from '../hooks/useScrollLock';
import { useModalFocusTrap } from '../hooks/useModalFocusTrap';
import { LEGAL_VERSIONS } from '../lib/legalVersions';

export const TermsAndConditions: React.FC<{ onClose: () => void }> = ({ onClose }) => {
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
              Termini e condizioni
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
              Versione {LEGAL_VERSIONS.terms} · Aggiornati al 30 novembre 2026
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Chiudi termini"
          >
            <X size={20} aria-hidden="true" />
            <span>Chiudi</span>
          </button>
        </div>

        <div className="legal-document-content">
          <Section title="1. Il servizio e il suo gestore">
            <p>TheLogBook è un'applicazione web progressiva gratuita per registrare allenamenti, alimentazione, misurazioni corporee e progressi come diario individuale. È rivolto principalmente a chi vive in Italia, senza escludere l'accesso dall'estero. È utilizzabile da qualsiasi maggiorenne, indipendentemente dalla professione, per finalità lecite compatibili con le funzioni del servizio. È messa a disposizione da <strong>Gerardo Califano</strong>, persona fisica, senza abbonamenti o acquisti nell'app.</p>
          </Section>

          <Section title="2. Accesso, accettazione e maggiore età">
            <p>Il servizio è riservato a persone di almeno 18 anni. L'età viene confermata mediante una dichiarazione distinta dall'accettazione dei Termini e dal consenso al trattamento dei dati relativi alla salute.</p>
            <p>Per utilizzare le funzioni fitness è richiesta l'accettazione espressa di questi Termini. La semplice visita delle pagine pubbliche non costituisce accettazione. Chi non intende accettarli non deve attivare le funzioni che la richiedono.</p>
          </Section>

          <Section title="3. Modalità ospite e account">
            <p>Puoi usare TheLogBook senza account o creare un account con email e password oppure con accesso Google. Le credenziali sono gestite dal servizio di autenticazione; sei tenuto a proteggerle e a non consentire ad altri l'uso del tuo account.</p>
            <p>La modalità ospite è utilizzabile anche senza connessione quando l'app è disponibile sul dispositivo. Le funzioni fitness con account richiedono invece una connessione a Internet e una sessione verificata. È consentita una sola sessione applicativa per account, utilizzabile in più schede dello stesso browser. Un nuovo accesso verificato sostituisce la sessione precedente.</p>
            <p>Se la connessione si interrompe, le funzioni fitness dell'account e le nuove modifiche sono sospese. Le modifiche non ancora confermate dal server potrebbero non essere disponibili su altri dispositivi. Le copie locali cifrate possono essere recuperate dopo una nuova verifica delle autorizzazioni; in caso di divergenza non vengono automaticamente sovrascritti i dati già salvati.</p>
            <p>In modalità ospite il diario resta sul dispositivo e non viene sincronizzato con il cloud. Se scegli di trasferirlo a un nuovo account, devi confermare il trasferimento e prestare separatamente il consenso per il trattamento dei dati relativi alla salute associati all'account. Il consenso prestato in modalità ospite non viene trasferito automaticamente.</p>
          </Section>

          <Section title="4. Dati personali e consenso salute">
            <p>Le modalità di trattamento, i fornitori, la conservazione e i diritti sono descritti nell'<a href="/privacy">Informativa sulla privacy</a>, che puoi consultare anche senza accedere al diario. Le informazioni inserite possono rivelare dati relativi alla salute. Il consenso esplicito e separato è necessario per usare le funzioni fitness ed è revocabile in qualsiasi momento da Impostazioni → Privacy.</p>
            <p>La revoca sospende subito le funzioni fitness sul dispositivo. In modalità ospite avvia la cancellazione dei dati fitness locali. Se usi un account, la cancellazione dei dati fitness e delle relative chiavi cloud viene avviata quando la revoca è comunicata al server. Se sei offline, la sospensione è immediata sul dispositivo, ma la cancellazione cloud non può iniziare finché la revoca non raggiunge il server. La sola revoca non elimina l'identità di accesso. Per riattivare le funzioni fitness occorrono il completamento della cancellazione precedente e un nuovo consenso.</p>
            <p>L'esportazione prima della revoca è facoltativa e non condiziona la revoca. Restano esercitabili i diritti previsti dalla legge.</p>
          </Section>

          <Section title="5. Conservazione dei dati e backup">
            <p>La cancellazione dell'archivio del browser, la perdita del dispositivo o la sua compromissione possono rendere irrecuperabili i dati conservati soltanto localmente. I dati confermati dal server e quelli non ancora confermati non hanno le stesse possibilità di recupero. Non sono richiesti backup manuali per utilizzare normalmente il servizio. È comunque consigliabile conservare copie personali dei dati importanti; tale raccomandazione non limita gli obblighi del gestore previsti dalla legge.</p>
            <p>Le esportazioni JSON e CSV sono facoltative e producono file leggibili in chiaro, da custodire con attenzione. Il CSV serve a consultare e analizzare i dati esportati e non è un backup ripristinabile nell'app. Il backup JSON consente di importare o ripristinare, nei limiti previsti dall'app, i dati presenti nel file: verifica che contenga quelli che vuoi conservare. Gli archivi fitness sono protetti con cifratura, ma non con <strong>cifratura end-to-end</strong>: componenti autorizzati del servizio possono gestire le chiavi necessarie al funzionamento, al recupero e alla cancellazione.</p>
          </Section>

          <Section title="6. Uso corretto del servizio">
            <p>Mantieni i diritti sui contenuti che inserisci. Utilizza TheLogBook lecitamente; non tentare di accedere ai dati altrui, compromettere la sicurezza o ostacolare il funzionamento del servizio.</p>
            <p>Non è prevista la condivisione diretta degli archivi fitness con altri utenti, allenatori o palestre. Puoi esportare e condividere volontariamente file, ad esempio esercizi, schede e pianificazioni. Controlla nomi, note e altri contenuti prima di condividere un file. Se inserisci o condividi informazioni relative ad altre persone, rispetta i loro diritti e le norme applicabili, comprese le condizioni specifiche per i dati relativi alla salute. Il consenso che presti per i tuoi dati non costituisce consenso degli altri interessati. TheLogBook non offre strumenti dedicati alla gestione di archivi di clienti o pazienti né accordi specifici di trattamento per conto di professionisti; non utilizzarlo per trattamenti di terzi per i quali siano necessarie garanzie o funzionalità non disponibili.</p>
          </Section>

          <Section title="7. Informazioni su allenamento e salute">
            <p><strong>TheLogBook non fornisce consulenza medica, diagnosi o trattamenti.</strong> È uno strumento di registrazione e organizzazione personale. Calcoli, stime e statistiche possono essere incompleti o imprecisi, anche in base ai dati inseriti. Non costituiscono prescrizioni mediche, dietetiche o terapeutiche.</p>
            <p>Per decisioni relative alla salute, a particolari condizioni fisiche o a cambiamenti rilevanti di allenamento e alimentazione, rivolgiti a un professionista qualificato. Il servizio non è destinato alle emergenze.</p>
          </Section>

          <Section title="8. Disponibilità, modifiche e sicurezza">
            <p>Il servizio richiede un browser e un dispositivo compatibili. Possono verificarsi malfunzionamenti, interruzioni o spegnimenti improvvisi, errori di salvataggio, corruzione o perdita accidentale di dati, anche già salvati, a causa di guasti, manutenzione, aggiornamenti, problemi di connettività o sicurezza. Non è garantita una disponibilità ininterrotta. Si raccomanda di esportare periodicamente i propri dati importanti e conservare una copia personale sicura, senza che ciò riduca gli obblighi del gestore previsti dalla legge.</p>
            <p>Il servizio e i Termini possono essere modificati per ragioni tecniche, di sicurezza o normative, nel rispetto dei diritti applicabili. Le modifiche sostanziali vengono comunicate con modalità appropriate e, quando necessario, richiedono una nuova accettazione. La mancata accettazione di nuove condizioni non equivale, di per sé, alla revoca del consenso sanitario.</p>
            <p>L'accesso può essere limitato o sospeso nei casi di violazioni sostanziali dei Termini, abusi, rischi per la sicurezza o obblighi di legge, con misure proporzionate. Il gestore può sospendere o cessare definitivamente il servizio gratuito. In caso di cessazione programmata cerca di avvisare gli utenti prima della chiusura e di comunicare modalità e periodo disponibili per recuperare i dati. Un preavviso non è sempre possibile in caso di interruzione improvvisa; restano fermi gli obblighi di legge e le modalità di esercizio dei diritti previste nell'informativa.</p>
          </Section>

          <Section title="9. Inattività e cancellazione dell'account">
            <p>Puoi smettere di usare il servizio in qualsiasi momento e richiedere la cancellazione dell'account separatamente dalla revoca del consenso sanitario.</p>
            <p>La cancellazione automatica dell'account può essere avviata dopo <strong>12 mesi senza attività autenticata rilevata online</strong>, senza email preventiva. Se non è mai stato registrato un utilizzo, il termine decorre dalla creazione verificata dell'account; altrimenti dall'ultima attività registrata. Un nuovo utilizzo autenticato del servizio rinnova il termine. Le operazioni automatiche in background e il solo mantenimento della connessione non lo rinnovano. Una sessione applicativa ancora valida impedisce l'avvio della cancellazione. La modalità ospite non è soggetta a questa scadenza.</p>
            <p>Le copie già esportate e i dati su dispositivi che non si riconnettono non possono essere cancellati a distanza. Le operazioni di cancellazione e i limiti relativi a registri tecnici e copie dei fornitori sono descritti nell'<a href="/privacy">Informativa sulla privacy</a>.</p>
          </Section>

          <Section title="10. Responsabilità e diritti inderogabili">
            <p>TheLogBook non promette risultati fisici, nutrizionali o sanitari specifici. L'utente resta responsabile delle proprie decisioni su attività fisica e alimentazione. Nessuna disposizione di questi Termini esclude o limita responsabilità, rimedi, garanzie o altri diritti che la legge non consente di escludere o limitare, incluse le responsabilità per dolo o colpa grave e i diritti al risarcimento previsti dalla normativa sulla protezione dei dati personali. Le avvertenze sulla disponibilità del servizio e le raccomandazioni di esportazione dei dati non sostituiscono gli obblighi di sicurezza e le altre responsabilità del gestore previste dalla legge.</p>
          </Section>

          <Section title="11. Legge applicabile e contatti">
            <p>Ai presenti Termini si applica la legge italiana, ferme restando le tutele inderogabili eventualmente applicabili, comprese quelle del paese di residenza abituale dell'utente. Restano ferme le regole inderogabili sulla competenza giurisdizionale e il diritto di rivolgersi alle autorità e al giudice competenti. L'assistenza è disponibile esclusivamente tramite email, senza garanzia di un tempo di risposta per le segnalazioni tecniche ordinarie. Restano fermi i termini di legge, in particolare quelli relativi ai diritti sui dati personali. Per richieste riguardanti il servizio e i dati personali puoi scrivere a <a href="mailto:thelogbook.privacy@gmail.com">thelogbook.privacy@gmail.com</a>.</p>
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
