import { useAuth } from '../../hooks/useAuth';
import { useGuestAccountActions } from '../../hooks/useGuestSettings';
import { CircleUserRound, LogOut } from 'lucide-react';

function GuestAccountCard({ onGuestAccount }: { onGuestAccount?: () => void }) {
    const { handleLogout } = useGuestAccountActions();
    return (
        <section className="settings-detail-card">
            <h2><CircleUserRound size={20} aria-hidden="true" /> Modalità locale</h2>
            <p className="settings-help">
                I tuoi dati restano salvati su questo dispositivo.{' '}
                {onGuestAccount
                    ? 'Puoi creare un account TheLogBook e scegliere di trasferire i tuoi progressi. Nessun dato viene inviato o collegato automaticamente a un account.'
                    : 'Il passaggio a un account non è disponibile in questa modalità. Nessun dato viene inviato o collegato automaticamente a un account.'}
            </p>
            <div className="settings-actions">
                {onGuestAccount && <button type="button" className="btn btn-primary settings-full"
                    onClick={onGuestAccount}>Passa a un account</button>}
                <button type="button" className="btn settings-full"
                    onClick={handleLogout}><LogOut size={18} aria-hidden="true" /> Esci dalla modalità locale</button>
            </div>
        </section>
    );
}

export function AccountCard({ onGuestAccount }: { onGuestAccount?: () => void }) {
    const { currentUser, isGuest } = useAuth();
    return isGuest && !currentUser ? <GuestAccountCard onGuestAccount={onGuestAccount} /> : null;
}
