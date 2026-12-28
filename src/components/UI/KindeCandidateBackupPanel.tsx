import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateJsonPanel } from './KindeCandidateJsonPanel';

type Session = ReturnType<typeof useKindeAccountSession>;

/** Voluntary readable copy in Schema 3; also offered before withdrawal. */
export function KindeCandidateBackupPanel({ session, purpose = 'withdrawal' }: { session: Session; purpose?: 'withdrawal' | 'personal' }) {
    return (
        <KindeCandidateJsonPanel label={purpose === 'personal' ? 'Backup personale' : 'Backup prima della revoca'}
            prepareLabel="Prepara backup JSON"
            downloadLabel="Scarica backup JSON"
            errorMessage="Il backup non è stato creato. I tuoi dati non sono cambiati. Riapri il diario e riprova."
            sessionBusy={session.busy}
            prepareFile={session.prepareCandidateBackup}>
            {purpose === 'personal' && <h2>Backup personale</h2>}
            <p>{purpose === 'personal' ? 'Se vuoi, puoi salvare' : 'Prima di revocare il consenso, puoi preparare'} una
                copia dei tuoi dati, sia online sia su questo dispositivo. Chi apre il file può
                leggere i tuoi dati sanitari: conservalo in un luogo protetto. Serve per
                consultare i dati: non può essere ricaricato nel diario.</p>
            <p>{purpose === 'withdrawal'
                ? 'Il download è facoltativo e non revoca il consenso.'
                : 'Non è necessario esportare periodicamente un backup per usare TheLogBook.'}</p>
        </KindeCandidateJsonPanel>
    );
}
