import { useDialogStore } from '../store/useDialogStore';
import type { LoggedMealItem } from '../types';

export const confirmMealRemoval = ({ name }: Pick<LoggedMealItem, 'name'>) =>
    useDialogStore.getState().showConfirm(`Rimuovere “${name}” dai pasti del giorno?`);
