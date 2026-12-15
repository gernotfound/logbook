import type { useKindeCandidateFitnessLifecycle } from '../../contexts/auth/useKindeCandidateFitnessLifecycle';
import { useKindeCandidateProfile } from '../../hooks/profile/useKindeCandidateProfile';
import { useProfileEditor } from '../../hooks/profile/useProfileEditor';
import { accountFitnessProtocol } from '../../lib/auth/accountFitnessProtocol';
import type { KindeProfileDraft, ProfileRecoveryEntry } from '../../lib/auth/kindeCandidateProfileDraft';
import { useRef, useState } from 'react';
import { useDialogStore } from '../../store/useDialogStore';
import { KindeOnlineEditor } from '../UI/KindeOnlineEditor';
import DataBiometry from './DataBiometry';

type Realm = ReturnType<typeof useKindeCandidateFitnessLifecycle>;
type Snapshot = Extract<Realm['state'], { phase: 'ready' }>['snapshot'];
type DraftSave = Awaited<ReturnType<Realm['saveProfileDraft']>>;
const labels = { dob: 'Data di nascita', height: 'Altezza', gender: 'Sesso' };
const display = (value: string | null) => value === null || value === '' ? 'Non indicato' : value;

function OrdinaryBiometry({ realm }: { realm: Realm }) {
    const editor = useKindeCandidateProfile(realm);
    return realm.state.phase === 'ready' ? <DataBiometry editor={editor} /> : null;
}

function PersistedBiometry({ realm, snapshot, draft, save, discard }: {
    realm: Realm; snapshot: Snapshot; draft: KindeProfileDraft;
    save: (commit?: (realm: Realm, draft: KindeProfileDraft) => Promise<DraftSave>) => Promise<DraftSave>; discard: () => void;
}) {
    const showAlert = useDialogStore(state => state.showAlert);
    const editor = useProfileEditor({
        owner: snapshot.owner, profile: snapshot.data.profile, capture: realm.captureEditWitness,
        deviceDraft: draft, dispatch: async () => { await save(); },
    }, showAlert);
    const [review, setReview] = useState<ProfileRecoveryEntry[] | null>(null);
    const confirming = useRef(false);
    const [applying, setApplying] = useState(false);
    const canReview = !draft.initial.submitted && draft.initialReview.some(entry => entry.basis !== entry.current);
    const inspect = () => {
        const witness = realm.captureEditWitness();
        if (!witness?.isCurrent()) return;
        try { setReview(draft.reviewRecovery()); }
        catch { void showAlert('Impossibile verificare la bozza. La copia resta conservata.'); }
    };
    const recover = async () => {
        const witness = realm.captureEditWitness();
        const entries = review?.filter(entry => entry.status !== 'conflict') ?? [];
        if (!witness?.isCurrent() || !entries.length || confirming.current) return;
        confirming.current = true;
        setApplying(true);
        try {
            if (!await useDialogStore.getState().showConfirm(
                'Recuperare soltanto i campi indicati senza conflitti? Le altre modifiche restano sul dispositivo.',
                'Conferma recupero') || !witness.isCurrent()) return;
            await save((active, handle) => active.saveProfileDraft(handle, { kind: 'profile-recovery', entries }));
        } catch {
            if (witness.isCurrent()) void showAlert('Recupero non confermato. Riapri la verifica: la bozza resta conservata.');
        } finally { confirming.current = false; setApplying(false); }
    };
    return <>
        {draft.initial.submitted && <p role="status">Salvataggio da verificare. La bozza è conservata sul dispositivo.</p>}
        <fieldset disabled={draft.initial.submitted || review !== null} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <DataBiometry editor={editor} />
        </fieldset>
        {canReview && !review && <button type="button" className="btn" onClick={inspect}>Confronta la bozza con il profilo attuale</button>}
        {review && <section aria-label="Recupero bozza profilo">
            <h2>Confronto delle modifiche</h2>
            <p>I campi in conflitto non verranno sovrascritti.</p>
            {review.map(entry => <div key={entry.field}>
                <h3>{labels[entry.field]}</h3>
                <dl>
                    <dt>Prima della modifica</dt><dd>{display(entry.basis)}</dd>
                    <dt>Bozza locale</dt><dd>{display(entry.proposed)}</dd>
                    <dt>Dato attuale</dt><dd>{display(entry.current)}</dd>
                </dl>
                <p>{entry.status === 'conflict' ? 'In conflitto: bozza conservata.'
                    : entry.status === 'already-current' ? 'Già presente nel profilo attuale.' : 'Recuperabile.'}</p>
            </div>)}
            <button type="button" className="btn" disabled={applying || !review.some(entry => entry.status !== 'conflict')}
                onClick={() => { void recover(); }}>Recupera solo i campi senza conflitto</button>
            <button type="button" className="btn" disabled={applying} onClick={() => setReview(null)}>Annulla</button>
        </section>}
        {!review && (editor.hasDeviceDraft || draft.initial.submitted) && <>
            {!draft.initial.submitted && <p role="status">Bozza cifrata conservata su questo dispositivo. Salvataggio online non ancora confermato.</p>}
            <button type="button" className="btn" onClick={discard}>Elimina bozza locale</button>
        </>}
    </>;
}

/** The verified realm owns both the visible profile and its writer. */
export function KindeCandidateBiometry({ realm, isActive = true }: { realm: Realm; isActive?: boolean }) {
    if (accountFitnessProtocol() !== 4) return <OrdinaryBiometry realm={realm} />;
    if (!isActive || realm.state.phase !== 'ready') return null;
    const { snapshot } = realm.state;
    return <KindeOnlineEditor realm={realm} snapshot={snapshot} label="il profilo biometrico"
        open={active => active.openProfileDraft()} saveDraft={(active, draft) => active.saveProfileDraft(draft)}
        View={PersistedBiometry} />;
}
