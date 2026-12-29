import { useLayoutEffect, useRef } from 'react';
import { useDialogStore } from '../store/useDialogStore';

/** The one question asked before typed input is dropped. Ask it only when something would be lost. */
export const confirmLeaving = () => useDialogStore.getState().showConfirm(
    'Vuoi uscire senza salvare? Quello che hai scritto andrà perso.',
    'Uscire senza salvare', { confirm: 'Esci', cancel: 'Continua a scrivere' });

function useMounted() {
    const mounted = useRef(false);
    // Ready before the form is painted: a press in between would do nothing.
    useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    return mounted;
}

/** «Chiudi» and «Annulla» drop what was typed: they ask first, but only when something would be lost. */
export function useConfirmedClose(close: () => void, losesInput: () => boolean) {
    const mounted = useMounted();
    return async () => {
        if (losesInput() && !(await confirmLeaving())) return;
        // The form may have gone while the question was open.
        if (mounted.current) close();
    };
}

/** Taking an entry out of a form that is still open asks first, like every other removal. */
export function useConfirmedRemoval() {
    const mounted = useMounted();
    return async (question: string, remove: () => void) => {
        if (await useDialogStore.getState().showConfirm(question) && mounted.current) remove();
    };
}
