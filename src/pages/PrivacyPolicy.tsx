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
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} style={{
      position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
      backgroundColor: 'rgba(0,0,0,0.75)',
      zIndex: 100000,
      display: 'flex',
      alignItems: 'flex-start',
      justifyContent: 'center',
      padding: '16px',
      overflowY: 'auto',
    }}>
      <div style={{
        backgroundColor: 'var(--surface-color)',
        border: '1px solid var(--glass-border)',
        borderRadius: '16px',
        maxWidth: '760px',
        width: '100%',
        marginTop: '24px',
        marginBottom: '24px',
        display: 'flex',
        flexDirection: 'column',
        maxHeight: 'calc(100vh - 48px)',
      }}>
        {/* Header sticky */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '20px 24px',
          borderBottom: '1px solid var(--glass-border)',
          backgroundColor: 'var(--surface-color)',
          borderRadius: '16px 16px 0 0',
          flexShrink: 0,
        }}>
          <div>
            <h2 id={titleId} style={{margin: 0,color: 'var(--text-main)'}}>
              Informativa sulla privacy
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 'var(--font-size-meta)', color: 'var(--text-muted)' }}>
              Aggiornata al 30 novembre 2026
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label="Chiudi informativa"
            style={{ flexShrink: 0, marginLeft: '12px' }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Body scrollabile */}
        <div style={{
          overflowY: 'auto',
          padding: '24px',
          color: 'var(--text-muted)',
          lineHeight: '1.7',
          fontSize: 'var(--font-size-body)',
        }}>
          <Section title="Titolare e contatti">
            <p>
              Il titolare del trattamento è <strong style={{ color: 'var(--text-main)' }}>Gerardo Califano</strong>, persona fisica che gestisce gratuitamente TheLogBook. Per esercitare i diritti relativi ai dati personali o ricevere informazioni sul trattamento, puoi scrivere a <a href="mailto:thelogbook.privacy@gmail.com">thelogbook.privacy@gmail.com</a>.
            </p>
            <p>
              TheLogBook è destinato esclusivamente a persone maggiorenni (18 anni o più). È uno strumento personale per allenamento, alimentazione e misurazioni corporee; non è un servizio sanitario.
            </p>
          </Section>

          <Section title="Dati trattati e finalità">
            <h3 style={h3Style}>Utilizzo senza account</h3>
            <p>
              In modalità ospite, allenamenti, alimentazione, misurazioni, routine, bozze e preferenze sono conservati sul tuo dispositivo. Non sincronizziamo questi contenuti con un account cloud. Il caricamento dell'app può comunque comportare il trattamento di dati tecnici delle richieste di rete da parte del fornitore che ospita il sito, per erogazione e sicurezza.
            </p>

            <h3 style={h3Style}>Registrazione e accesso</h3>
            <p>
              Con un account trattiamo l'identificativo utente, l'indirizzo email, lo stato di verifica dell'email, i dati di sessione e i metadati necessari per autenticazione, protezione dagli abusi e gestione dell'account. Kinde gestisce credenziali, verifica dell'email e recupero dell'accesso.
            </p>
            <p>
              Puoi scegliere anche l'accesso con Google. In questo caso Google comunica a Kinde i dati essenziali dell'identità autorizzati per l'accesso, tra cui identificatore univoco, email e, se disponibili, nome e immagine del profilo. L'accesso con Google non autorizza TheLogBook a leggere messaggi Gmail, file Google Drive o contatti.
            </p>

            <h3 style={h3Style}>Allenamento, nutrizione e salute</h3>
            <p>
              Puoi inserire dati di profilo (ad esempio data di nascita, altezza e genere), programmi e sessioni di allenamento, carichi, ripetizioni e valutazioni del recupero; alimenti, pasti e obiettivi nutrizionali; peso, composizione corporea, circonferenze, sonno, fatica, dolori e altre annotazioni. Alcune informazioni, per contenuto e contesto, possono rivelare dati relativi alla salute.
            </p>
            <p>
              Per gli account, i contenuti fitness supportati vengono sincronizzati in forma cifrata tramite Cloudflare Workers e conservati in Cloudflare D1. Sono trattati anche dati tecnici strettamente necessari a sincronizzazione, prevenzione dei conflitti, consenso, sicurezza, recupero e cancellazione. Non condividiamo gli archivi fitness con altri utenti, allenatori o palestre e non li utilizziamo per pubblicità personalizzata.
            </p>

            <h3 style={h3Style}>Sicurezza e statistiche tecniche</h3>
            <p>
              Cloudflare e Kinde possono trattare indirizzi IP, informazioni sulle richieste, eventi di autenticazione e registri tecnici per erogare e proteggere il servizio. Cloudflare Web Analytics è utilizzato per statistiche aggregate sul traffico e sulle prestazioni, senza profilazione individuale e senza inviare dati sanitari, contenuti dei diari o credenziali. Non inviamo automaticamente a servizi esterni report degli errori dell'applicazione.
            </p>
          </Section>

          <Section title="Basi giuridiche">
            <ul style={ulStyle}>
              <li><strong style={{ color: 'var(--text-main)' }}>Erogazione del servizio e gestione dell'account</strong>: esecuzione del rapporto con l'utente (art. 6, par. 1, lett. b GDPR), per le funzionalità richieste.</li>
              <li><strong style={{ color: 'var(--text-main)' }}>Dati relativi alla salute</strong>: oltre alla base dell'art. 6 applicabile al servizio, è richiesto il consenso esplicito e separato previsto dall'art. 9, par. 2, lett. a GDPR. Senza questo consenso le funzionalità fitness non sono disponibili.</li>
              <li><strong style={{ color: 'var(--text-main)' }}>Sicurezza e prevenzione degli abusi</strong>: legittimo interesse a proteggere account, infrastruttura e integrità dei dati (art. 6, par. 1, lett. f GDPR), nei limiti di necessità e proporzionalità.</li>
              <li><strong style={{ color: 'var(--text-main)' }}>Gestione dei diritti e degli obblighi di legge</strong>: adempimento degli obblighi applicabili (art. 6, par. 1, lett. c GDPR); eventuali dati minimi necessari a documentare richieste e operazioni sono conservati solo per tali finalità e per la tutela dei diritti nei casi consentiti.</li>
            </ul>
            <p>
              L'inserimento delle singole annotazioni è facoltativo, ma sono richieste le informazioni indispensabili al metodo di accesso scelto. Puoi revocare il consenso per la salute in qualsiasi momento, senza pregiudicare la liceità dei trattamenti precedenti.
            </p>
          </Section>

          <Section title="Conservazione locale, cifratura ed esportazioni">
            <p>
              TheLogBook utilizza IndexedDB e localStorage per funzionamento offline, dati e bozze locali, preferenze tecniche e continuità delle operazioni. I servizi di autenticazione utilizzano i dati di sessione e gli identificatori tecnici necessari a mantenere sicuro l'accesso. Le statistiche Web Analytics non richiedono cookie di tracciamento pubblicitario.
            </p>
            <p>
              Gli archivi fitness locali e i contenuti sincronizzati sono protetti con cifratura. La protezione non costituisce cifratura end-to-end: componenti server autorizzati possono gestire le chiavi necessarie al funzionamento, al recupero e alla cancellazione. La cifratura non protegge da una compromissione del dispositivo o del profilo del browser. Le esportazioni JSON e CSV, se scaricate, sono file leggibili in chiaro e devono essere custodite dall'utente.
            </p>
          </Section>

          <Section title="Conservazione, inattività e cancellazione">
            <p>
              I dati ospite restano sul dispositivo fino a quando li elimini tramite l'app o cancelli l'archivio del browser. Per gli account, i dati necessari all'accesso e i contenuti fitness autorizzati sono conservati finché il rapporto rimane attivo, salvo revoca, cancellazione o scadenza per inattività.
            </p>
            <p>
              Gli account cloud sono eliminati dopo <strong style={{ color: 'var(--text-main)' }}>12 mesi senza attività autenticata rilevata online</strong>, senza un'email preventiva. L'utilizzo esclusivamente offline non aggiorna la data di attività sul server: in caso di prolungata assenza di connessione, l'account cloud può quindi essere cancellato anche se continui a usare l'app sul dispositivo. Prima della scadenza puoi accedere online o esportare i dati disponibili.
            </p>
            <p>
              Se revochi il consenso per i dati relativi alla salute, le funzioni fitness sono sospese immediatamente sul dispositivo. Per un account, la revoca comunicata al server avvia automaticamente la cancellazione dei dati fitness e delle relative chiavi cloud, senza richiedere un secondo consenso o una nuova domanda. L'identità di accesso rimane attiva, salvo richiesta di eliminazione dell'account o inattività. La cancellazione viene considerata completata solo dopo verifica del servizio.
            </p>
            <p>
              Se sei offline, la revoca impedisce subito di continuare a usare le funzioni fitness sul dispositivo, ma la cancellazione cloud resta in attesa del collegamento. La revoca in modalità ospite elimina i dati locali pertinenti. I file già esportati e le copie presenti su dispositivi che non si riconnettono non possono essere eliminati a distanza.
            </p>
            <p>
              Registrazioni minime di consenso, revoca, sicurezza e cancellazione possono essere conservate separatamente dai contenuti fitness per documentare le operazioni, prevenire il ripristino di dati eliminati e adempiere agli obblighi applicabili, per il tempo necessario a tali finalità. I registri tecnici e le copie di ripristino dei fornitori seguono periodi limitati e cicli di eliminazione propri: la cancellazione dalle banche dati operative non equivale alla rimozione immediata di ogni copia tecnica.
            </p>
            <p>
              Le comunicazioni inviate al contatto privacy sono conservate per il tempo necessario a gestire la richiesta e documentarne l'esito, salvo ulteriori periodi richiesti dalla legge o necessari alla tutela di diritti. I dati non più necessari vengono eliminati secondo questi criteri.
            </p>
          </Section>

          <Section title="Fornitori e trasferimenti internazionali">
            <p>Per il funzionamento di TheLogBook utilizziamo i seguenti fornitori:</p>
            <ul style={ulStyle}>
              <li><strong style={{ color: 'var(--text-main)' }}>Cloudflare</strong> — distribuzione della PWA, API, protezione delle richieste, database D1 e statistiche Web Analytics. I database D1 sono vincolati all'Unione europea; questo non significa che l'intera rete Cloudflare o tutti i log siano trattati esclusivamente nell'UE.</li>
              <li><strong style={{ color: 'var(--text-main)' }}>Kinde</strong> — registrazione, email/password, accesso con Google, sessioni, verifica dell'email e recupero dell'accesso. La regione europea dell'identità è in Irlanda. Kinde si avvale anche di <strong style={{ color: 'var(--text-main)' }}>Amazon Web Services (AWS)</strong>; per l'invio delle email di autenticazione il servizio Kinde può coinvolgere infrastrutture in Australia.</li>
              <li><strong style={{ color: 'var(--text-main)' }}>Google</strong> — accesso facoltativo con Google e servizio Gmail utilizzato per ricevere e gestire le comunicazioni indirizzate al contatto privacy. L'accesso con Google non comporta l'accesso alla casella Gmail dell'utente.</li>
            </ul>
            <p>
              Alcuni dati di autenticazione, corrispondenza e metadati tecnici possono essere trattati anche fuori dallo Spazio economico europeo, per esempio in Australia o negli Stati Uniti. In base al destinatario e al trattamento, i trasferimenti devono essere coperti dai meccanismi previsti dal GDPR, comprese eventuali decisioni di adeguatezza o clausole contrattuali standard. Puoi richiedere al titolare informazioni sulle garanzie applicabili e su come ottenerne copia.
            </p>
          </Section>

          <Section title="I tuoi diritti">
            <p>
              Nei casi e nei limiti previsti dal GDPR puoi richiedere accesso, rettifica, cancellazione, limitazione del trattamento e portabilità; puoi opporti ai trattamenti fondati sul legittimo interesse e revocare il consenso relativo alla salute.
            </p>
            <p>
              Puoi correggere i dati modificabili nell'app, effettuare esportazioni JSON o CSV quando disponibili, revocare il consenso da Impostazioni → Privacy ed eliminare separatamente l'account. Prima di revocare il consenso puoi esportare facoltativamente i dati; l'esportazione non è una condizione per esercitare il diritto di revoca. Il recupero di dati presenti soltanto sul dispositivo dipende dalla disponibilità dell'archivio locale.
            </p>
            <p>
              Per le richieste che non riesci a gestire direttamente scrivi a <a href="mailto:thelogbook.privacy@gmail.com">thelogbook.privacy@gmail.com</a>. Hai il diritto di proporre reclamo al <a href="https://www.garanteprivacy.it/">Garante per la protezione dei dati personali</a>.
            </p>
          </Section>

          <Section title="Aggiornamenti dell'informativa">
            <p>
              Aggiorniamo questa informativa quando cambiano i trattamenti dei dati personali, i fornitori o le condizioni rilevanti. Le modifiche sostanziali sono comunicate agli interessati secondo le modalità applicabili.
            </p>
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