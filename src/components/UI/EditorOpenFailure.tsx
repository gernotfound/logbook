import type { useKindeOnlineEditor } from '../../hooks/useKindeOnlineEditor';

export type OpenFailure = ReturnType<typeof useKindeOnlineEditor>['failure'];

/** An editor that opens with its page did not open: one way out, chosen by the cause. */
export function EditorOpenFailure({ failure, label }: { failure: OpenFailure; label: string }) {
    if (!failure) return null;
    return failure.removeCopy
        ? <p role="alert">Quello che avevi lasciato a metà non si può più leggere: per aprire {label} bisogna eliminarlo. <button type="button" className="btn" onClick={failure.removeCopy}>Elimina la copia</button></p>
        : <p role="alert">Non è stato possibile aprire {label}. Se avevi scritto qualcosa, è ancora su questo dispositivo. <button type="button" className="btn" onClick={failure.reopen}>Riprova</button></p>;
}
