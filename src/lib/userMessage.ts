/**
 * An error whose text was written for the person using the app. Every other
 * error may carry technical or English browser text: it stays in the console
 * and the screen shows a plain fallback instead.
 */
export class UserMessageError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'UserMessageError';
    }
}

export const userMessage = (error: unknown, fallback: string): string =>
    error instanceof UserMessageError ? error.message : fallback;

/** Runs a step that depends only on the chosen file, before any save starts:
 * whatever fails here is the file's fault and nothing has been imported. */
export function readingShareFile<T>(step: () => T): T {
    try { return step(); }
    catch (error) {
        if (error instanceof UserMessageError) throw error;
        throw new UserMessageError('Il file è rovinato o non è un file di condivisione di TheLogBook. I tuoi dati non sono cambiati.', { cause: error });
    }
}

/** The device refused a write or can no longer be read: the last edit is not safe. */
export const DEVICE_SAVE_FAILED = 'Il salvataggio su questo dispositivo non è riuscito. L’ultima modifica potrebbe andare persa: annotala, libera spazio e riapri TheLogBook. Non cancellare i dati del browser.';
export const DEVICE_DRAFT_FAILED = 'Una bozza su questo dispositivo non si può leggere o salvare. Quella precedente non è stata cancellata. Riapri TheLogBook prima di continuare.';
export const UNEXPECTED_FAILURE = 'Operazione non riuscita. Riapri TheLogBook e controlla i dati prima di riprovare.';
export const UPDATE_REQUIRED = 'Questa versione di TheLogBook è troppo vecchia per aprire i tuoi dati. Non sono stati cancellati: aggiorna l’app.';
export const UPDATE_FAILED = 'L’aggiornamento non è riuscito. Riprova. Non serve cancellare i dati.';
export const UPDATE_BLOCKED = 'Aggiornamento fermato: le ultime modifiche non sono salvate e potrebbero andare perse. Annotale, poi riapri TheLogBook. Non cancellare i dati del browser.';
export const UPDATE_NEEDS_NETWORK = 'Per aggiornare serve la connessione. Riprova quando torna la rete.';
export const DEVICE_DRAFT_VOLATILE = 'Quello che stai scrivendo non è ancora salvato: se chiudi l’app lo perdi.';
export const SESSION_CLOSED_ELSEWHERE = 'Sei uscito da un’altra scheda: da qui non si può più modificare il diario. Riapri TheLogBook.';
export const TIMER_UNAVAILABLE = 'Il timer non è disponibile su questo dispositivo in questo momento. Riapri TheLogBook.';

/** Account drafts: written on the device, not yet proven online. */
export const DRAFT_ONLY_HERE = 'Non ancora salvato online. La bozza è solo su questo dispositivo.';
export const DRAFT_NOT_ONLINE = 'Il salvataggio online non è confermato. Quello che hai scritto resta su questo dispositivo: riprova.';
export const DRAFT_NOT_DELETED = 'La bozza non è stata eliminata: è ancora su questo dispositivo. Riprova.';
export const DRAFT_CHANGE_FAILED = 'L’ultima modifica non è stata salvata. Restano i valori di prima: riprova.';
/** The same record seen by the person: something typed, left open and not saved. */
export const INPUT_NOT_STORED = 'L’ultima modifica non è stata salvata. Chiudi e riapri: ritrovi i valori scritti prima.';
export const INPUT_NOT_CANCELLED = 'L’annullamento non è riuscito: quello che hai scritto è ancora su questo dispositivo. Riprova.';

/** Neutral for screens shared by guest and account: a lost answer may still be a success. */
export const saveUnconfirmed = (what: string): string =>
    `Il salvataggio ${what} non è confermato. Controlla il dato prima di riprovare.`;
export const SHARE_FILE_TOO_LARGE = 'Il file è troppo grande per essere importato. I tuoi dati non sono cambiati.';
export const IMPORT_UNCERTAIN = 'Non è certo che l’importazione sia riuscita. Guarda se esercizi e schede sono già nel diario prima di riprovare.';
export const IMPORT_CHANGED_MEANWHILE = 'Il diario è cambiato durante l’anteprima: nessun dato è stato importato. Ripeti l’importazione.';
