import { Plus } from 'lucide-react';
import type { useNutritionSupplementEditor } from '../../hooks/useNutritionSupplementEditor';
import type { Supplement } from '../../types';
import { NutritionDateNavigator } from './meals/NutritionDateNavigator';
import { SupplementCard } from './SupplementCard';
import { SupplementEditorForm } from './SupplementEditorForm';

export function NutritionSupplementsForm({
    editor, date, setSelectedDate, intakeDisabled, intakeInputDisabled, closeDisabled,
}: {
    editor: Omit<ReturnType<typeof useNutritionSupplementEditor>, 'openForm'>
        & { openForm: (supplement?: Supplement) => void | Promise<void> };
    date: string;
    setSelectedDate?: (date: string) => void;
    intakeDisabled?: (id: string) => boolean;
    intakeInputDisabled?: boolean;
    closeDisabled?: boolean;
}) {
    return (
        <div>
            {setSelectedDate && <NutritionDateNavigator targetDateStr={date} setSelectedDate={setSelectedDate} />}
            {editor.showForm
                ? <SupplementEditorForm editing={editor.editing} form={editor.form} disabled={editor.saving} closeDisabled={closeDisabled}
                    onChange={editor.changeForm} onCancel={() => { void editor.cancelForm(); }} onSave={() => { void editor.save(); }} />
                : <button type="button" className="btn btn-primary" style={{ width: '100%', marginBottom: '15px' }}
                    onClick={() => { void editor.openForm(); }}><Plus size={16} aria-hidden="true" /> Nuovo integratore</button>}

            {editor.sortedSupplements.length === 0
                ? <p className="text-muted text-center my-20">Non hai ancora aggiunto alcun integratore. Creane uno per iniziare a tracciarlo.</p>
                : editor.sortedSupplements.map(supplement => (
                    <SupplementCard key={supplement.id} supplement={supplement}
                        intakes={editor.intakesBySupplement.get(supplement.id) ?? []}
                        quickInput={editor.quickInputs[supplement.id]}
                        intakeDisabled={intakeDisabled?.(supplement.id)} intakeInputDisabled={intakeInputDisabled}
                        onQuickInputChange={value => editor.changeQuickInput(supplement.id, value)}
                        onEdit={() => { void editor.openForm(supplement); }}
                        onDuplicate={() => editor.duplicate(supplement)}
                        onDelete={() => editor.removeSupplement(supplement.id)}
                        onAddIntake={() => editor.recordIntake(supplement)}
                        onRemoveIntake={editor.removeIntake} />
                ))}
        </div>
    );
}
