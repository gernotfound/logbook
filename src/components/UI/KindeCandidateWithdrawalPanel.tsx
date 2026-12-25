import { isActiveConsentRevision, isTerminalConsentRevision } from '../../lib/auth/kindeConsentRevision';
import { useEffect, useRef, useState } from 'react';
import type { useKindeAccountSession } from '../../contexts/auth/useKindeAccountSession';
import {
    readKindeCandidateWithdrawalMarker, type KindeCandidateWithdrawalMarker,
} from '../../lib/auth/kindeCandidateWithdrawal';
import { KindeCandidateBackupPanel } from './KindeCandidateBackupPanel';
import { KindeInitialConsentForm } from './KindeInitialConsentForm';

type Session = ReturnType<typeof useKindeAccountSession>;
type Phase = 'idle' | 'working' | 'pending' | 'confirmed' | 'error';

/**
 * The optional backup is offered before an irreversible consent decision.
 * A staged offline intent may be sent only with renewed explicit confirmation.
 * Once the POST becomes ambiguous (pending), read-only reconciliation
 * remains available. Resuming the same revocation requires a new explicit
 * confirmation; the owner-scoped local denial is never cleared.
 */
export function KindeCandidateWithdrawalPanel({
    session, allowBackup = true, allowWithdrawal = true,
}: {
    session: Session; allowBackup?: boolean; allowWithdrawal?: boolean;
}) {
    const uid = 'principal' in session.view ? session.view.principal.uid : '';
    const revision = 'principal' in session.view ? session.view.principal.healthConsentRevision : 0;
    const activeRevision = isTerminalConsentRevision(revision) ? revision - 1 : revision;
    const terminalErasure = (session.view.phase === 'consent-suspended' || session.view.phase === 'email-unverified')
        && isTerminalConsentRevision(session.view.principal.healthConsentRevision);
    const [marker, setMarker] = useState<KindeCandidateWithdrawalMarker>(
        () => readKindeCandidateWithdrawalMarker(uid, activeRevision),
    );
    const [confirmedMarker, setConfirmedMarker] = useState<KindeCandidateWithdrawalMarker | null>(null);
    const [phase, setPhase] = useState<Phase>('idle');
    const [localPurge, setLocalPurge] = useState<'idle' | 'working' | 'complete' | 'error'>('idle');
    const busy = useRef(false);
    const mounted = useRef(false);

    useEffect(() => {
        mounted.current = true;
        const observe = () => setMarker(readKindeCandidateWithdrawalMarker(uid, activeRevision));
        observe();
        window.addEventListener('storage', observe);
        window.addEventListener('focus', observe);
        return () => {
            mounted.current = false;
            window.removeEventListener('storage', observe);
            window.removeEventListener('focus', observe);
        };
    }, [uid, activeRevision]);

    const canResume = marker === 'pending' && 'principal' in session.view
        && isActiveConsentRevision(session.view.principal.healthConsentRevision);
    const canConfirm = canResume || (allowWithdrawal && (marker === 'none' || marker === 'staged'));
    const tryWithdraw = () => {
        if (!canConfirm || busy.current || session.busy || confirmedMarker !== marker) return;
        busy.current = true;
        setConfirmedMarker(null);
        setPhase('working');
        void session.withdrawCandidateConsent(true, canResume).then(() => {
            if (mounted.current) {
                setMarker(readKindeCandidateWithdrawalMarker(uid, activeRevision));
                setPhase('confirmed');
            }
        }).catch(() => {
            if (!mounted.current) return;
            const observed = readKindeCandidateWithdrawalMarker(uid, activeRevision);
            setMarker(observed);
            setPhase(observed === 'staged' || observed === 'pending' || observed === 'withdrawn' ? 'pending' : 'error');
        }).finally(() => { busy.current = false; });
    };

    const reconcile = () => {
        if (busy.current || session.busy || (marker !== 'staged' && marker !== 'pending' && marker !== 'withdrawn')) return;
        busy.current = true;
        setPhase('working');
        void session.reconcileCandidateWithdrawal().then(proof => {
            if (!mounted.current) return;
            setMarker(readKindeCandidateWithdrawalMarker(uid, activeRevision));
            setPhase(proof.kind === 'withdrawal-proven' ? 'confirmed' : 'pending');
        }).catch(() => {
            if (!mounted.current) return;
            setMarker(readKindeCandidateWithdrawalMarker(uid, activeRevision));
            setPhase('pending');
        }).finally(() => { busy.current = false; });
    };

    const cleanDevice = () => {
        if (!terminalErasure || marker === 'invalid' || busy.current || session.busy) return;
        busy.current = true;
        setLocalPurge('working');
        void session.finalizeCandidateHealthLocalErasure().then(() => {
            if (mounted.current) setLocalPurge('complete');
        }).catch(() => {
            if (mounted.current) setLocalPurge('error');
        }).finally(() => { busy.current = false; });
    };

    const legalUpdateRequired = session.view.phase === 'legal-update-required';
    const canOfferBackup = allowWithdrawal && allowBackup && marker === 'none' && phase !== 'working'
        && phase !== 'pending' && phase !== 'confirmed';
    const beforeRevocation = allowWithdrawal && (marker === 'none' || marker === 'staged');
    const inFlight = phase === 'working' || localPurge === 'working' || session.busy;
    if (!allowWithdrawal && marker === 'none' && !terminalErasure) return null;
    return (
        <section aria-label="Gestione del consenso sanitario">
            {legalUpdateRequired && allowWithdrawal && marker === 'none' && (
                <KindeInitialConsentForm legalUpdate busy={inFlight} onAccept={session.acceptConsent} />
            )}
            {canOfferBackup && <KindeCandidateBackupPanel session={session} />}
            {allowWithdrawal && !allowBackup && !legalUpdateRequired && marker === 'none' && (
                <p role="status">Senza email verificata non è possibile preparare una copia completa.
                    Puoi comunque revocare il consenso.</p>
            )}
            <section aria-label="Revoca del consenso sanitario">
                <h2>Revoca del consenso sanitario</h2>
                {legalUpdateRequired && <p>Puoi revocare il consenso senza accettare le nuove versioni dei documenti legali.</p>}
                <p>La revoca sospende le funzioni fitness e avvia la cancellazione
                    dei dati sanitari.{beforeRevocation && !legalUpdateRequired && <> Puoi salvare
                        facoltativamente una copia prima di confermare. Non è necessario
                        scaricare un backup per revocare il consenso.</>}</p>
                {canConfirm && phase !== 'confirmed' && (
                    <>
                        <label className="auth-registration-adult">
                            <input type="checkbox" checked={confirmedMarker === marker}
                                disabled={inFlight}
                                onChange={event => setConfirmedMarker(event.target.checked ? marker : null)} />
                            Confermo di voler revocare il consenso e avviare la cancellazione dei dati sanitari cloud.
                        </label>
                        <button type="button" className="btn btn-danger"
                            disabled={confirmedMarker !== marker || inFlight}
                            onClick={tryWithdraw}>
                            {marker === 'pending' ? 'Conferma e completa la revoca'
                                : marker === 'staged' ? 'Conferma e invia la revoca salvata' : 'Revoca consenso e avvia cancellazione'}
                        </button>
                    </>
                )}
                {marker === 'staged' && (
                    <p role="status">La revoca è salvata su questo dispositivo e le funzioni
                        fitness sono bloccate. Conferma di nuovo per inviarla quando
                        la connessione è disponibile.</p>
                )}
                {marker === 'invalid' && (
                    <p role="alert">Stato locale della revoca non verificabile.
                        Nessuna nuova richiesta viene autorizzata.</p>
                )}
                {marker === 'pending' && phase !== 'confirmed' && (
                    <>
                        <p role="status">{terminalErasure
                            ? 'La cancellazione sanitaria è attestata dal server. Verifica la revoca locale senza inviare altre richieste di cancellazione.'
                            : 'La revoca è in corso di verifica. Puoi controllarne lo stato. Non viene inviata di nuovo da sola.'}</p>
                        <button type="button" className="btn"
                            disabled={inFlight} onClick={reconcile}>
                            Verifica stato della revoca
                        </button>
                    </>
                )}
                {marker === 'withdrawn' && phase !== 'confirmed' && (
                    <>
                        <p role="status">{terminalErasure
                            ? 'La cancellazione sanitaria è attestata dal server. Verifica la revoca locale senza inviare altre richieste di cancellazione.'
                            : 'Il consenso sanitario è revocato. Le funzioni fitness restano sospese. La cancellazione dei dati è in corso.'}</p>
                        {terminalErasure && (
                            <button type="button" className="btn"
                                disabled={inFlight} onClick={reconcile}>
                                Verifica stato della revoca
                            </button>
                        )}
                    </>
                )}
                {marker === 'staged' && phase !== 'confirmed' && (
                    <button type="button" className="btn"
                        disabled={inFlight} onClick={reconcile}>
                        Verifica se la revoca è già registrata
                    </button>
                )}
                {phase === 'confirmed' && (
                    <p role="status">{terminalErasure
                        ? 'Cancellazione sanitaria completata e attestata dal server. Le funzioni fitness restano sospese.'
                        : 'Il consenso sanitario è revocato. La cancellazione dei dati è in corso.'}</p>
                )}
                {terminalErasure && marker !== 'invalid' && localPurge !== 'complete' && (
                    <button type="button" className="btn btn-danger" disabled={inFlight} onClick={cleanDevice}>
                        Rimuovi i dati sanitari da questo dispositivo
                    </button>
                )}
                {localPurge === 'complete' && (
                    <p role="status">I dati sanitari di questo account sono stati rimossi dal dispositivo.
                        Il consenso resta revocato.</p>
                )}
                {localPurge === 'error' && (
                    <p role="alert">La rimozione locale non è confermata. Puoi riprovare con la stessa sessione.</p>
                )}
                {phase === 'error' && marker === 'none' && (
                    <p role="alert">Non è stato possibile avviare la revoca.
                        La richiesta non è stata confermata. Verifica la sessione.</p>
                )}
            </section>
        </section>
    );
}
