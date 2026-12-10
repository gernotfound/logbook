import { Trash2 } from 'lucide-react';
import { AccountCard } from '../UI/AccountCard';
import { useAuth } from '../../hooks/useAuth';

export function AccountSettingsTab({ onDeleteAccount, onGuestAccount }: {
    onDeleteAccount: () => void | Promise<void>; onGuestAccount?: () => void;
}) {
    const { isGuest, currentUser } = useAuth();
    if (!isGuest || currentUser) return null;
    return (
        <section className="settings-detail-stack" aria-label="Account e accesso">
            <AccountCard onGuestAccount={onGuestAccount} />
            <div className="settings-detail-card settings-danger-card">
                <h2>Zona pericolosa</h2>
                <p className="settings-help">Elimina permanentemente tutti i dati salvati su questo dispositivo. Questa azione è irreversibile.</p>
                <button type="button" className="btn settings-danger-button settings-full" onClick={onDeleteAccount}>
                    <Trash2 size={18} aria-hidden="true" />
                    Elimina dati locali
                </button>
            </div>
        </section>
    );
}
