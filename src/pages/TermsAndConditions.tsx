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
            style={{ flexShrink: 0, marginLeft: '12px' }}
          >
            <X size={20} />
          </button>
        </div>

        <div style={{
          overflowY: 'auto',
          padding: '24px',
          color: 'var(--text-muted)',
          lineHeight: '1.7',
          fontSize: 'var(--font-size-body)',
        }}>
          <Section title="1. Il servizio e il suo gestore">
            <p>
              TheLogBook è un'applicazione web progressiva gratuita per organizzare allenamenti,
              alimentazione e misurazioni corporee a uso personale. È messa a disposizione da
              <strong> Gerardo Califano</strong>, persona fisica, senza abbonamenti o acquisti nell'app.
            </p>
          </Section>

          <Section title="2. Accesso, accettazione e maggiore età">
            <p>
              Il servizio è riservato a persone di almeno 18 anni. L'età viene confermata mediante
              una dichiarazione distinta dall'accettazione dei Termini e dal consenso al trattamento
              dei dati relativi alla salute.
            </p>
            <p>
              Per utilizzare le funzioni fitness è richiesta l'accettazione espressa di questi Termini.
              La semplice visita delle pagine pubbliche non costituisce accettazione. Chi non intende
              accettarli non deve attivare le funzioni che la richiedono.
            </p>
          </Section>

          <Section title="3. Modalità ospite e account">
            <p>
              Puoi usare TheLogBook senza account, conservando i dati fitness sul dispositivo,
              oppure creare un account con email e password o con accesso Google tramite Kinde.
              Le credenziali sono gestite dal servizio di autenticazione; sei tenuto a proteggerle
              e a non consentire ad altri l'uso del tuo account.
            </p>
            <p>
              I dati della modalità ospite non vengono sincronizzati con il cloud. Il passaggio
              a un account non trasferisce automaticamente l'archivio ospite né il relativo consenso.
              Per gli account, i dati fitness supportati possono essere sincronizzati in forma cifrata,
              quando la connessione e le autorizzazioni lo consentono.
            </p>
          </Section>

          <Section title="4. Dati personali e consenso salute">
            <p>
              Le informazioni che inserisci possono rivelare dati relativi alla salute. Per le
              funzioni fitness viene richiesto un consenso esplicito e separato, revocabile in
              qualsiasi momento da Impostazioni → Privacy. Senza il consenso, le funzioni fitness
              non sono disponibili.
            </p>
            <p>
              La revoca blocca immediatamente le funzioni fitness sul dispositivo. Per gli account,
              quando la revoca raggiunge il server, avvia la cancellazione dei dati fitness e delle
              relative chiavi cloud, senza eliminare automaticamente l'identità di accesso.
              Se sei offline, la cancellazione cloud attende il collegamento. Una nuova attivazione
              delle funzioni fitness è possibile soltanto dopo la verifica del completamento della
              cancellazione e con un nuovo consenso esplicito.
            </p>
            <p>
              L'esportazione prima della revoca è facoltativa e non condiziona la revoca. Per
              informazioni su finalità, fornitori, conservazione e diritti consulta l'
              <a href="/privacy">Informativa sulla privacy</a>.
            </p>
          </Section>

          <Section title="5. Conservazione dei dati e backup">
            <p>
              I dati ospite e le modifiche non ancora sincronizzate possono andare persi se
              l'archivio del browser o del dispositivo viene cancellato o diventa inaccessibile.
              La sincronizzazione non sostituisce la possibilità di esportare una copia personale.
              Le esportazioni JSON e CSV sono facoltative e producono file leggibili in chiaro,
              che devi custodire con attenzione.
            </p>
            <p>
              Gli archivi fitness sono protetti con cifratura, ma non con cifratura end-to-end:
              componenti autorizzati del servizio possono gestire le chiavi necessarie al
              funzionamento, al recupero e alla cancellazione. Nessuna protezione elimina
              completamente i rischi legati alla perdita o alla compromissione del dispositivo.
            </p>
          </Section>

          <Section title="6. Uso corretto del servizio">
            <p>
              Mantieni i diritti sui contenuti che inserisci. Ti impegni a utilizzare TheLogBook
              in modo lecito, senza tentare di accedere ai dati altrui, compromettere la sicurezza
              del servizio o ostacolarne il funzionamento. TheLogBook non prevede la condivisione
              degli archivi fitness con altri utenti, allenatori o palestre.
            </p>
          </Section>

          <Section title="7. Informazioni su allenamento e salute">
            <p>
              <strong>TheLogBook non fornisce consulenza medica, diagnosi o trattamenti.</strong>
              I dati e le visualizzazioni servono a registrare e consultare informazioni personali;
              non sostituiscono la valutazione di un medico, dietista o altro professionista
              qualificato. Prima di cambiare allenamento o alimentazione, soprattutto in presenza
              di condizioni mediche, rivolgiti a un professionista competente.
            </p>
          </Section>

          <Section title="8. Disponibilità, modifiche e sicurezza">
            <p>
              Il servizio può richiedere manutenzione, aggiornamenti o sospensioni temporanee.
              Non è promesso un livello di disponibilità ininterrotta. Funzionalità o condizioni
              possono essere modificate per ragioni tecniche, di sicurezza o legali, nel rispetto
              dei diritti applicabili. Le modifiche sostanziali dei Termini vengono comunicate
              con modalità appropriate e, quando necessario, richiedono una nuova accettazione.
            </p>
            <p>
              L'accesso può essere limitato o sospeso nei casi di violazioni sostanziali dei Termini,
              abusi o rischi per la sicurezza, nel rispetto della legge applicabile.
            </p>
          </Section>

          <Section title="9. Inattività e cancellazione dell'account">
            <p>
              Puoi richiedere la cancellazione dell'account separatamente dalla revoca del consenso
              salute. Gli account cloud sono eliminati dopo <strong>12 mesi senza attività
              autenticata rilevata online</strong>, senza email preventiva. L'uso esclusivamente
              offline non aggiorna tale attività: anche in quel caso l'account cloud può scadere.
              Puoi collegarti online o esportare i dati disponibili prima della scadenza.
            </p>
            <p>
              Le copie già esportate e i dati su dispositivi che non si riconnettono non possono
              essere cancellati a distanza. Le operazioni di cancellazione e i limiti relativi
              a registri tecnici e copie dei fornitori sono descritti nell'Informativa sulla privacy.
            </p>
          </Section>

          <Section title="10. Responsabilità e diritti inderogabili">
            <p>
              TheLogBook non promette risultati fisici, nutrizionali o sanitari specifici.
              L'utente resta responsabile delle proprie decisioni su attività fisica e alimentazione.
              Nessuna disposizione di questi Termini esclude o limita responsabilità, garanzie
              o altri diritti che la legge non consente di escludere o limitare.
            </p>
          </Section>

          <Section title="11. Legge applicabile e contatti">
            <p>
              Ai presenti Termini si applica la legge italiana, ferme restando le tutele
              inderogabili previste dalla normativa applicabile, comprese quelle in materia
              di consumatori e protezione dei dati personali. Per richieste riguardanti i
              dati personali puoi scrivere a <a href="mailto:thelogbook.privacy@gmail.com">thelogbook.privacy@gmail.com</a>.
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
