import { useAuth } from '../../hooks/useAuth';
import { useGuestAccountActions } from '../../hooks/useGuestSettings';

function GuestAccountCard({ onGuestAccount }: { onGuestAccount?: () => void }) {
    const { handleLogout } = useGuestAccountActions();
    return (
        <div className="card">
            <h2 className="ui-account-card-1" style={{ marginTop: 0 }}>Modalità locale</h2>
            <p className="ui-account-card-2">
                I tuoi dati restano salvati su questo dispositivo.{' '}
                {onGuestAccount
                    ? 'Puoi creare un account Kinde e scegliere di trasferire i tuoi progressi. Nessun dato viene inviato o collegato automaticamente a un account.'
                    : 'Il passaggio a un account Kinde sarà disponibile solo dopo il collaudo del trasferimento sicuro: nessun dato viene inviato o collegato automaticamente a un account.'}
            </p>
            {onGuestAccount && <button type="button" className="btn btn-primary ui-account-card-5"
                onClick={onGuestAccount}>Passa a un account Kinde</button>}
            <button type="button" className="btn ui-account-card-5"
                onClick={handleLogout}>Esci dalla modalità locale</button>
        </div>
    );
}

export function AccountCard({ onGuestAccount }: { onGuestAccount?: () => void }) {
    const { currentUser, isGuest } = useAuth();
    return isGuest && !currentUser ? <GuestAccountCard onGuestAccount={onGuestAccount} /> : null;
}
