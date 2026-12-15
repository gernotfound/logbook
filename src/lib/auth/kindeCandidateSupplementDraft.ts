import equal from 'fast-deep-equal';
import { z } from '../zod';
import type { Supplement, UserData } from '../../types';
import { normalizeBusinessId } from '../businessIdentity';
import { SupplementSchema } from '../schemas/schema_nutrition';
import { requireDate } from '../sync/domainOperations/validation';
import { sanitizeDocumentValues } from '../utils/object';
import { generateId } from '../utils/date';
import { supplementFormFrom, validateSupplementForm, parseOptionalDose, type SupplementEditorFormValues } from '../nutrition/supplementDraft';
import type { DomainOperation } from '../sync/domainOperations';
import { openKindeCatalogDraft, type KindeCatalogDraftController, type KindeDraftScope } from './kindeCandidateCatalogDraft';

const idSchema = z.string().refine(id => normalizeBusinessId(id) === id);
const dateSchema = z.string().refine(date => { try { return requireDate(date) === date; } catch { return false; } });
const basisSchema = z.custom<Supplement>(value => {
    const parsed = SupplementSchema.safeParse(value);
    return parsed.success && normalizeBusinessId(parsed.data.id) === parsed.data.id
        && equal(sanitizeDocumentValues(parsed.data), value);
});
const formSchema = z.strictObject({ id: idSchema, basis: basisSchema.nullable(),
    values: z.strictObject({ name: z.string(), unit: z.string(), target: z.string(), portion: z.string() }),
}).refine(form => form.basis === null || form.id === form.basis.id);
const intakeSchema = z.strictObject({ id: idSchema, date: dateSchema, basis: basisSchema, amount: z.string() });
const selectionSchema = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('form') }),
    z.strictObject({ kind: z.literal('intake'), id: idSchema }),
]);
const recordSchema = z.strictObject({
    version: z.literal(1), submitted: z.boolean(), selection: selectionSchema.nullable(),
    form: formSchema.nullable(), intakes: z.array(intakeSchema),
}).refine(record => {
    const selection = record.selection;
    return record.submitted === (selection !== null)
        && new Set(record.intakes.map(item => item.id)).size === record.intakes.length
        && new Set(record.intakes.map(item => JSON.stringify([item.date, item.basis.id]))).size === record.intakes.length
        && (selection === null || (selection.kind === 'form'
            ? !!record.form : record.intakes.some(item => item.id === selection.id)));
});
export type SupplementDraftRecord = z.infer<typeof recordSchema>;
export type SupplementIntakeDraft = z.infer<typeof intakeSchema>;
export type SupplementIntakeSelection = { kind: 'supplement-intake'; date: string; supplementId: string };
export type KindeSupplementDraft = {
    initial: SupplementDraftRecord;
    startForm: (id?: string) => SupplementDraftRecord;
    writeForm: (field: keyof SupplementEditorFormValues, value: string) => SupplementDraftRecord;
    closePristineForm: () => SupplementDraftRecord;
    writeIntake: (date: string, supplementId: string, amount: string) => SupplementDraftRecord;
    ensureIntake: (date: string, supplementId: string) => SupplementDraftRecord;
    discardForm: (expected: NonNullable<SupplementDraftRecord['form']>) => SupplementDraftRecord;
    discardIntake: (expected: SupplementIntakeDraft) => SupplementDraftRecord;
    close: () => void;
    discard: () => void;
};
export type KindeSupplementController = KindeCatalogDraftController<KindeSupplementDraft> & {
    prepareIntake: (data: UserData, selection: SupplementIntakeSelection) => ReturnType<KindeCatalogDraftController<KindeSupplementDraft>['prepare']>;
};
const initial = (): SupplementDraftRecord => ({ version: 1, submitted: false, selection: null, form: null, intakes: [] });
const findSupplement = (data: UserData, id: string) => data.supplements?.find(item => item.id === id);
const basisFor = (data: UserData, id: string) => sanitizeDocumentValues(findSupplement(data, id) ?? null);
export const supplementFormMatches = (form: NonNullable<SupplementDraftRecord['form']>, data: UserData) => equal(form.basis, basisFor(data, form.id));
export const supplementIntakeMatches = (entry: SupplementIntakeDraft, data: UserData) =>
    equal(entry.basis, basisFor(data, entry.basis.id)) && !data.nutrition?.[entry.date]?.supplementsIntake?.some(item => item.id === entry.id);

function afterEquivalent(record: SupplementDraftRecord): SupplementDraftRecord | null {
    if (!record.submitted || !record.selection) throw new Error('Tentativo integratore non verificabile.');
    const selection = record.selection;
    const remaining = { ...record, submitted: false, selection: null,
        form: selection.kind === 'form' ? null : record.form,
        intakes: selection.kind === 'intake' ? record.intakes.filter(item => item.id !== selection.id) : record.intakes };
    return remaining.form || remaining.intakes.length ? remaining : null;
}

/** One owner/consent-bound device record, many independent date/ID inputs.
 * A single pending attempt freezes the record until its exact receipt can
 * clear just the selected input. No other input is part of that cloud write. */
export async function openKindeCandidateSupplementDraft(scope: KindeDraftScope, data: UserData): Promise<KindeSupplementController> {
    if (!scope.resolveAttempt) throw new Error('Editor integratori online non disponibile.');
    const device = await openKindeCatalogDraft<SupplementDraftRecord>({
        ...scope, key: 'draft_supplements', parse: value => recordSchema.parse(value), initialize: initial,
        resetAfterAbort: record => ({ ...record, submitted: false, selection: null }), afterEquivalent,
    });
    try {
        const store = (next: SupplementDraftRecord) => {
            if (!next.form && !next.intakes.length) device.clear(); else device.persist(next);
            return structuredClone(device.current());
        };
        const changeIntake = (date: string, supplementId: string, amount?: string) => {
            dateSchema.parse(date);
            const current = device.editable();
            const existing = current.intakes.find(item => item.date === date && item.basis.id === supplementId);
            if (existing && amount === undefined) return structuredClone(current);
            if (existing && !supplementIntakeMatches(existing, data)) throw new Error('Integratore cambiato: quantità originale conservata.');
            const basis = existing?.basis ?? basisFor(data, supplementId);
            if (!basis) throw new Error('Integratore non più presente.');
            const entry = intakeSchema.parse(existing ? { ...existing, amount } : {
                id: generateId('intake'), date, basis, amount: amount ?? basis.portion?.toString() ?? '',
            });
            return store({ ...current, intakes: [...current.intakes.filter(item => item.id !== entry.id), entry] });
        };
        return {
            handle: {
                initial: structuredClone(device.current()),
                startForm: id => {
                    const current = device.editable();
                    if (current.form) {
                        if (id !== undefined && (current.form.basis === null || current.form.id !== id)) {
                            throw new Error('Riprendi la scheda in corso prima di aprirne un’altra.');
                        }
                        return structuredClone(current);
                    }
                    const basis = id === undefined ? null : basisFor(data, id);
                    if (id !== undefined && !basis) throw new Error('Integratore non più presente.');
                    return store({ ...current, form: formSchema.parse({ id: id ?? generateId('supp'), basis, values: supplementFormFrom(basis) }) });
                },
                writeForm: (field, value) => {
                    const current = device.editable();
                    if (!current.form) throw new Error('Scheda integratore non aperta.');
                    if (!supplementFormMatches(current.form, data)) throw new Error('Integratore cambiato: scheda conservata.');
                    return store({ ...current, form: { ...current.form, values: { ...current.form.values, [field]: value } } });
                },
                closePristineForm: () => {
                    const current = device.editable();
                    return current.form && equal(current.form.values, supplementFormFrom(current.form.basis))
                        ? store({ ...current, form: null }) : structuredClone(current);
                },
                writeIntake: (date, id, amount) => changeIntake(date, id, amount),
                ensureIntake: (date, id) => changeIntake(date, id),
                discardForm: expected => {
                    const current = device.editable();
                    if (!equal(current.form, expected)) throw new Error('Bozza cambiata dopo la conferma: copia conservata.');
                    return store({ ...current, form: null });
                },
                discardIntake: expected => {
                    const current = device.editable();
                    const observed = current.intakes.find(item => item.id === expected.id);
                    if (!equal(observed, expected)) throw new Error('Bozza cambiata dopo la conferma: copia conservata.');
                    return store({ ...current, intakes: current.intakes.filter(item => item.id !== expected.id) });
                },
                close: device.close, discard: device.discard,
            },
            prepare: current => {
                const submitted = device.editable();
                const form = submitted.form;
                if (!form || !supplementFormMatches(form, current)) throw new Error('Integratore cambiato: scheda conservata.');
                const validated = validateSupplementForm(form.values);
                if (!validated.ok) throw new Error(validated.message);
                const { target: _target, portion: _portion, ...other } = form.basis ?? {};
                const operation: DomainOperation = {
                    type: form.basis ? 'supplement.edit' : 'supplement.upsert',
                    supplement: { ...other, ...validated.fields, id: form.id },
                };
                return device.prepareCommit(submitted, operation, envelope => {
                    if (!supplementFormMatches(form, envelope.data)) throw new Error('Integratore cambiato: scheda conservata.');
                }, { selection: { kind: 'form' } });
            },
            prepareIntake: (current, selection) => {
                const submitted = device.editable();
                const entry = submitted.intakes.find(item => item.date === selection.date && item.basis.id === selection.supplementId);
                if (!entry || !supplementIntakeMatches(entry, current)) throw new Error('Integratore cambiato: quantità conservata.');
                const amount = parseOptionalDose(entry.amount);
                if (amount == null) throw new Error('Inserisci una quantità valida da assumere.');
                return device.prepareCommit(submitted, {
                    type: 'supplement-intake.add', date: entry.date,
                    intake: { id: entry.id, supplementId: entry.basis.id, amount, time: Date.now() },
                }, envelope => {
                    if (!supplementIntakeMatches(entry, envelope.data)) throw new Error('Integratore cambiato: quantità conservata.');
                }, { selection: { kind: 'intake', id: entry.id } });
            },
        };
    } catch (error) { device.close(); throw error; }
}
