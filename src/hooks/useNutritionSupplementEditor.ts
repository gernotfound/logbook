import { useMemo, useRef, useState } from 'react';
import { EMPTY_SUPPLEMENT_FORM, supplementFormChanged, supplementFormFrom, parseOptionalDose, validateSupplementForm, type SupplementEditorFormValues } from '../lib/nutrition/supplementDraft';
import type { createSupplementActions } from '../lib/nutrition/supplementActions';
import { generateUniqueName } from '../lib/utils/string';
import { useDialogStore } from '../store/useDialogStore';
import type { Supplement, SupplementIntake } from '../types';
import type { CaptureNutritionSession } from './useNutritionMealEditor';
import { confirmLeaving } from './useConfirmedClose';
import { saveUnconfirmed } from '../lib/userMessage';

export function useNutritionSupplementEditor({
    library, intakes, actions, capture,
}: {
    library: Supplement[];
    intakes: SupplementIntake[];
    actions: ReturnType<typeof createSupplementActions>;
    capture: CaptureNutritionSession;
}) {
    const { saveSupplementToLibrary, deleteSupplementFromLibrary, addIntake, removeIntake } = actions;
    const showConfirm = useDialogStore(state => state.showConfirm);
    const showAlert = useDialogStore(state => state.showAlert);
    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [form, setForm] = useState(EMPTY_SUPPLEMENT_FORM);
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const pendingIntakes = useRef(new Set<string>());
    const [quickInputs, setQuickInputs] = useState<Record<string, string>>({});

    const sortedSupplements = useMemo(
        () => [...library].sort((a, b) => a.name.localeCompare(b.name)),
        [library],
    );
    const intakesBySupplement = useMemo(() => {
        const grouped = new Map<string, SupplementIntake[]>();
        for (const intake of intakes) {
            const list = grouped.get(intake.supplementId);
            if (list) list.push(intake);
            else grouped.set(intake.supplementId, [intake]);
        }
        return grouped;
    }, [intakes]);

    const losesInput = () => showForm && supplementFormChanged(form, library.find(item => item.id === editingId));
    const openForm = async (supplement?: Supplement) => {
        // Opening another supplement replaces what is being written.
        const session = capture();
        if (losesInput() && (!(await confirmLeaving()) || !session?.isCurrent())) return;
        setEditingId(supplement?.id ?? null);
        setForm(supplementFormFrom(supplement));
        setShowForm(true);
    };
    const closeForm = () => {
        setShowForm(false);
        setEditingId(null);
    };
    const cancelForm = async () => {
        if (losesInput() && !(await confirmLeaving())) return;
        closeForm();
    };
    const save = async () => {
        if (savingRef.current) return;
        const session = capture();
        if (!session?.isCurrent()) return;
        const validated = validateSupplementForm(form);
        if (!validated.ok) { await showAlert(validated.message); return; }
        savingRef.current = true;
        setSaving(true);
        try {
            await saveSupplementToLibrary(validated.fields, editingId ?? undefined);
            if (session.isCurrent()) {
                closeForm();
                setForm(EMPTY_SUPPLEMENT_FORM);
            }
        } catch {
            if (session.isCurrent()) await showAlert(saveUnconfirmed('dell’integratore'));
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };
    const duplicate = async (supplement: Supplement) => {
        const session = capture();
        if (!session?.isCurrent()) return;
        const name = generateUniqueName(supplement.name, library.map(item => item.name));
        try {
            await saveSupplementToLibrary({ ...supplement, name });
        } catch {
            if (session.isCurrent()) await showAlert('Non è certo che l’integratore sia stato duplicato. Controlla prima di riprovare.');
        }
    };
    const removeSupplement = async (id: string) => {
        const session = capture();
        if (!session?.isCurrent()) return;
        // The global dialog can outlive the archive view.
        const confirmed = await showConfirm("Eliminare questo integratore dalla libreria?");
        if (confirmed && session.isCurrent()) await deleteSupplementFromLibrary(id);
    };
    const recordIntake = async (supplement: Supplement) => {
        const { id, portion } = supplement;
        if (pendingIntakes.current.has(id)) return;
        const session = capture();
        if (!session?.isCurrent()) return;
        const entered = quickInputs[id] ?? portion?.toString() ?? '';
        const amount = parseOptionalDose(entered);
        if (amount == null) {
            await showAlert('Inserisci una quantità valida da assumere.');
            return;
        }
        pendingIntakes.current.add(id);
        try {
            await addIntake(id, amount);
            if (session.isCurrent()) setQuickInputs(previous => {
                if (previous[id] !== undefined && previous[id] !== entered) return previous;
                const next = { ...previous };
                delete next[id];
                return next;
            });
        } catch {
            if (session.isCurrent()) await showAlert(saveUnconfirmed('dell’assunzione'));
        } finally {
            pendingIntakes.current.delete(id);
        }
    };
    return {
        showForm, editing: editingId !== null, form, saving, sortedSupplements, intakesBySupplement, quickInputs,
        openForm, cancelForm, save, duplicate, removeSupplement, recordIntake, removeIntake,
        changeForm: (field: keyof SupplementEditorFormValues, value: string) =>
            setForm(previous => ({ ...previous, [field]: value })),
        changeQuickInput: (id: string, value: string) => setQuickInputs(previous => ({ ...previous, [id]: value })),
    };
}
