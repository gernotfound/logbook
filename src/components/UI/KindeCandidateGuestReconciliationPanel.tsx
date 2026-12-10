import type { GuestKindeReconciliationObservation } from '../../lib/auth/kindeCandidateGuestReconciliationInspection';
import type { GuestOriginalRecoveryAction } from '../../lib/auth/kindeCandidateGuestOriginalRecovery';

export function KindeCandidateGuestReconciliationPanel({
    businessComparison, busy, onVerifyCurrentCheckpoint, onStageChanges,
    onSelectEquivalent, onResumeBatch, onSelectAfterReadback, onRecoverOriginal,
}: {
    businessComparison: GuestKindeReconciliationObservation;
    busy: boolean;
    onVerifyCurrentCheckpoint: () => void;
    onStageChanges: (checkpointDigest: string) => void;
    onSelectEquivalent: (checkpointDigest: string) => void;
    onResumeBatch: (batchId: string) => void;
    onSelectAfterReadback: (batchId: string) => void;
    onRecoverOriginal: (action: GuestOriginalRecoveryAction) => void;
}) {
    return (
        <div role="status" aria-label="Confronto dati ospite e copia Kinde">
            <p>{businessComparison.comparison.kind === 'business-identical'
                ? 'Nessuna differenza nei dati business confrontabili.'
                : 'Sono presenti differenze nei dati business: nessuna fusione automatica.'}</p>
            <p>Allenamenti: {businessComparison.comparison.workouts.additions} aggiunti,
                {' '}{businessComparison.comparison.workouts.edits} modificati,
                {' '}{businessComparison.comparison.workouts.removals} rimossi.
                Giornate alimentari: {businessComparison.comparison.nutritionDays.additions} aggiunte,
                {' '}{businessComparison.comparison.nutritionDays.edits} modificate,
                {' '}{businessComparison.comparison.nutritionDays.removals} rimosse.
                Altre sezioni modificate: {businessComparison.comparison.rootFieldsChanged}.</p>
            {businessComparison.comparison.unclassifiedChanges && (
                <p role="alert">Ci sono anche differenze non classificabili con sicurezza.</p>
            )}
            {businessComparison.historicalD1Readback && (
                <>
                    <p>Per queste copie una rilettura D1 precedente ha verificato la revisione {businessComparison.historicalD1Readback.d1Revision}
                        {businessComparison.historicalD1Readback.coverage === 'prefix'
                            ? ' limitata ai batch già confermati.' : ' per l’intero trasferimento originale.'}
                        Prima di scrivere dati serve una nuova verifica su Cloudflare.</p>
                    <button className="btn" type="button" disabled={busy}
                        onClick={onVerifyCurrentCheckpoint}>
                        Verifica l’archivio D1 attuale e confronta le modifiche
                    </button>
                </>
            )}
            {(businessComparison.currentD1Checkpoint ?? businessComparison.savedD1Checkpoint) && (() => {
                const checkpoint = (businessComparison.currentD1Checkpoint ?? businessComparison.savedD1Checkpoint)!;
                const comparison = checkpoint.comparison;
                return <div role={comparison.kind === 'no-collisions' ? 'status' : 'alert'}>
                    <p>{businessComparison.currentD1Checkpoint ? 'Archivio D1 autenticato'
                        : 'Ultima verifica D1 salvata (da riconfermare)'}: revisione {checkpoint.revision},
                        {' '}{checkpoint.documentCount} documenti.</p>
                    {comparison.kind === 'incomplete-original'
                        ? <p>Il trasferimento originale è ancora parziale: non è possibile classificare tutte le modifiche.</p>
                        : <p>Modifiche ospite indipendenti: {comparison.independentGuestChanges};
                            {' '}già presenti su D1: {comparison.alreadyPresentInCloud};
                            {' '}in conflitto: {comparison.conflictingGuestChanges};
                            {' '}da verificare causalmente: {comparison.causallyUncertainGuestChanges}.
                            {comparison.kind === 'unclassified' ? ' Restano differenze non classificabili.' : null}</p>}
                    {businessComparison.currentD1Checkpoint && comparison.kind === 'incomplete-original'
                        && !businessComparison.originalImportCanStage && !businessComparison.originalImportRecovery && (
                        <p>Il prossimo invio non è stato autorizzato: i documenti da importare devono essere distinti dalle scritture account già presenti.</p>
                    )}
                    {checkpoint.originalSuccessor && (
                        <p>Sono presenti scritture account successive: restano separate dal trasferimento originale e saranno conservate.</p>
                    )}
                    <p>La verifica è salvata nel vault cifrato. Non è un trasferimento né un’autorizzazione alla scrittura.</p>
                </div>;
            })()}
            {businessComparison.currentD1Checkpoint?.comparison.kind === 'incomplete-original'
                && businessComparison.originalImportCanStage
                && !businessComparison.originalImportRecovery && (
                <button className="btn" type="button" disabled={busy}
                    onClick={() => onRecoverOriginal({ kind: 'stage',
                        checkpointDigest: businessComparison.currentD1Checkpoint!.checkpointDigest })}>
                    Prepara il prossimo batch del trasferimento originale
                </button>
            )}
            {businessComparison.originalImportRecovery?.kind === 'staged' && (
                <button className="btn" type="button" disabled={busy}
                    onClick={() => {
                        const recovery = businessComparison.originalImportRecovery;
                        if (recovery?.kind === 'staged') onRecoverOriginal({ kind: 'resume', batchId: recovery.batchId });
                    }}>
                    Invia il batch originale preparato
                </button>
            )}
            {businessComparison.originalImportRecovery?.kind === 'verify' && (
                <button className="btn" type="button" disabled={busy}
                    onClick={() => onRecoverOriginal({ kind: 'verify' })}>
                    Verifica il trasferimento originale dopo la ricevuta
                </button>
            )}
            {businessComparison.currentD1Checkpoint?.comparison.kind === 'no-collisions'
                && businessComparison.historicalD1Readback?.coverage === 'complete'
                && businessComparison.currentD1Checkpoint.comparison.independentGuestChanges > 0
                && !businessComparison.reconciliationBatch && (
                <button className="btn" type="button" disabled={busy}
                    onClick={() => onStageChanges(businessComparison.currentD1Checkpoint!.checkpointDigest)}>
                    Prepara le modifiche ospite per la sincronizzazione
                </button>
            )}
            {businessComparison.comparison.kind === 'business-identical'
                && !businessComparison.guestCiphertextMatchesEscrow
                && businessComparison.currentD1Checkpoint?.comparison.kind === 'no-collisions'
                && !businessComparison.currentD1Checkpoint.originalSuccessor
                && businessComparison.currentD1Checkpoint.revision === businessComparison.historicalD1Readback?.d1Revision
                && businessComparison.historicalD1Readback?.coverage === 'complete'
                && !businessComparison.reconciliationBatch && (
                <button className="btn btn-primary" type="button" disabled={busy}
                    onClick={() => onSelectEquivalent(businessComparison.currentD1Checkpoint!.checkpointDigest)}>
                    Continua nell’account senza nuovi invii
                </button>
            )}
            {businessComparison.reconciliationBatch && (
                <>
                    <p role="status">{businessComparison.reconciliationBatch.verifiedRevision !== undefined
                        ? (businessComparison.reconciliationReadbackCurrent
                            ? 'Ricevuta D1 confermata e archivio account riletto. Le copie originali restano protette.'
                            : 'Precedente rilettura D1 salvata nel vault: da riconfermare. Le copie originali restano protette.')
                        : businessComparison.reconciliationBatch.receiptRevision !== undefined
                            ? 'Ricevuta D1 salvata; rilettura completa da riconfermare.'
                            : 'Modifiche preparate nel journal cifrato. Nessun nuovo invio D1 confermato.'}</p>
                    <button className="btn" type="button" disabled={busy}
                        onClick={() => onResumeBatch(businessComparison.reconciliationBatch!.batchId)}>
                        {businessComparison.reconciliationBatch.verifiedRevision !== undefined
                            ? 'Riconferma le modifiche su D1' : 'Riprendi la sincronizzazione delle modifiche'}
                    </button>
                    {businessComparison.reconciliationBatch.verifiedRevision !== undefined && (
                        <button className="btn btn-primary" type="button" disabled={busy}
                            onClick={() => onSelectAfterReadback(businessComparison.reconciliationBatch!.batchId)}>
                            Continua nell’account dopo la verifica
                        </button>
                    )}
                </>
            )}
            {businessComparison.localAccountComparison && (
                <p role={businessComparison.localAccountComparison.kind === 'local-no-collisions'
                    ? 'status' : 'alert'}>
                    Confronto con la copia locale dell’account: modifiche ospite senza
                    collisioni locali visibili: {' '}
                    {businessComparison.localAccountComparison.independentGuestChanges};
                    {' '}già presenti nell’account: {' '}
                    {businessComparison.localAccountComparison.alreadyPresentLocally};
                    {' '}in conflitto: {' '}
                    {businessComparison.localAccountComparison.conflictingGuestChanges}.
                    {businessComparison.localAccountComparison.kind === 'unclassified'
                        ? ' Altre differenze non sono classificabili con sicurezza.'
                        : null}
                    {' '}Questa osservazione non verifica la copia D1, la causalità
                    né autorizza il recupero dei dati.
                </p>
            )}
            <p>{businessComparison.guestCiphertextMatchesEscrow
                ? 'Il ciphertext ospite coincide con la copia originale.'
                : 'Il ciphertext ospite è diverso dalla copia originale.'}
                {' '}La verifica non attesta che gli eventuali cambiamenti
                successivi siano stati sincronizzati. Le copie e i journal
                restano intatti; gli editor account non vengono sbloccati.</p>
        </div>
    );
}
