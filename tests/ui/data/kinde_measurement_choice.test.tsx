import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import DataMeasurements from '../../../src/components/Data/DataMeasurements';

function props(choice: boolean, onChoice: (choice: boolean) => void,
    onSave: (event?: { preventDefault(): void }, calculateBf?: boolean) => Promise<unknown>) {
    const noop = vi.fn();
    return {
        profile: { gender: 'M' as const, height: 177 },
        targetDateStr: '2026-11-20', hasExistingData: true,
        hasChanges: false, measureTime: '08:00', setMeasureTime: noop,
        weight: '81', setWeight: noop,
        bf: '', setBf: noop,
        waist: '89', setWaist: noop,
        neck: '40', setNeck: noop,
        hip: '', setHip: noop,
        chest: '', setChest: noop,
        shoulders: '', setShoulders: noop,
        biceps: '', setBiceps: noop,
        thighs: '', setThighs: noop,
        calves: '', setCalves: noop,
        handleCancelEdit: noop,
        calculateBfChoice: choice,
        onCalculateBfChoiceChange: onChoice,
        calculateAndSave: onSave,
    };
}

describe('Measurement controlled BF option (presentation only)', () => {
    it('reads the opt-in from props and forwards it without claiming durable storage', () => {
        const onChoice = vi.fn();
        const onSave = vi.fn().mockResolvedValue(true);
        const { rerender } = render(<DataMeasurements {...props(false, onChoice, onSave)} />);
        const estimate = screen.getByRole('radio', { name: /Calcola dalle misure/i }) as HTMLInputElement;
        const typed = screen.getByRole('radio', { name: /Inserisci a mano/i }) as HTMLInputElement;
        expect(estimate.checked).toBe(false);
        expect(typed.checked).toBe(true);
        expect(screen.getByLabelText(/^Percentuale di massa grassa/)).toBeDefined();
        fireEvent.click(estimate);
        expect(onChoice).toHaveBeenCalledTimes(1);
        expect(onChoice).toHaveBeenCalledWith(true);
        expect(estimate.checked).toBe(false);
        rerender(<DataMeasurements {...props(true, onChoice, onSave)} />);
        expect(estimate.checked).toBe(true);
        expect(screen.queryByLabelText(/^Percentuale di massa grassa/)).toBeNull();
        fireEvent.click(typed);
        expect(onChoice).toHaveBeenLastCalledWith(false);
        fireEvent.click(screen.getByRole('button', { name: 'Salva modifiche' }));
        expect(onSave).toHaveBeenCalledWith(expect.anything(), true);
        rerender(<DataMeasurements {...props(false, onChoice, onSave)} />);
        expect(estimate.checked).toBe(false);
    });
});
