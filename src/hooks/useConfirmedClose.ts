import { useEffect, useRef } from 'react';
import { useDialogStore } from '../store/useDialogStore';

/** «Chiudi» and «Annulla» drop what was typed: they ask first, but only when something would be lost. */
export function useConfirmedClose(close: () => void, losesInput: () => boolean) {
    const mounted = useRef(false);
    const showConfirm = useDialogStore(state => state.showConfirm);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    return async () => {
        if (losesInput() && !(await showConfirm('Vuoi uscire senza salvare? Quello che hai scritto andrà perso.',
            'Uscire senza salvare', { confirm: 'Esci', cancel: 'Continua a scrivere' }))) return;
        // The form may have gone while the question was open.
        if (mounted.current) close();
    };
}
