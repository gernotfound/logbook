import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import { KindeCandidateJsonPanel } from './KindeCandidateJsonPanel';

type Session = ReturnType<typeof useKindeAccountSession>;

/**
 * Rights remain independent of a fitness grant and device vault. The Worker,
 * not the UI phase, decides whether any cloud ciphertext is still readable.
 */
export function KindeCandidateRightsPanel({ session }: { session: Session }) {
    return (
        <KindeCandidateJsonPanel label="Accesso ai dati online dopo la revoca"
            prepareLabel="Cerca i dati online ancora disponibili"
            downloadLabel="Scarica i dati trovati"
            errorMessage="Il file non è stato creato. I dati online possono essere già stati eliminati, del tutto o in parte."
            sessionBusy={session.busy}
            prepareFile={session.prepareCandidateRightsJson}>
            <p>Dopo la revoca puoi scaricare i dati online non ancora eliminati. Il file non si
                può ricaricare nel diario e chi lo apre può leggere i tuoi dati sanitari:
                conservalo in un luogo protetto.</p>
        </KindeCandidateJsonPanel>
    );
}
