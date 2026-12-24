import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateJsonPanel } from './KindeCandidateJsonPanel';

type Session = ReturnType<typeof useKindeAccountSession>;

/** Voluntary readable copy in Schema 3; also offered before withdrawal. */
export function KindeCandidateBackupPanel({ session, purpose = 'withdrawal' }: { session: Session; purpose?: 'withdrawal' | 'personal' }) {
    return (
        <KindeCandidateJsonPanel label={purpose === 'personal' ? 'Backup personale' : 'Backup account prima della revoca'}
            prepareLabel="Prepara backup JSON"
            downloadLabel="Scarica backup JSON"
            errorMessage="Backup non disponibile o sessione cambiata. Nessun dato è stato modificato. Verifica l’archivio e riprova."
            sessionBusy={session.busy}
            prepareFile={session.prepareCandidateBackup}>
            {purpose === 'personal' && <h2>Backup personale</h2>}
            <p>{purpose === 'personal' ? 'Puoi conservare facoltativamente' : 'Prima di revocare il consenso, puoi preparare'} una copia JSON dei dati
                verificabili del cloud e di questo dispositivo. Il file contiene
                dati sanitari leggibili: conservalo in un luogo riservato. Serve per consultare i dati:
                non può essere ricaricato per ripristinare il diario.</p>
            <p>{purpose === 'withdrawal'
                ? 'Il download è facoltativo e non revoca il consenso.'
                : 'Non è necessario esportare periodicamente un backup per usare TheLogBook.'}</p>
        </KindeCandidateJsonPanel>
    );
}
