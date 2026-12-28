import type { Supplement } from '../../types';

export type SupplementEditorFormValues = { name: string; unit: string; target: string; portion: string };
export const EMPTY_SUPPLEMENT_FORM: SupplementEditorFormValues = { name: '', unit: 'g', target: '', portion: '' };

export function supplementFormFrom(supplement?: Supplement | null): SupplementEditorFormValues {
    return supplement ? {
        name: supplement.name, unit: supplement.unit,
        target: supplement.target?.toString() ?? '', portion: supplement.portion?.toString() ?? '',
    } : { ...EMPTY_SUPPLEMENT_FORM };
}

export const supplementFormChanged = (form: SupplementEditorFormValues, supplement?: Supplement | null) => {
    const original = supplementFormFrom(supplement);
    return (['name', 'unit', 'target', 'portion'] as const).some(field => form[field] !== original[field]);
};

export function parseOptionalDose(raw: string): number | null | undefined {
    if (!raw.trim()) return undefined;
    const value = Number(raw.trim().replace(',', '.'));
    return Number.isFinite(value) && value > 0 ? value : null;
}

export function validateSupplementForm(form: SupplementEditorFormValues):
    { ok: true; fields: Omit<Supplement, 'id'> } | { ok: false; message: string } {
    const name = form.name.trim(), unit = form.unit.trim();
    if (!name || !unit) return { ok: false, message: "Inserisci il nome e l'unità dell'integratore." };
    const target = parseOptionalDose(form.target), portion = parseOptionalDose(form.portion);
    if (target === null || portion === null) return { ok: false, message: 'Le dosi devono essere numeri positivi validi.' };
    return { ok: true, fields: { name, unit,
        ...(target !== undefined ? { target } : {}), ...(portion !== undefined ? { portion } : {}),
    } };
}
