import { beforeEach, describe, expect, it } from 'vitest';
import { editBase, firstPartySession, owner, principal, serializeAccountLocks, switchedAccount, uid } from './kindeOnlineAccountFixture';
import { createCloudKeyHttpFixture } from '../../cloudflare/cloud-key-http-fixture.mjs';
import { issueVerifiedSession } from '../../../cloudflare/auth/session-issuer.mjs';
import { submitKindeOnlineDomainIntent } from '../../../src/lib/auth/kindeOnlineFitnessReadiness';
import { unlockVaultForOwner } from '../../../src/lib/sync/secureArchiveSession';
import { openKindeOnlineFitnessRealm } from '../../../src/lib/auth/kindeCandidateFitnessRealm';
import { prepareKindeOnlineDeviceEvidenceJson } from '../../../src/lib/auth/kindeOnlineExport';
import { protectedDeviceKey } from '../../../src/lib/sync/deviceStorageKeys';

describe('online account: supplements, meals and foods', () => {
    beforeEach(serializeAccountLocks);

    it('saves one supplement input on the same session and discards the unsent remainder after another login', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const a = { id: 'supp-a', name: 'Integratore A', unit: 'g', target: 5, portion: 2 };
            const b = { id: 'supp-b', name: 'Integratore B', unit: 'mg', portion: 10 };
            await first.submit([{ type: 'supplement.upsert', supplement: a }, { type: 'supplement.upsert', supplement: b }]);
            const day = '2026-11-20', otherDay = '2026-11-19';
            const draft = await first.openSupplementDraft();
            draft.startForm(a.id);
            draft.writeForm('name', 'Scheda privata');
            draft.writeIntake(day, a.id, '3');
            draft.writeIntake(day, b.id, '');
            const recorded = draft.writeIntake(otherDay, a.id, '4');
            const selected = recorded.intakes.find(item => item.date === day && item.basis.id === a.id)!;
            const slot = protectedDeviceKey('draft_supplements', owner);
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Scheda privata');
            expect(f.count('online_sync_receipts', uid)).toBe(1);
            await expect(first.saveSupplementIntakeDraft(draft, { kind: 'supplement-intake', date: day, supplementId: b.id })).rejects.toThrow('quantità valida');
            expect(localStorage.getItem(slot)).toBe(raw);
            expect(await first.saveSupplementIntakeDraft(draft, { kind: 'supplement-intake', date: day, supplementId: a.id }))
                .toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
            expect(first.snapshot()?.data.nutrition?.[day]?.supplementsIntake).toEqual([expect.objectContaining({ id: selected.id, supplementId: a.id, amount: 3 })]);
            expect(first.snapshot()?.data.nutrition?.[otherDay]).toBeUndefined();
            const remaining = await first.openSupplementDraft();
            expect(remaining.initial.form?.values.name).toBe('Scheda privata');
            expect(remaining.initial.intakes).toEqual(recorded.intakes.filter(item => item.id !== selected.id));
            expect(await first.saveSupplementDraft(remaining)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
            const left = await first.openSupplementDraft();
            expect(left.initial.form).toBeNull();
            expect(left.initial.intakes).toEqual(recorded.intakes.filter(item => item.basis.id === b.id));
            expect(f.count('online_sync_receipts', uid)).toBe(3);
            expect(localStorage.getItem(slot)).not.toBeNull();
            first.close();
            expect(() => draft.writeIntake(day, a.id, '9')).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const recovered = await next.openSupplementDraft();
                expect(recovered.initial.form).toBeNull();
                expect(recovered.initial.intakes).toEqual([]);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(next.snapshot()?.recoveryCount).toBe(0);
                expect(next.snapshot()?.data.nutrition?.[day]?.supplementsIntake).toEqual([expect.objectContaining({ id: selected.id, supplementId: a.id, amount: 3 })]);
                expect(next.snapshot()?.data.nutrition?.[otherDay]).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(3);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('discards earlier supplement inputs after the unit changes and accepts an explicit new edit', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const date = '2026-11-20';
            const supplement = { id: 'supp-a', name: 'Integratore A', unit: 'g', target: 5, portion: 2 };
            await first.submit({ type: 'supplement.upsert', supplement });
            const previous = await first.openSupplementDraft();
            previous.startForm(supplement.id);
            previous.writeForm('target', '6');
            const prior = previous.writeIntake(date, supplement.id, '4').intakes[0];
            const key = protectedDeviceKey('draft_supplements', owner);
            expect(localStorage.getItem(key)).toMatch(/^tlb-sealed:v1:/);
            first.close();

            const newer = { ...supplement, target: 7, unit: 'mg' };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'supplement.edit', supplement: newer } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openSupplementDraft();
                await expect(next.saveSupplementDraft(restored)).rejects.toThrow('Integratore cambiato');
                expect(restored.initial).toMatchObject({ form: null, intakes: [] });
                expect(localStorage.getItem(key)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                expect(restored.startForm(supplement.id).form?.values).toMatchObject({ target: '7', unit: 'mg' });
                restored.writeForm('target', '8');
                expect(await next.saveSupplementDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                const dose = await next.openSupplementDraft();
                await expect(next.saveSupplementIntakeDraft(dose, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                    .rejects.toThrow('Integratore cambiato');
                const latest = dose.writeIntake(date, supplement.id, '9').intakes[0];
                expect(latest.id).not.toBe(prior.id);
                expect(latest.basis.unit).toBe('mg');
                expect(await next.saveSupplementIntakeDraft(dose, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                    .toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.supplements).toMatchObject([{ ...newer, target: 8 }]);
                expect(next.snapshot()?.data.nutrition?.[date]?.supplementsIntake).toMatchObject([{ id: latest.id, amount: 9 }]);
                expect(f.count('online_sync_receipts', uid)).toBe(4);
            } finally { next.close(); }
            expect(localStorage.getItem(key)).toBeNull();
        } finally { f.close(); }
    });

    it.each(['compatible', 'equivalent', 'dose-conflict', 'removed'] as const)(
        'discards a changed supplement form and keeps an unrelated dated amount (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const supplement = { id: 'supp-recover', name: 'Integratore prova', unit: 'g', target: 5, portion: 2 };
            await first.submit({ type: 'supplement.upsert', supplement });
            const other = { ...supplement, id: 'supp-other', name: 'Integratore indipendente' };
            await first.submit({ type: 'supplement.upsert', supplement: other });
            const draft = await first.openSupplementDraft();
            draft.startForm(supplement.id);
            draft.writeForm('target', '7');
            const preserved = draft.writeIntake('2026-11-20', other.id, '').intakes[0];
            const slot = protectedDeviceKey('draft_supplements', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            const operation = mode === 'removed' ? { type: 'supplement.delete' as const, id: supplement.id }
                : { type: 'supplement.edit' as const, supplement: { ...supplement,
                    name: 'Nome aggiornato', target: mode === 'equivalent' ? 7 : mode === 'dose-conflict' ? 8 : 5 } };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 3), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openSupplementDraft();
                expect(restored.initial.intakes).toEqual([preserved]);
                expect(localStorage.getItem(slot)).not.toBe(raw);
                expect(localStorage.getItem(slot)).toMatch(/^tlb-sealed:v1:/);
                expect(next.snapshot()?.data.supplements?.find(item => item.id === supplement.id)).toEqual(
                    operation.type === 'supplement.edit' ? operation.supplement : undefined);
                if (mode === 'compatible') {
                    expect(restored.initial.form?.values).toMatchObject({ name: 'Nome aggiornato', target: '7', unit: 'g' });
                    expect(await next.saveSupplementDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                    expect(next.snapshot()?.data.supplements?.find(item => item.id === supplement.id)).toMatchObject({
                        name: 'Nome aggiornato', target: 7, unit: 'g',
                    });
                    expect(f.count('online_sync_receipts', uid)).toBe(4);
                } else {
                    expect(restored.initial.form).toBeNull();
                    expect(f.count('online_sync_receipts', uid)).toBe(3);
                }
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it.each(['dose-update', 'unit-change', 'same-id-other-day'] as const)(
        'keeps compatible amounts and discards a changed unit or an intake ID already used (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const supplement = { id: 'supp-recover-intake', name: 'Integratore prova', unit: 'g', target: 5, portion: 2 };
            await first.submit({ type: 'supplement.upsert', supplement });
            const draft = await first.openSupplementDraft();
            draft.startForm(supplement.id);
            const date = '2026-11-20';
            const selected = draft.writeIntake(date, supplement.id, '3').intakes[0];
            const slot = protectedDeviceKey('draft_supplements', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            const operation = mode === 'same-id-other-day'
                ? { type: 'supplement-intake.add' as const, date: '2026-11-19', intake: { id: selected.id, supplementId: supplement.id, amount: 3, time: 123 } }
                : { type: 'supplement.edit' as const, supplement: { ...supplement, target: 8, portion: 4, unit: mode === 'unit-change' ? 'mg' : 'g' } };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openSupplementDraft();
                expect(restored.initial.intakes).toEqual(mode === 'dose-update' ? [selected] : []);
                expect(next.snapshot()?.data.nutrition?.[date]).toBeUndefined();
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                if (mode === 'dose-update') {
                    const review = restored.reviewIntakeRecovery(selected.id);
                    expect(review.result).toEqual({ date, supplement: supplement.name, unit: 'g', amount: 3 });
                    expect(await next.saveSupplementDraft(restored, review)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                    expect(next.snapshot()?.data.nutrition?.[date]?.supplementsIntake).toEqual([
                        expect.objectContaining({ id: selected.id, supplementId: supplement.id, amount: 3 })]);
                    expect(f.count('online_sync_receipts', uid)).toBe(3);
                } else expect(localStorage.getItem(slot)).not.toBe(raw);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('reconciles a lost supplement intake ACK after session replacement without replay or removal of other inputs', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            let interrupt = false;
            let lost = false;
            const lossy = firstPartySession(f, (path, _init, response) => {
                if (interrupt && path === '/v1/sync/online/commit' && response.status === 200) {
                    lost = true;
                    throw new Error('lost commit response');
                }
                if (lost && path === '/v1/sync/online/receipt') throw new Error('connection interrupted');
                return response;
            });
            const realm = await openKindeOnlineFitnessRealm({ ...lossy, expected: principal });
            const supplement = { id: 'supp-ack', name: 'Integratore prova', unit: 'g', portion: 2 };
            await realm.submit({ type: 'supplement.upsert', supplement });
            const draft = await realm.openSupplementDraft();
            draft.startForm(supplement.id);
            draft.writeForm('target', '6');
            const date = '2026-11-20', otherDate = '2026-11-19';
            const original = draft.writeIntake(date, supplement.id, '3').intakes[0];
            const changed = draft.writeIntake(date, supplement.id, '4').intakes[0];
            const records = draft.writeIntake(otherDate, supplement.id, '');
            const slot = protectedDeviceKey('draft_supplements', owner);
            const bytes = localStorage.getItem(slot);
            expect(() => draft.discardIntake(original)).toThrow('Bozza cambiata');
            expect(localStorage.getItem(slot)).toBe(bytes);
            interrupt = true;
            expect(await realm.saveSupplementIntakeDraft(draft, { kind: 'supplement-intake', date, supplementId: supplement.id }))
                .toMatchObject({ outcome: { kind: 'local-pending' }, draftCleared: false });
            expect(lost).toBe(true);
            expect(f.count('online_sync_receipts', uid)).toBe(2);
            expect(localStorage.getItem(slot)).not.toBeNull();
            realm.close();

            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const paths: string[] = [];
            const options = { ...firstPartySession(f, (path, _init, response) => { paths.push(path); return response; }), expected: principal };
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const remaining = await next.openSupplementDraft();
                expect(remaining.initial).toEqual({ ...records, intakes: records.intakes.filter(item => item.id !== changed.id) });
                expect(remaining.initial.form?.values.target).toBe('6');
                expect(next.snapshot()?.data.nutrition?.[date]?.supplementsIntake).toEqual([
                    expect.objectContaining({ id: changed.id, supplementId: supplement.id, amount: 4 }),
                ]);
                expect(next.snapshot()?.data.nutrition?.[otherDate]).toBeUndefined();
                expect(paths).toContain('/v1/sync/online/receipt');
                expect(paths).not.toContain('/v1/sync/online/commit');
                expect(f.count('online_sync_receipts', uid)).toBe(2);
            } finally { next.close(); }
            const grant = await unlockVaultForOwner(owner);
            try {
                const raw = localStorage.getItem(slot);
                const evidence = JSON.parse((await prepareKindeOnlineDeviceEvidenceJson(options)).json);
                expect(JSON.parse(evidence.device.recovery.draft_supplements)).toMatchObject({
                    owner, consentRevision: 1, data: { submitted: false, form: { values: { target: '6' } },
                        intakes: [expect.objectContaining({ date: otherDate, amount: '' })] },
                });
                expect(localStorage.getItem(slot)).toBe(raw);
            } finally { grant.release(); }
        } finally { f.close(); }
    });

    it('discards an unsent portion draft when the session is replaced, then saves only a new edit', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const date = '2026-11-20';
            const meal = { id: 'meal-one', name: 'Pasto sintetico', meal: 'Pranzo', quantity: 100, baseQty: 100, kcal: 200, pro: 10, carbs: 20, fat: 5 };
            const other = { ...meal, id: 'meal-two', name: 'Altro pasto' };
            await first.submit([{ type: 'nutrition-meal.upsert', date, meal }, { type: 'nutrition-meal.upsert', date, meal: other }]);
            const slot = protectedDeviceKey('draft_meal_portion', owner);
            const pristine = await first.openMealPortionDraft();
            pristine.start(date, other.id);
            expect(pristine.discardPristine()).toBe(true);
            expect(localStorage.getItem(slot)).toBeNull();
            const draft = await first.openMealPortionDraft();
            const opened = draft.start(date, meal.id);
            draft.write({ ...opened.values, quantity: '', meal: 'Cena' });
            expect(draft.discardPristine()).toBe(false);
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Pasto sintetico');
            expect(() => draft.start(date, other.id)).toThrow('Riprendi la bozza');
            expect(localStorage.getItem(slot)).toBe(raw);
            first.close();
            expect(() => draft.write({ quantity: 300, meal: 'Cena' })).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const restored = await next.openMealPortionDraft();
                expect(restored.initial.active).toBeNull();
                expect(localStorage.getItem(slot)).toBeNull();
                expect(next.snapshot()?.data.nutrition?.[date]?.meals).toEqual([
                    expect.objectContaining({ id: meal.id, quantity: 100, meal: 'Pranzo' }),
                    expect.objectContaining({ id: other.id, quantity: 100, meal: 'Pranzo' }),
                ]);
                expect(f.count('online_sync_receipts', uid)).toBe(1);
                const fresh = restored.start(date, meal.id);
                restored.write({ ...fresh.values, quantity: '150', meal: 'Cena' });
                expect(await next.saveMealPortionDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.nutrition?.[date]).toMatchObject({
                    kcal: 500, meals: [expect.objectContaining({ id: meal.id, quantity: 150, meal: 'Cena' }),
                        expect.objectContaining({ id: other.id, quantity: 100, meal: 'Pranzo' })],
                });
                expect(localStorage.getItem(slot)).toBeNull();
                const removal = await next.openMealPortionDraft();
                removal.start(date, meal.id);
                expect(await next.removeMealPortionDraft(removal)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.nutrition?.[date]).toMatchObject({ kcal: 200, meals: [expect.objectContaining({ id: other.id })] });
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(3);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('discards a conflicting quantity and keeps an independently edited meal label', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const date = '2026-11-20';
            const meal = { id: 'meal-one', name: 'Pasto sintetico', meal: 'Pranzo', quantity: 100, baseQty: 100, kcal: 200, pro: 10, carbs: 20, fat: 5 };
            await first.submit({ type: 'nutrition-meal.upsert', date, meal });
            const draft = await first.openMealPortionDraft();
            draft.start(date, meal.id);
            draft.write({ quantity: '150', meal: 'Cena' });
            const slot = protectedDeviceKey('draft_meal_portion', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'nutrition-meal.edit', date, mealId: meal.id, quantity: 120 } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openMealPortionDraft();
                expect(restored.matchesBasis(next.snapshot()!.data)).toBe(true);
                expect(restored.initial.active?.values).toEqual({ quantity: 120, meal: 'Cena' });
                expect(next.snapshot()?.data.nutrition?.[date]?.meals).toEqual([expect.objectContaining({ id: meal.id, quantity: 120, meal: 'Pranzo' })]);
                expect(localStorage.getItem(slot)).not.toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                const fresh = restored.start(date, meal.id);
                restored.write({ ...fresh.values, quantity: '130' });
                expect(await next.saveMealPortionDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.nutrition?.[date]?.meals).toMatchObject([{ id: meal.id, quantity: 130, meal: 'Cena' }]);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(3);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it.each(['independent', 'equivalent', 'conflicting', 'removed', 'changed-context'] as const)(
        'keeps only a compatible portion input and does not change server totals on open (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const date = '2026-11-20';
            const meal = { id: 'meal-one', name: 'Pasto sintetico', meal: 'Pranzo', quantity: 100, baseQty: 100, kcal: 200, pro: 10, carbs: 20, fat: 5 };
            const other = { ...meal, id: 'meal-two' };
            await first.submit([{ type: 'nutrition-meal.upsert', date, meal }, { type: 'nutrition-meal.upsert', date, meal: other }]);
            const draft = await first.openMealPortionDraft();
            draft.start(date, meal.id);
            draft.write({ quantity: '150', meal: 'Pranzo' });
            const slot = protectedDeviceKey('draft_meal_portion', owner);
            const raw = localStorage.getItem(slot);
            first.close();
            const operation = mode === 'removed' ? { type: 'nutrition-meal.delete' as const, date, mealId: meal.id }
                : mode === 'changed-context' ? { type: 'nutrition-meal.upsert' as const, date, meal: { ...meal, baseQty: 50 } }
                    : { type: 'nutrition-meal.edit' as const, date, mealId: meal.id, meal: 'Cena',
                        ...(mode === 'equivalent' ? { quantity: 150 } : mode === 'conflicting' ? { quantity: 120 } : {}) };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openMealPortionDraft();
                expect(localStorage.getItem(slot)).not.toBe(raw);
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                const expectedQuantity = mode === 'equivalent' ? 150 : mode === 'conflicting' ? 120 : 100;
                const current = next.snapshot()?.data.nutrition?.[date];
                expect(current?.meals?.find(item => item.id === other.id)?.quantity).toBe(100);
                expect(current?.meals?.find(item => item.id === meal.id)?.quantity).toBe(mode === 'removed' ? undefined : expectedQuantity);
                if (mode === 'independent') {
                    expect(current?.kcal).toBe(400);
                    expect(restored.initial.active?.values).toEqual({ quantity: '150', meal: 'Cena' });
                    expect(await next.saveMealPortionDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                    expect(next.snapshot()?.data.nutrition?.[date]?.kcal).toBe(500);
                    expect(f.count('online_sync_receipts', uid)).toBe(3);
                } else {
                    expect(restored.initial.active).toBeNull();
                    expect(localStorage.getItem(slot)).toBeNull();
                }
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('discards an unsent custom food draft when the session is replaced, then saves a new one', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const first = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            const slot = protectedDeviceKey('draft_custom_food', owner);
            const pristine = await first.openCustomFoodDraft();
            pristine.start('meals');
            expect(pristine.discardPristine()).toBe(true);
            expect(localStorage.getItem(slot)).toBeNull();
            const original = await first.openCustomFoodDraft();
            const created = original.start('archive');
            original.write({ ...created.values, name: 'Alimento privato', kcal: '100', pro: '5', carbs: '', fat: '0' });
            expect(original.discardPristine()).toBe(false);
            const raw = localStorage.getItem(slot);
            expect(raw).toMatch(/^tlb-sealed:v1:/);
            expect(raw).not.toContain('Alimento privato');
            expect(f.count('online_sync_receipts', uid)).toBe(0);
            original.close();
            const resumed = await first.openCustomFoodDraft();
            expect(resumed.start('meals')).toMatchObject({ id: created.id, location: 'archive', values: { carbs: '' } });
            expect(localStorage.getItem(slot)).toBe(raw);
            first.close();
            expect(() => resumed.write(created.values)).toThrow();
            const issued = await issueVerifiedSession(f.db, uid);
            f.sessions.set(uid, { cookies: issued.setCookies.map((x: string) => x.split(';')[0]).join('; '),
                csrf: issued.setCookies[1].split(';')[0].split('=')[1] });
            const next = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const recovered = await next.openCustomFoodDraft();
                expect(recovered.initial.active).toBeNull();
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(0);
                const createdAgain = recovered.start('archive');
                recovered.write({ ...createdAgain.values, name: 'Alimento privato', kcal: '100', pro: '5', carbs: '20', fat: '0' });
                expect(await next.saveCustomFoodDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(next.snapshot()?.data.customFoods).toEqual([expect.objectContaining({ id: createdAgain.id, name: 'Alimento privato', carbs: 20, isCustom: true })]);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(1);
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('round-trips personal exercise creation and food duplication/edit through the real P4 writer without losing the origin flag', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const realm = await openKindeOnlineFitnessRealm({ ...firstPartySession(f, (_path, _init, response) => response), expected: principal });
            try {
                const exercise = await realm.openExerciseDraft();
                exercise.write({ ...exercise.initial.values, name: 'Rematore sintetico' });
                expect(await realm.saveExerciseDraft(exercise)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                const saved = realm.snapshot()?.data.library?.find(item => item.name === 'Rematore sintetico');
                expect(saved).toMatchObject({ isDefault: false, name: 'Rematore sintetico' });
                expect(localStorage.getItem(protectedDeviceKey('draft_exercise', owner))).toBeNull();

                const food = { id: 'food-created', name: 'Alimento sintetico', kcal: 100, carbs: 20, pro: 5, fat: 0 };
                await expect(realm.submit({ type: 'food.upsert', food })).resolves.toMatchObject({ kind: 'cloud-acknowledged' });
                const duplicate = { ...food, id: 'food-duplicate', name: 'Copia sintetica', isCustom: false };
                await expect(realm.submit({ type: 'food.upsert', food: duplicate })).resolves.toMatchObject({ kind: 'cloud-acknowledged' });
                const draft = await realm.openCustomFoodDraft();
                const opened = draft.start('meals', food.id);
                draft.write({ ...opened.values, name: 'Alimento corretto' });
                expect(await realm.saveCustomFoodDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(realm.snapshot()?.data.customFoods).toEqual([
                    expect.objectContaining({ id: food.id, name: 'Alimento corretto', isCustom: true, kcal: 100 }),
                    expect.objectContaining({ id: duplicate.id, name: 'Copia sintetica', isCustom: true, kcal: 100 }),
                ]);
                expect(f.count('online_sync_receipts', uid)).toBe(4);
                expect(localStorage.getItem(protectedDeviceKey('draft_custom_food', owner))).toBeNull();
                expect(f.count('sync_replicas', uid)).toBe(0);
            } finally { realm.close(); }
        } finally { f.close(); }
    });

    it.each(['ordinary', 'compatible', 'equivalent', 'nutrient-conflict', 'removed'] as const)(
        'preserves hidden custom food information and discards an outdated food draft (%s)', async mode => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const food = { id: 'food-preserve', name: 'Originale', brand: 'Marca', kcal: 100, carbs: 20, pro: 5, fat: 0,
                baseQty: 50, unit: 'g', servingUnit: 'porzione', category: 'Frutta', fiber: 4, potassium: 120, sodium: 0.1, customExtra: 'preserve' };
            await first.submit({ type: 'food.upsert', food });
            const draft = await first.openCustomFoodDraft();
            const started = draft.start('archive', food.id);
            draft.write({ ...started.values, name: 'Modifica locale',
                ...(mode === 'nutrient-conflict' ? { carbs: '25', kcal: '120' } : {}) });
            const slot = protectedDeviceKey('draft_custom_food', owner);
            const raw = localStorage.getItem(slot);
            if (mode === 'ordinary') {
                expect(await first.saveCustomFoodDraft(draft)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                expect(first.snapshot()?.data.customFoods?.[0]).toMatchObject({ ...food, name: 'Modifica locale' });
                expect(localStorage.getItem(slot)).toBeNull();
                first.close();
                return;
            }
            first.close();
            const operation = mode === 'removed' ? { type: 'food.delete' as const, id: food.id }
                : { type: 'food.edit' as const, food: { ...food, fiber: 5, potassium: 135,
                    name: mode === 'equivalent' ? 'Modifica locale' : food.name } };
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2), operation }))
                .toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const restored = await next.openCustomFoodDraft();
                expect(raw).toMatch(/^tlb-sealed:v1:/);
                const found = next.snapshot()?.data.customFoods?.find(item => item.id === food.id);
                if (operation.type === 'food.edit') expect(found).toMatchObject(operation.food);
                else expect(found).toBeUndefined();
                if (mode === 'compatible' || mode === 'nutrient-conflict') {
                    expect(restored.initial.active?.values.name).toBe('Modifica locale');
                    expect(restored.initial.active?.values.kcal).toBe('100');
                    expect(restored.initial.active?.values.carbs).toBe('20');
                    expect(restored.matchesBasis(next.snapshot()?.data.customFoods)).toBe(true);
                    expect(await next.saveCustomFoodDraft(restored)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' }, draftCleared: true });
                    expect(next.snapshot()?.data.customFoods?.find(item => item.id === food.id)).toMatchObject({
                        ...food, name: 'Modifica locale', fiber: 5, potassium: 135,
                    });
                    expect(localStorage.getItem(slot)).toBeNull();
                    expect(f.count('online_sync_receipts', uid)).toBe(3);
                } else {
                    expect(restored.initial.active).toBeNull();
                    expect(localStorage.getItem(slot)).toBeNull();
                    expect(f.count('online_sync_receipts', uid)).toBe(2);
                }
            } finally { next.close(); }
        } finally { f.close(); }
    });

    it('does not replace a changed custom food or overwrite a different local food draft', async () => {
        const f = await createCloudKeyHttpFixture([uid]);
        try {
            await switchedAccount(f);
            const options = { ...firstPartySession(f, (_path, _init, response) => response), expected: principal };
            const first = await openKindeOnlineFitnessRealm(options);
            const food = { id: 'food-one', name: 'Originale', kcal: 100, carbs: 20, pro: 5, fat: 0 };
            const other = { ...food, id: 'food-two', name: 'Secondo' };
            expect(await first.submit([{ type: 'food.upsert', food }, { type: 'food.upsert', food: other }])).toMatchObject({ kind: 'cloud-acknowledged' });
            const draft = await first.openCustomFoodDraft();
            const started = draft.start('meals', food.id);
            draft.write({ ...started.values, name: 'Bozza locale' });
            const slot = protectedDeviceKey('draft_custom_food', owner);
            const raw = localStorage.getItem(slot);
            expect(() => draft.start('archive', other.id)).toThrow('Riprendi la bozza');
            expect(localStorage.getItem(slot)).toBe(raw);
            first.close();
            expect(await submitKindeOnlineDomainIntent({ ...options, expectedBase: await editBase(f, 2),
                operation: { type: 'food.edit', food: { ...food, name: 'Nuovo server' } } })).toEqual({ kind: 'acknowledged' });
            const next = await openKindeOnlineFitnessRealm(options);
            try {
                const recovered = await next.openCustomFoodDraft();
                expect(recovered.initial.active).toBeNull();
                expect(recovered.matchesBasis(next.snapshot()?.data.customFoods)).toBe(false);
                expect(localStorage.getItem(slot)).toBeNull();
                expect(next.snapshot()?.data.customFoods?.find(item => item.id === food.id)?.name).toBe('Nuovo server');
                expect(f.count('online_sync_receipts', uid)).toBe(2);
                const fresh = recovered.start('archive', food.id);
                expect(fresh.values.name).toBe('Nuovo server');
                recovered.write({ ...fresh.values, name: 'Ultima modifica' });
                expect(await next.saveCustomFoodDraft(recovered)).toMatchObject({ outcome: { kind: 'cloud-acknowledged' } });
                expect(next.snapshot()?.data.customFoods?.find(item => item.id === food.id)?.name).toBe('Ultima modifica');
                expect(localStorage.getItem(slot)).toBeNull();
                expect(f.count('online_sync_receipts', uid)).toBe(3);
            } finally { next.close(); }
        } finally { f.close(); }
    });
});
