import { describe, expect, it } from 'vitest';
import { calculateBodyFat, calculateBodyFatByMethod } from './bodyFat';

const male = { height: 180, waist: 85, neck: 38 };
const female = { height: 165, waist: 70, neck: 34, hip: 95 };

describe('US Navy body fat', () => {
    it('follows the published formulas, by method or by profile', () => {
        // 495 / (1.0324 - 0.19077 log10(85 - 38) + 0.15456 log10(180)) - 450
        expect(calculateBodyFatByMethod(' Navy_Male ', male)).toBe(16.1);
        expect(calculateBodyFat(80, { ...male, gender: 'M' })).toBe(16.1);
        // 495 / (1.29579 - 0.35004 log10(70 + 95 - 34) + 0.22100 log10(165)) - 450
        expect(calculateBodyFatByMethod('navy_female', female)).toBe(23.8);
        expect(calculateBodyFat(65, { ...female, gender: 'F' })).toBe(23.8);
    });

    it('reads commas, and ignores age and retired manual values', () => {
        // 495 / (1.0324 - 0.19077 log10(85.5 - 38.2) + 0.15456 log10(180)) - 450
        const profile = { gender: 'M', height: '180', waist: '85,5', neck: '38,2', manualBf: 99, dob: 'invalid' };
        expect(calculateBodyFat('80,5', profile)).toBe(16.3);
    });

    it('stays between 2 and 60', () => {
        expect(calculateBodyFatByMethod('navy_male', { height: 180, waist: 41, neck: 40 })).toBe(2);
        expect(calculateBodyFatByMethod('navy_male', { height: 100, waist: 300, neck: 20 })).toBe(60);
    });

    it.each(['height', 'waist', 'neck', 'hip'] as const)('needs a readable %s', field => {
        for (const value of [undefined, '', ' ', 0, -5, Infinity, NaN, {}, '85cm', '85,5cm', '1e2', '0x55', '85.5.1', '85,']) {
            expect(calculateBodyFatByMethod('navy_female', { ...female, [field]: value })).toBeNull();
            if (field !== 'hip') expect(calculateBodyFat(80, { ...male, gender: 'M', [field]: value })).toBeNull();
        }
    });

    it('needs possible measures', () => {
        for (const [height, possible] of [[49, false], [50, true], [250, true], [251, false]] as const) {
            expect(calculateBodyFatByMethod('navy_male', { ...male, height }) !== null).toBe(possible);
        }
        expect(calculateBodyFatByMethod('navy_male', { ...male, waist: 38 })).toBeNull();
        expect(calculateBodyFatByMethod('navy_female', { ...female, neck: 165 })).toBeNull();
    });

    it('needs a weight, the sex and a known method', () => {
        for (const weight of [0, '0', -70, '80kg', 'Infinity', null]) expect(calculateBodyFat(weight, { ...male, gender: 'M' })).toBeNull();
        for (const profile of [null, [], 'x', {}, male, { ...male, gender: 'X' }]) expect(calculateBodyFat(80, profile)).toBeNull();
        for (const method of ['manual', 'bmi', '', null]) expect(calculateBodyFatByMethod(method, { ...male, bfPercentage: 20 })).toBeNull();
        for (const params of [null, [], 'x']) expect(calculateBodyFatByMethod('navy_male', params)).toBeNull();
    });
});
