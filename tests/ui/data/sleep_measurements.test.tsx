import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DataHistory from '../../../src/components/Data/DataHistory';
import DataSleep from '../../../src/components/Data/DataSleep';
import { useSleepMeasurements } from '../../../src/hooks/useSleepMeasurements';
import { Exporter } from '../../../src/lib/export';
import { NutritionDaySchema } from '../../../src/lib/schema';
import { readDatedWriterEvidence } from '../../../src/lib/sync/datedDraftWriterIntent';
import { initializeLocal, readLocal } from '../../../src/lib/sync/localRepository';
import { storageOwner } from '../../../src/lib/sync/session';
import { formatSleepTime, getLocalDateString, isSleepTimeValid, parseSleepInput, shiftDateString } from '../../../src/lib/utils/date';
import { useAppStore } from '../../../src/store/useAppStore';
import { useDialogStore } from '../../../src/store/useDialogStore';
import type { NutritionDay } from '../../../src/types';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import { emptyUserData, idbStore } from '../../setup';

const fields = ['sleepHours', 'sleepDeep', 'sleepLight', 'sleepRem', 'sleepAwake'] as const;
const inputIds = ['sleep-hours', 'sleep-deep', 'sleep-light', 'sleep-rem', 'sleep-awake'];

describe('sleep duration', () => {
    it.each([['00:00', '00:00'], ['7:5', '07:05'], ['0:0', '00:00'], ['  08:15  ', '08:15'], ['23:59', '23:59']])('reads "%s" as %s', (text, expected) => {
        expect(formatSleepTime(text)).toBe(expected);
        expect(parseSleepInput(text)).toBe(expected);
        expect(isSleepTimeValid(text)).toBe(true);
    });

    it.each(['', '   ', '24:00', '23:60', '100:00', '10:100', '-01:00', ':30', '08:', '08:30:00', 'x08:30', '8:30pm', '7.5', '7,5', '8h', 'abc',
        0, 7.5, -1, NaN, Infinity, null, undefined, true, {}, []])('refuses %j', value => {
        expect(formatSleepTime(value)).toBe('');
        expect(parseSleepInput(value)).toBeNull();
        expect(isSleepTimeValid(value as string)).toBe(false);
    });

    it.each(fields)('drops only an unreadable %s when loading a day', field => {
        const valid = Object.fromEntries(fields.map(name => [name, '01:30']));
        expect(NutritionDaySchema.parse({ date: '2026-08-20', ...valid })).toMatchObject(valid);
        for (const wrong of ['', '25:00', 7.5, null, NaN, {}, [1, 30], true]) {
            const day = NutritionDaySchema.parse({ date: '2026-08-20', ...valid, [field]: wrong });
            expect(day[field]).toBeUndefined();
            expect(fields.filter(name => day[name] === '01:30')).toHaveLength(4);
        }
    });

    it('is exported with one column per phase, empty when missing or unreadable', async () => {
        const download = vi.spyOn(Exporter, 'downloadFile').mockResolvedValue(true);
        const food = { weight: 78, kcal: 2400, carbs: 290, pro: 170, fat: 70 };
        await Exporter.exportToCSV([], {
            '2026-08-19': { date: '2026-08-19', ...food, sleepHours: '07:30', sleepDeep: '01:45', sleepLight: '04:15', sleepRem: '01:00', sleepAwake: '00:30' },
            '2026-08-20': { date: '2026-08-20', ...food, sleepHours: '08:00', sleepRem: null, sleepAwake: 'invalid' },
        } as unknown as Record<string, NutritionDay>, []);
        const csv = download.mock.calls.find(([name]) => name === 'misurazioni.csv')?.[1];
        expect(csv).toContain('Ore sonno,Sonno profondo,Sonno leggero,Sonno REM,Tempo sveglio');
        expect(csv).toContain('"2026-08-19",78,2400,290,170,70,,"",,,,,,,,,"07:30","01:45","04:15","01:00","00:30",');
        expect(csv).toContain('"2026-08-20",78,2400,290,170,70,,"",,,,,,,,,"08:00","","","","",');
        download.mockRestore();
    });
});

describe('sleep page', () => {
    const today = getLocalDateString();
    const yesterday = shiftDateString(today, -1);
    const food = { kcal: 2400, carbs: 300, pro: 170, fat: 65 };

    function SleepPage() {
        const sleepHook = useSleepMeasurements();
        const nutrition = useAppStore(state => state.userData?.nutrition);
        return <>
            <DataSleep sleepHook={sleepHook} selectedDate={sleepHook.selectedDate} setSelectedDate={sleepHook.setSelectedDate} />
            <DataHistory measurementsHistory={Object.values(nutrition ?? {})} editingDate={sleepHook.editingDate}
                onSelectEdit={day => sleepHook.setEditingDate(day.date)} />
        </>;
    }
    const open = async (nutrition: Record<string, object> = {}) => {
        const owner = storageOwner();
        const userData = { ...emptyUserData, nutrition: nutrition as Record<string, NutritionDay> };
        await prepareUnlockedTestArchive(owner);
        await initializeLocal(owner, userData);
        useAppStore.setState({ userData, dataOwner: owner, syncing: false, saveError: null });
        render(<SleepPage />);
    };
    const input = (id: string) => document.getElementById(id) as HTMLInputElement;
    const values = () => inputIds.map(id => input(id).value);
    const fill = (entries: Record<string, string>) => {
        for (const [id, value] of Object.entries(entries)) fireEvent.change(input(id), { target: { value } });
    };
    const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Salva/ })); });
    const stored = async (date = today) => (await readLocal(storageOwner()))?.data.nutrition?.[date];
    const alert = () => vi.mocked(useDialogStore.getState().showAlert);

    beforeEach(() => {
        localStorage.clear();
        useAppStore.getState().resetStore();
        useAppStore.setState({ dataOwner: storageOwner() });
        alert().mockClear();
    });

    it('saves total and phases on the device, encrypted', async () => {
        await open();
        for (const label of ['Ore di sonno totali', 'Sonno profondo', 'Sonno leggero', 'Sonno REM', 'Tempo sveglio']) {
            expect(screen.getByLabelText(label)).toHaveProperty('type', 'time');
        }
        fill({ 'sleep-hours': '07:45', 'sleep-deep': '01:30', 'sleep-light': '04:15', 'sleep-rem': '01:15', 'sleep-awake': '00:45' });
        await save();
        const expected = { sleepHours: '07:45', sleepDeep: '01:30', sleepLight: '04:15', sleepRem: '01:15', sleepAwake: '00:45' };
        await waitFor(async () => expect(await stored()).toMatchObject(expected));
        expect(useAppStore.getState().userData?.nutrition?.[today]).toMatchObject(expected);
        expect(idbStore['logbook:v2:' + storageOwner()]).toMatch(/^tlb-sealed:v1:/);
        expect(alert()).not.toHaveBeenCalled();
    });

    it('removes the phases the person clears and keeps the rest of the day', async () => {
        await open({ [today]: { date: today, ...food, sleepHours: '07:30', sleepDeep: '01:30', sleepLight: '04:30', sleepRem: '01:00', sleepAwake: '00:30' } });
        expect(values()).toEqual(['07:30', '01:30', '04:30', '01:00', '00:30']);
        fill({ 'sleep-rem': '' });
        fireEvent.click(screen.getByRole('button', { name: 'Cancella tempo sveglio' }));
        expect(readDatedWriterEvidence(storageOwner(), `draft:sleep:${today}`)[0].values).toMatchObject({ sleepRem: '', sleepAwake: '' });
        await save();
        await waitFor(async () => expect((await stored())?.sleepRem).toBeUndefined());
        const day = await stored();
        expect(day).toMatchObject({ ...food, sleepHours: '07:30', sleepDeep: '01:30', sleepLight: '04:30' });
        expect(day?.sleepAwake).toBeUndefined();
    });

    it('asks for the total before saving anything', async () => {
        await open();
        fill({ 'sleep-deep': '01:00' });
        await save();
        expect(alert()).toHaveBeenCalledWith(expect.stringContaining('Le ore di sonno sono obbligatorie'));
        expect(await stored()).toBeUndefined();
        expect(input('sleep-deep').value).toBe('01:00');
    });

    it('leaves unreadable stored values out of the form', async () => {
        await open({ [today]: { date: today, ...food, sleepHours: 7.5, sleepDeep: '7,5', sleepLight: '8h', sleepRem: '25:00', sleepAwake: '12:65' } });
        expect(values()).toEqual(['', '', '', '', '']);
    });

    it('shows each day with its own values', async () => {
        await open({ [today]: { date: today, sleepHours: '08:00', sleepDeep: '02:00' }, [yesterday]: { date: yesterday, sleepHours: '06:30' } });
        fireEvent.click(screen.getByRole('button', { name: 'Giorno precedente' }));
        expect(values()).toEqual(['06:30', '', '', '', '']);
        fireEvent.click(screen.getByRole('button', { name: /Torna a oggi/ }));
        expect(values()).toEqual(['08:00', '02:00', '', '', '']);
    });

    it('corrects a past day from the history', async () => {
        await open({ '2026-08-20': { date: '2026-08-20', weight: 75, sleepHours: '08:15' }, '2026-08-19': { date: '2026-08-19', weight: 76, sleepHours: '07:15' } });
        expect(document.body.textContent).toContain('Sonno 08:15');
        fireEvent.click(screen.getByRole('button', { name: /19 agosto 2026, 1 rilevazione/i }));
        fireEvent.click(screen.getByRole('button', { name: 'Opzioni' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Modifica misurazione' }));
        expect(screen.getByRole('heading', { name: 'Modifica sonno' })).toBeTruthy();
        fill({ 'sleep-hours': '07:20' });
        await save();
        await waitFor(async () => expect((await stored('2026-08-19'))?.sleepHours).toBe('07:20'));
        expect((await stored('2026-08-20'))?.sleepHours).toBe('08:15');
        expect(await screen.findByRole('heading', { name: 'Dati sonno' })).toBeTruthy();
    });
});
