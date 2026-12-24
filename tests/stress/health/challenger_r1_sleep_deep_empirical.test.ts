import { describe, it, expect, vi } from 'vitest';
import { NutritionDaySchema } from '../../../src/lib/schema';
import { Exporter } from '../../../src/lib/export';

describe('Sleep schema and CSV boundary regressions', () => {

    describe('NutritionDaySchema & safeOptionalSleepTime boundary inputs', () => {
        it('preserves current HH:MM while rejecting numeric and suffixed fields', () => {
            const raw = {
                date: '2026-08-20',
                kcal: 2000,
                carbs: 200,
                pro: 150,
                fat: 50,
                sleepHours: '08:30',
                sleepDeep: '1.75',
                sleepLight: '04:15',
                sleepRem: '1,25h',
                sleepAwake: 0.5
            };

            const parsed = NutritionDaySchema.parse(raw);
            expect(parsed.sleepHours).toBe('08:30');
            expect(parsed.sleepDeep).toBeUndefined();
            expect(parsed.sleepLight).toBe('04:15');
            expect(parsed.sleepRem).toBeUndefined();
            expect(parsed.sleepAwake).toBeUndefined();
        });

        it('converts malformed, empty, null, negative, or invalid sleep inputs to undefined', () => {
            const malformed = {
                date: '2026-08-20',
                kcal: 2000,
                carbs: 200,
                pro: 150,
                fat: 50,
                sleepHours: '',
                sleepDeep: '   ',
                sleepLight: null,
                sleepRem: undefined,
                sleepAwake: 'invalid_time'
            };

            const parsed = NutritionDaySchema.parse(malformed);
            expect(parsed.sleepHours).toBeUndefined();
            expect(parsed.sleepDeep).toBeUndefined();
            expect(parsed.sleepLight).toBeUndefined();
            expect(parsed.sleepRem).toBeUndefined();
            expect(parsed.sleepAwake).toBeUndefined();
        });

        it('handles non-primitive or out-of-range sleep fields without throwing', () => {
            const crazyInputs = {
                date: '2026-08-20',
                kcal: 2000,
                carbs: 200,
                pro: 150,
                fat: 50,
                sleepHours: { hours: 8, minutes: 0 },
                sleepDeep: [1, 30],
                sleepLight: -5,
                sleepRem: 100,
                sleepAwake: NaN
            };

            const parsed = NutritionDaySchema.parse(crazyInputs);
            expect(parsed.sleepHours).toBeUndefined();
            expect(parsed.sleepDeep).toBeUndefined();
            expect(parsed.sleepLight).toBeUndefined();
            expect(parsed.sleepRem).toBeUndefined();
            expect(parsed.sleepAwake).toBeUndefined();
        });
    });

    describe('CSV export sleep formatting & sentence case headers', () => {
        it('exports all 5 sleep columns with Italian sentence case headers', async () => {
            let capturedFilename = '';
            let capturedContent = '';

            const origDownload = Exporter.downloadFile;
            Exporter.downloadFile = async (fn: string, content: string) => {
                capturedFilename = fn;
                capturedContent = content;
                return true;
            };

            const sampleNutrition = {
                '2026-08-20': {
                    date: '2026-08-20',
                    weight: 77.5,
                    kcal: 2300,
                    carbs: 280,
                    pro: 160,
                    fat: 65,
                    sleepHours: '08:15',
                    sleepDeep: '01:45',
                    sleepLight: '04:30',
                    sleepRem: '01:15',
                    sleepAwake: '00:45'
                }
            };

            try {
                await Exporter.exportToCSV([], sampleNutrition, []);
                await vi.waitFor(() => {
                    expect(capturedFilename).toBe('misurazioni.csv');
                }, { timeout: 3000 });

                expect(capturedContent).toContain('Ore sonno,Sonno profondo,Sonno leggero,Sonno REM,Tempo sveglio');
                expect(capturedContent).toContain('"2026-08-20",77.5,2300,280,160,65,,"",,,,,,,,,"08:15","01:45","04:30","01:15","00:45",');
            } finally {
                Exporter.downloadFile = origDownload;
            }
        });
    });
});
