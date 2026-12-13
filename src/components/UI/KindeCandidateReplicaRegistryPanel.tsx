import { useEffect, useRef } from 'react';
import { useKindeReplicaRegistryPanelController, type KindeReplicaRegistrySession } from './useKindeReplicaRegistryPanelController';
import { KindeCandidateJsonPanel } from './KindeCandidateJsonPanel';
import './kinde-replica-registry.css';

function dateText(milliseconds: number): string {
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? 'Data non rappresentabile'
        : new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

/** Candidate-only read surface: never infers a physical device from a slot. */
export function KindeCandidateReplicaRegistryPanel({ session, entryRecovery = false, settingsMode = false, onRetirementVerified }: {
    session: KindeReplicaRegistrySession;
    entryRecovery?: boolean;
    settingsMode?: boolean;
    onRetirementVerified?: () => void;
}) {
    const {
        state, selected, setSelected, confirmed, setConfirmed, maintenance,
        pendingState, setPendingState, cancelConfirmed, setCancelConfirmed, cancelOutcome,
        offlineState, recoveryState, conflictPreservation, transferDraft,
        conflictDecisions, conflictIndex, setConflictIndex, receiptState,
        inspect, manage, inspectPending, cancelPending, inspectOffline,
        inspectRecovery, preserveConflicts, saveTransferDraft,
        inspectDecisions, chooseConflict, recoverReceipt, entries, active, disabled,
    } = useKindeReplicaRegistryPanelController(session);

    const started = useRef(false);
    useEffect(() => {
        if (!entryRecovery || started.current || session.busy) return;
        let cancelled = false;
        queueMicrotask(() => {
            if (cancelled || started.current) return;
            started.current = true;
            inspect();
        });
        return () => { cancelled = true; };
    }, [entryRecovery, session.busy, inspect]);
    const retirementNotified = useRef(false);
    useEffect(() => {
        if (maintenance !== 'retired') {
            retirementNotified.current = false;
            return;
        }
        if (!entryRecovery || !onRetirementVerified || session.busy || retirementNotified.current) return;
        let cancelled = false;
        // The account action lock and the realm's enabled fence must have
        // settled before the parent requests another guarded readiness.
        queueMicrotask(() => {
            if (cancelled || retirementNotified.current) return;
            retirementNotified.current = true;
            onRetirementVerified();
        });
        return () => { cancelled = true; };
    }, [maintenance, entryRecovery, onRetirementVerified, session.busy]);
    const visibleEntries = entryRecovery ? entries.filter(([, entry]) => entry.status === 'active') : entries;
    const registry = <>
            {state.kind === 'loading' && <p role="status">Lettura del registro in corso…</p>}
            {state.kind === 'unavailable' && <p role="alert">Registro non verificabile in questa sessione. Nessuna replica o dato locale è stato modificato.</p>}
            {state.kind === 'observed' && (
                <div>
                    <p role="status">{entryRecovery ? `${active} ${active === 1 ? 'registrazione attiva' : 'registrazioni attive'}`
                        : `${active} ${active === 1 ? 'replica contrassegnata attiva' : 'repliche contrassegnate attive'} nel registro, su ${entries.length} ${entries.length === 1 ? 'registrazione' : 'registrazioni'}.`}</p>
                    {visibleEntries.length === 0
                        ? <p>{entryRecovery ? 'Nessuna registrazione attiva nel registro. Riprova ad aprire il diario.' : 'Il registro verificato non contiene ancora repliche.'}</p>
                        : <ol className="kinde-replica-registry__list">
                            {visibleEntries.map(([slot, entry]) => (
                                <li key={slot + ':' + entry.generation}>
                                    <strong>{entryRecovery ? `Registrazione ${slot}` : `Replica ${slot} · generazione ${entry.generation}`}</strong>
                                    {!entryRecovery && <span>Stato nel registro: {entry.status === 'active' ? 'attiva' : 'ritirata'}</span>}
                                    <span>{entryRecovery ? 'Ultimo aggiornamento registrato: ' : 'Ultimo checkpoint: '}{dateText(entry.checkpointAtMs)}</span>
                                    {!entryRecovery && <span>Scadenza registrata: {dateText(entry.leaseUntilMs)}</span>}
                                    {entry.status === 'active' && <button className="btn" type="button"
                                        disabled={disabled}
                                        onClick={() => {
                                            setSelected({ slot, replicaId: entry.replicaId, generation: entry.generation,
                                                lastSeq: entry.lastSeq, checkpointAtMs: entry.checkpointAtMs,
                                                leaseUntilMs: entry.leaseUntilMs });
                                            setConfirmed(false);
                                        }}>{entryRecovery ? 'Rimuovi registrazione' : 'Prepara ritiro replica'} {slot}</button>}
                                    {selected?.slot === slot && selected.replicaId === entry.replicaId
                                        && selected.generation === entry.generation && <div className="kinde-replica-registry__confirmation">
                                            {entryRecovery ? <p><strong>Attenzione:</strong> prima di rimuovere questa registrazione, assicurati che le modifiche rimaste offline sull’altro dispositivo siano sincronizzate: potresti non riuscire a recuperarle. L’account e i dati già sincronizzati restano. Se questo browser ha una registrazione in sospeso, sarà annullata solo dopo verifica, senza cancellare i dati locali.</p>
                                                : <p><strong>Attenzione:</strong> ritirare la replica {slot} può impedire di recuperare modifiche rimaste soltanto offline su quel dispositivo. Non è un logout, una cancellazione dell’account o una prova che il dispositivo sia online. Verifica prima le copie locali. Se questo browser ha una prima registrazione in sospeso, la richiesta sarà annullata solo dopo la verifica del server, senza cancellare il journal locale.</p>}
                                            <label><input type="checkbox" checked={confirmed}
                                                disabled={disabled}
                                                onChange={event => setConfirmed(event.target.checked)} /> {entryRecovery ? 'Confermo di voler rimuovere questa registrazione e accetto il rischio di perdere modifiche offline non sincronizzate.' : 'Confermo di voler ritirare questa replica tecnica e di accettare il rischio di perdita delle modifiche offline non sincronizzate.'}</label>
                                            <button className="btn btn-primary" type="button"
                                                disabled={!confirmed || disabled}
                                                onClick={() => manage(selected)}>{entryRecovery ? 'Conferma rimozione' : 'Conferma ritiro replica'} {slot}</button>
                                            <button className="btn" type="button"
                                                disabled={disabled}
                                                onClick={() => { setSelected(null); setConfirmed(false); }}>Annulla selezione</button>
                                        </div>}
                                    {!entryRecovery && <details>
                                        <summary className="disclosure-summary">Identificativo tecnico e sequenza</summary>
                                        <code>{entry.replicaId}</code>
                                        <span>Sequenza confermata: {entry.lastSeq}</span>
                                    </details>}
                                </li>
                            ))}
                        </ol>}
                    <p>{entryRecovery ? 'Lo stato registrato non indica se il dispositivo è online o se la registrazione è ancora valida.'
                        : 'Lo stato del registro non dimostra che un dispositivo sia online o che tutte le modifiche offline siano state inviate. Il ritiro richiede la tua conferma e una verifica del server; non elimina le modifiche conservate sul dispositivo.'}</p>
                </div>
            )}
    </>;

    const advanced = <>
            <button type="button" className="btn" onClick={() => manage()}
                disabled={disabled}>
                Verifica una richiesta di ritiro in sospeso
            </button>
            <button type="button" className="btn" onClick={inspectPending} disabled={disabled}>
                {pendingState.kind === 'loading' ? 'Verifica richiesta locale…' : 'Esamina una richiesta da annullare'}
            </button>
            <button type="button" className="btn" onClick={inspectOffline} disabled={disabled}>
                {offlineState.kind === 'loading' ? 'Controllo modifiche offline…' : 'Controlla modifiche offline su questo dispositivo'}
            </button>
            {offlineState.kind === 'loading' && <p role="status">Verifica dell’archivio cifrato in corso, senza sincronizzare o modificare i dati…</p>}
            {offlineState.kind === 'unavailable' && <p role="alert">Non è possibile verificare il journal locale con questa sessione e questo archivio. Nessuna operazione è stata eseguita: non cancellare i dati del dispositivo.</p>}
            {offlineState.kind === 'observed' && <div className="kinde-replica-registry__confirmation">
                {offlineState.result.kind === 'no-pending' && <p role="status">Nessuna operazione nel journal corrente di questo archivio al momento della verifica. Questo non verifica eventuali bozze device o altri dispositivi offline.</p>}
                {offlineState.result.kind === 'archived-consent-pending' && <p role="alert">Il journal corrente è vuoto, ma l’archivio conserva {offlineState.result.archivedOperations} operazioni storiche di un consenso precedente. Non sono autorizzate al replay con il consenso corrente: conserva la copia per un recupero esplicito.</p>}
                {offlineState.result.kind === 'transition-pending' && <p role="alert">Esiste una transizione di sincronizzazione da riconciliare prima di valutare il recupero. Operazioni nel journal: {offlineState.result.pendingOperations}. Nessun dato è stato scartato.</p>}
                {offlineState.result.kind === 'transition-pending' && offlineState.result.transition === 'sealed-delivery' && <button className="btn" type="button"
                    disabled={disabled} onClick={recoverReceipt}>Verifica la ricevuta di un invio sigillato</button>}
                {offlineState.result.kind === 'transition-pending' && offlineState.result.transition === 'replica-management' && <p role="status">Questa transizione non è un invio sigillato: per registrazione, ritiro o annullamento usa la verifica della richiesta corrispondente.</p>}
                {offlineState.result.kind === 'first-claim-pending' && <p role="status">Questo archivio conserva {offlineState.result.pendingOperations} operazioni locali e non ha ancora una replica assegnata. Non è un rientro di replica ritirata; non è stata effettuata alcuna registrazione.</p>}
                {offlineState.result.kind === 'active-pending' && <p role="status">La replica {offlineState.result.slot} (generazione {offlineState.result.generation}) risultava attiva nel registro verificato. Restano {offlineState.result.pendingOperations} operazioni locali non confermate: questa osservazione non è un ACK né autorizza il replay senza i controlli ordinari.</p>}
                {offlineState.result.kind === 'retired-pending' && <p role="alert"><strong>Recupero necessario:</strong> {offlineState.result.pendingOperations} operazioni restano nel journal locale senza ACK verificato della replica {offlineState.result.slot} (generazione {offlineState.result.generation}). La sua registrazione non è più utilizzabile ({offlineState.result.reason === 'retired' ? 'ritirata' : offlineState.result.reason === 'replaced' ? 'sostituita' : offlineState.result.reason === 'expired' ? 'scaduta' : 'non presente nel registro'}). Non eliminare l’archivio e non tentare di riattribuire automaticamente le modifiche: la riconciliazione causale è ancora da completare.</p>}
                {offlineState.result.kind === 'retired-pending' && <button className="btn" type="button" disabled={disabled}
                    onClick={inspectRecovery}>Analizza la copia cloud e i possibili conflitti</button>}
                {offlineState.result.kind === 'retired-pending' && <button className="btn" type="button"
                    disabled={disabled} onClick={inspectDecisions}>Esamina le alternative cifrate già conservate</button>}
                {offlineState.result.kind === 'retired-pending' && <KindeCandidateJsonPanel
                    label="Copia di sicurezza delle versioni per replica ritirata"
                    prepareLabel="Prepara copia delle versioni offline e cloud"
                    downloadLabel="Scarica le versioni separate"
                    errorMessage="Impossibile preparare una copia verificata: sessione, registro o dati potrebbero essere cambiati. L’archivio locale non è stato modificato."
                    sessionBusy={session.busy || disabled}
                    prepareFile={session.prepareCandidateRetiredReplicaEvidence}>
                    <p>Questa esportazione facoltativa conserva in un file JSON separato le versioni del cloud e di questo dispositivo, il journal non confermato e le bozze disponibili. <strong>Non recupera né sincronizza le modifiche</strong> e non sostituisce un backup ripristinabile.</p>
                    <p>Il file contiene dati sanitari in chiaro: salvalo in un luogo protetto e non condividerlo. Dopo il download, conserva anche l’archivio originale su questo dispositivo: il browser non può confermare che il file sia stato effettivamente salvato.</p>
                </KindeCandidateJsonPanel>}
                <p>Il controllo del journal è di sola lettura: il cloud può evolvere successivamente. La verifica separata di una ricevuta può confermare solo un invio originale già effettuato, senza cancellare bozze o operazioni successive.</p>
            </div>}
            {receiptState === 'working' && <p role="status">Verifica della ricevuta storica in corso, senza ritrasmissioni al cloud…</p>}
            {receiptState === 'acknowledged' && <p role="status">La ricevuta dell’invio originale è stata verificata e il suo ACK è stato salvato nell’archivio cifrato. Eventuali operazioni successive non sono state confermate.</p>}
            {receiptState === 'unconfirmed' && <p role="alert">Nessuna ricevuta storica verificabile: l’invio può avere esito incerto. Journal e ciphertext sono conservati senza inviare nuovi dati.</p>}
            {receiptState === 'none' && <p role="status">Non esiste un invio sigillato da confermare. Le altre richieste in sospeso richiedono la loro procedura dedicata.</p>}
            {receiptState === 'unknown' && <p role="alert">Impossibile concludere la verifica della ricevuta. Un ACK potrebbe essere stato salvato prima dell’errore: ricontrolla il journal e conserva l’archivio.</p>}
            {recoveryState.kind === 'loading' && <p role="status">Confronto cifrato completo con il cloud in corso, senza inviare modifiche…</p>}
            {recoveryState.kind === 'unavailable' && <p role="alert">Non è stato possibile verificare la copia cloud con una chiave cloud già emessa e la sessione corrente. L’esito resta sconosciuto: conserva l’archivio locale.</p>}
            {recoveryState.kind === 'observed' && <div className="kinde-replica-registry__confirmation">
                {recoveryState.result.kind === 'baseline-unchanged'
                    ? <p role="status">Alla revisione cloud {recoveryState.result.cloudRevision}, la copia remota corrispondeva alla base delle {recoveryState.result.pendingOperations} operazioni locali. Non sono state recuperate né confermate: occorrono ancora una nuova identità causale e prove aggiornate prima del trasferimento.</p>
                    : recoveryState.result.reason === 'cloud-diverged'
                        ? <p role="alert">La copia cloud è cambiata rispetto alla base locale. Sono stati osservati {recoveryState.result.evidence.changedCloudFieldStamps} stamp causali differenti, {recoveryState.result.evidence.pendingWithOverlappingCloudStamps} operazioni con possibili sovrapposizioni di campi, {recoveryState.result.evidence.entitiesWithCompetingVersions} giornate o allenamenti con versioni business differenti e {recoveryState.result.evidence.unclassifiedDocuments} documenti con divergenza non classificabile. Le modifiche su campi diversi della stessa giornata o dello stesso allenamento richiedono comunque riconciliazione: nessuna versione viene scelta o sovrascritta.</p>
                        : <p role="alert">Il confronto non permette il recupero: {recoveryState.result.reason === 'possible-lost-ack' ? 'potrebbe esistere un invio già applicato senza conferma locale.'
                            : recoveryState.result.reason === 'replica-active' ? 'la replica originale è ancora eleggibile nel registro.'
                                : recoveryState.result.reason === 'unverifiable-lineage' ? 'il registro non conserva una storia coerente della replica originale: non è possibile escludere invii precedenti.'
                                : recoveryState.result.reason === 'transition' ? 'esiste una richiesta o consegna cifrata da riconciliare.'
                                    : recoveryState.result.reason === 'local-replay-diverged' ? 'il journal non riproduce esattamente lo stato locale.'
                                        : recoveryState.result.reason === 'no-old-replica' ? 'manca un’identità causale originale verificabile.'
                                            : 'non esistono più operazioni pendenti nella copia riletta.'}</p>}
                {recoveryState.result.kind === 'reconciliation-required'
                    && recoveryState.result.reason === 'cloud-diverged'
                    && recoveryState.result.evidence.entitiesWithCompetingVersions > 0
                    && <button type="button" className="btn" disabled={disabled || conflictPreservation.kind === 'saved'}
                        onClick={preserveConflicts}>Conserva le versioni concorrenti nell’archivio cifrato</button>}
                {(recoveryState.result.kind === 'baseline-unchanged'
                    || (recoveryState.result.kind === 'reconciliation-required'
                        && recoveryState.result.reason === 'cloud-diverged'
                        && recoveryState.result.evidence.unclassifiedDocuments === 0))
                    && <button type="button" className="btn" disabled={disabled || transferDraft.kind === 'saved'}
                        onClick={saveTransferDraft}>Salva una proposta cifrata di recupero offline</button>}
                <p>Questo controllo non modifica, trasferisce o conferma alcun dato. Conserva la copia originale finché il recupero non è verificato.</p>
            </div>}
            {transferDraft.kind === 'working' && <p role="status">Nuova lettura cloud autenticata e salvataggio cifrato della proposta, senza inviare modifiche…</p>}
            {transferDraft.kind === 'saved' && <p role="status">Proposta cifrata salvata su questo dispositivo: {transferDraft.pending} operazioni originali, {transferDraft.conflicts} scelte di conflitto e revisione cloud osservata {transferDraft.revision}. Il journal originale resta intatto. Torna all’accesso al diario e ripeti la verifica dell’archivio. TheLogBook potrà tentare il recupero, anche richiedendo una nuova registrazione di sincronizzazione (massimo cinque attive). Le modifiche non sono ancora confermate dal server: conserva l’archivio originale.</p>}
            {transferDraft.kind === 'unavailable' && <p role="alert">Proposta non confermata. Potrebbero mancare scelte sui conflitti, o sessione, dati o cloud potrebbero essere cambiati. Conserva il journal, verifica le alternative e ripeti la diagnosi; un salvataggio già riuscito non va sovrascritto.</p>}
            {conflictPreservation.kind === 'working' && <p role="status">Nuovo confronto autenticato e salvataggio cifrato delle versioni: nessuna modifica inviata al cloud…</p>}
            {conflictPreservation.kind === 'saved' && <p role="status">{conflictPreservation.count === 1
                ? 'Conservata 1 entità con versioni concorrenti' : `Conservate ${conflictPreservation.count} entità con versioni concorrenti`}, insieme alle alternative e al journal originale, nell’archivio cifrato di questo dispositivo (revisione cloud osservata {conflictPreservation.revision}). L’anteprima classifica {conflictPreservation.automatic} entità con campi combinabili e {conflictPreservation.manual} che richiedono una scelta esplicita. Non è una prova di trasferibilità: nessuna versione è stata scelta o sincronizzata. Conserva questo dispositivo.</p>}
            {(conflictDecisions.kind === 'loading' || conflictDecisions.kind === 'saving')
                && <p role="status">{conflictDecisions.kind === 'loading'
                    ? 'Lettura delle versioni cifrate locali…' : 'Salvataggio cifrato della preferenza…'}</p>}
            {conflictDecisions.kind === 'unavailable' && <p role="alert">Non è possibile leggere o salvare la preferenza: sessione, consenso, revisione locale o archivio potrebbero essere cambiati. Nessuna alternativa viene eliminata. Ripeti il controllo.</p>}
            {conflictDecisions.kind === 'observed' && (() => {
                const { entries, decisions, drafts } = conflictDecisions.result;
                const entry = entries[conflictIndex];
                if (!entry) return null;
                const current = decisions.find(item => item.kind === entry.kind && item.entityId === entry.entityId);
                const combinable = drafts[conflictIndex]?.kind === 'automatic-candidate';
                return <div className="kinde-replica-registry__confirmation" aria-label="Preferenze di riconciliazione locali">
                    <p>Alternativa {conflictIndex + 1} di {entries.length}: {entry.kind === 'history' ? 'allenamento storico'
                        : entry.kind === 'nutrition' ? 'giornata nutrizionale' : 'allenamento attivo'}. Stato: {current
                        ? `preferenza ${current.choice === 'device' ? 'dispositivo' : current.choice === 'cloud'
                            ? 'cloud' : 'combinazione'} conservata` : 'nessuna preferenza scelta'}.</p>
                    <p>Confronta le versioni qui sotto prima di scegliere. Il cloud potrebbe già essere cambiato: questa scelta non recupera, cancella o sincronizza nulla.</p>
                    <details><summary className="disclosure-summary">Versione originale del dispositivo</summary>
                        <pre>{JSON.stringify(entry.device?.value ?? null, null, 2)}</pre></details>
                    <details><summary className="disclosure-summary">Versione osservata nel cloud</summary>
                        <pre>{JSON.stringify(entry.cloud?.value ?? null, null, 2)}</pre></details>
                    <details><summary className="disclosure-summary">Versione precedente comune</summary>
                        <pre>{JSON.stringify(entry.baseline?.value ?? null, null, 2)}</pre></details>
                    {combinable && <details><summary className="disclosure-summary">Proposta di combinazione dei campi</summary>
                        <pre>{JSON.stringify(drafts[conflictIndex].kind === 'automatic-candidate'
                            ? drafts[conflictIndex].value : null, null, 2)}</pre></details>}
                    <button type="button" className="btn" disabled={disabled}
                        onClick={() => chooseConflict('device')}>Preferisci la versione del dispositivo</button>
                    <button type="button" className="btn" disabled={disabled}
                        onClick={() => chooseConflict('cloud')}>Preferisci la versione cloud</button>
                    {combinable && <button type="button" className="btn" disabled={disabled}
                        onClick={() => chooseConflict('combined')}>Preferisci combinare i campi</button>}
                    {current && <button type="button" className="btn" disabled={disabled}
                        onClick={() => chooseConflict(null)}>Rimuovi la preferenza</button>}
                    <div><button type="button" className="btn" disabled={disabled || conflictIndex === 0}
                        onClick={() => setConflictIndex(index => index - 1)}>Precedente</button>
                    <button type="button" className="btn" disabled={disabled || conflictIndex + 1 >= entries.length}
                        onClick={() => setConflictIndex(index => index + 1)}>Successiva</button></div>
                    <p>Le preferenze sono conservate solo su questo dispositivo, senza modificare le versioni originali. Nessun salvataggio nel cloud è stato confermato.</p>
                </div>;
            })()}
            {conflictPreservation.kind === 'unavailable' && <p role="alert">Conservazione non confermata: una scheda concorrente, la sessione, il consenso o la copia cloud potrebbero essere cambiati. Verifica nuovamente l’archivio prima di riprovare. Non eliminare il journal originale.</p>}
            {pendingState.kind === 'loading' && <p role="status">Lettura della richiesta cifrata in corso…</p>}
            {pendingState.kind === 'none' && <p role="status">Nessuna richiesta di registrazione o ritiro in sospeso in questo archivio.</p>}
            {pendingState.kind === 'unavailable' && <p role="alert">Impossibile verificare una richiesta locale: nessun annullamento eseguito.</p>}
            {pendingState.kind === 'observed' && <div className="kinde-replica-registry__confirmation">
                <p><strong>Richiesta cifrata da verificare:</strong> {pendingState.mutation.kind === 'claim' ? 'registrazione della replica' : 'ritiro della replica'}.
                    {pendingState.mutation.slot !== null && <> Replica {pendingState.mutation.slot}, generazione {pendingState.mutation.generation}.</>}
                    {' '}Riferimento operazione: <code>{pendingState.mutation.mutationId}</code>.</p>
                {pendingState.mutation.cancellationRequested && <p role="alert">Annullamento già richiesto: occorre riconciliare la stessa richiesta con il server.</p>}
                <p>L’annullamento non elimina dati o modifiche locali. Se il server ha già eseguito la richiesta, non può annullarne retroattivamente gli effetti; servirà un recupero separato. Una risposta persa non prova l’annullamento.</p>
                <label><input type="checkbox" disabled={disabled} checked={cancelConfirmed}
                    onChange={event => setCancelConfirmed(event.target.checked)} /> Confermo di voler annullare proprio questa richiesta dopo averne letto il riferimento.</label>
                <button className="btn btn-primary" type="button" disabled={disabled || !cancelConfirmed}
                    onClick={cancelPending}>Conferma annullamento richiesta</button>
                <button className="btn" type="button" disabled={disabled}
                    onClick={() => { setPendingState({ kind: 'idle' }); setCancelConfirmed(false); }}>Torna senza modifiche</button>
            </div>}
            {cancelOutcome === 'working' && <p role="status">Annullamento e controllo della revisione server in corso…</p>}
            {cancelOutcome === 'cancelled' && <p role="status">Il server ha provato che la richiesta non è stata eseguita e l’annullamento è stato riconciliato. Il journal locale non è stato cancellato.</p>}
            {cancelOutcome === 'committed' && <p role="alert">La richiesta originale risulta già eseguita: l’annullamento non la ripristina. Procedi con il recupero della registrazione o del ritiro, senza crearne un’altra.</p>}
            {cancelOutcome === 'pending' && <p role="alert">Annullamento non ancora riconciliato. La decisione e la richiesta originali rimangono sigillate; esamina di nuovo la stessa richiesta.</p>}
            {cancelOutcome === 'unknown' && <p role="alert">Esito dell’annullamento sconosciuto. Non presumere successo: riesamina la richiesta locale prima di altre operazioni.</p>}
        </>;
    return (
        <section className={settingsMode ? 'kinde-replica-registry kinde-replica-registry--settings' : 'kinde-replica-registry'} aria-label="Registro repliche account">
            <h2>{entryRecovery ? 'Registrazioni di sincronizzazione' : 'Sincronizzazione e recupero'}</h2>
            {!entryRecovery && <p>Controlla le registrazioni di sincronizzazione e recupera le modifiche rimaste sul dispositivo. Una registrazione non identifica necessariamente un singolo telefono o computer.</p>}
            <button type="button" className="btn" onClick={inspect} disabled={disabled}>
                {state.kind === 'loading' ? 'Verifica in corso…' : entryRecovery ? 'Aggiorna elenco' : 'Consulta il registro'}
            </button>
            {(entryRecovery || settingsMode) && registry}
            {entryRecovery || settingsMode ? <details className="kinde-replica-registry__confirmation">
                <summary className="disclosure-summary">Altre opzioni di recupero</summary>
                {advanced}
            </details> : advanced}
            {maintenance === 'working' && <p role="status">Verifica del ritiro e delle ricevute in corso…</p>}
            {maintenance === 'retired' && <p role="status">Il ritiro è stato verificato sul registro. Consulta nuovamente il registro prima di altre operazioni; gli eventuali dati rimasti offline sull’altra replica non sono stati recuperati.</p>}
            {maintenance === 'none' && <p role="status">Nessuna richiesta di ritiro cifrata in sospeso in questo archivio locale.</p>}
            {maintenance === 'pending' && <p role="alert">Ritiro ancora da riconciliare: l’operazione e il journal locale sono conservati. Non ripetere la selezione; usa la verifica della richiesta in sospeso.</p>}
            {maintenance === 'unknown' && <p role="alert">Esito del ritiro non verificabile. La richiesta potrebbe essere già stata salvata o inviata: controlla la richiesta in sospeso prima di scegliere un’altra replica.</p>}
            {(entryRecovery || settingsMode) && (maintenance === 'pending' || maintenance === 'unknown') &&
                <button type="button" className="btn" disabled={disabled} onClick={() => manage()}>Verifica la rimozione in sospeso</button>}
            {!entryRecovery && !settingsMode && registry}
        </section>
    );
}
