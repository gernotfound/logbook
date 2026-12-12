import { ChevronLeft, ChevronRight, CircleUserRound, DatabaseBackup, ShieldCheck, SlidersHorizontal } from 'lucide-react';

export type SettingsSection = 'account' | 'privacy' | 'data' | 'application';

const SECTIONS = [
    { id: 'account', title: 'Account e accesso', description: 'Profilo, sincronizzazione e sicurezza', icon: CircleUserRound },
    { id: 'privacy', title: 'Privacy', description: 'Consensi e informative', icon: ShieldCheck },
    { id: 'data', title: 'Dati e backup', description: 'Esporta, importa e condividi i dati', icon: DatabaseBackup },
    { id: 'application', title: 'Aspetto e applicazione', description: 'Tema, installazione, aggiornamenti e diagnostica', icon: SlidersHorizontal },
] as const;

export function SettingsNavigation({ activeSection, onSelect, onBack, diaryOpen = true, disabled = false, accountMode = false }: {
    activeSection: SettingsSection | null;
    onSelect: (section: SettingsSection) => void;
    onBack: () => void;
    diaryOpen?: boolean;
    disabled?: boolean;
    accountMode?: boolean;
}) {
    const title = SECTIONS.find(section => section.id === activeSection)?.title ?? 'Impostazioni';
    return <>
        <header className="settings-header">
            <button type="button" className="settings-back-button" disabled={disabled} onClick={onBack}
                aria-label={activeSection ? 'Torna alle impostazioni' : diaryOpen ? 'Torna alla Home' : 'Torna alla gestione account'}>
                <ChevronLeft size={24} aria-hidden="true" />
            </button>
            <div className="settings-header-copy">
                <p className="settings-eyebrow">{activeSection ? 'Impostazioni' : diaryOpen ? 'Home' : 'Account'}</p>
                <h1>{title}</h1>
            </div>
        </header>
        {!activeSection && <section className="settings-menu" aria-label="Sezioni delle impostazioni">
            {SECTIONS.map(({ id, title, description, icon: Icon }) => (
                <button key={id} type="button" className="settings-menu-row" disabled={disabled} onClick={() => onSelect(id)}>
                    <span className="settings-row-icon"><Icon size={22} aria-hidden="true" /></span>
                    <span className="settings-row-copy"><strong>{title}</strong><small>{accountMode && id === 'data' ? 'Esporta, ripristina e condividi i dati' : description}</small></span>
                    <ChevronRight size={20} aria-hidden="true" />
                </button>
            ))}
        </section>}
    </>;
}
