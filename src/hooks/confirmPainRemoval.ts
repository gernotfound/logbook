import { getMuscleName } from '../lib/calc/muscleNames';
import { useDialogStore } from '../store/useDialogStore';

export const confirmPainRemoval = (muscleId: string) =>
    useDialogStore.getState().showConfirm(`Rimuovere “${getMuscleName(muscleId)}” dai muscoli doloranti?`);
