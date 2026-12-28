import type { Supplement, SupplementIntake } from '../../types';
import type { DomainOperation } from '../sync/domainOperations';
import { generateId } from '../utils/date';

export const EMPTY_SUPPLEMENTS: Supplement[] = [];
export const EMPTY_INTAKES: SupplementIntake[] = [];

export function createSupplementActions(date: string, {
    capture, dispatch, showAlert, showConfirm,
}: {
    capture: () => { isCurrent: () => boolean } | null;
    dispatch: (operation: DomainOperation) => Promise<void>;
    showAlert: (message: string) => Promise<unknown>;
    showConfirm: (message: string) => Promise<boolean>;
}) {
    const remove = async (operation: DomainOperation, message: string) => {
        const session = capture();
        if (!session?.isCurrent()) return;
        try {
            await dispatch(operation);
        } catch {
            if (session.isCurrent()) void showAlert(message);
        }
    };

    return {
        saveSupplementToLibrary(supplement: Omit<Supplement, 'id'>, editId?: string) {
            return dispatch({
                type: editId ? 'supplement.edit' : 'supplement.upsert',
                supplement: { ...supplement, id: editId || generateId('supp') },
            });
        },
        deleteSupplementFromLibrary(id: string) {
            return remove({ type: 'supplement.delete', id }, 'L’eliminazione dell’integratore non è confermata. Controlla prima di riprovare.');
        },
        addIntake(supplementId: string, amount: number) {
            return dispatch({
                type: 'supplement-intake.add', date,
                intake: { id: generateId('intake'), supplementId, amount, time: Date.now() },
            });
        },
        async removeIntake(intakeId: string, description: string) {
            const session = capture();
            if (!session?.isCurrent()) return;
            if (!(await showConfirm(`Rimuovere l’assunzione di ${description}?`)) || !session.isCurrent()) return;
            return remove({ type: 'supplement-intake.delete', date, intakeId }, 'L’eliminazione dell’assunzione non è confermata. Controlla prima di riprovare.');
        },
    };
}
