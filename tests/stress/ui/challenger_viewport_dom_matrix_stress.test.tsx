import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import React from 'react';
import * as fs from 'fs';
import * as path from 'path';

import { SessionRatings } from '../../../src/components/Training/session/SessionRatings';
import { FoodItemRow } from '../../../src/components/Nutrition/archive/FoodItemRow';
import { CycleEditor } from '../../../src/components/Training/planning/CycleEditor';
import DataBiometryView from '../../../src/components/Data/DataBiometryView';
import { seedViewportStressStore } from './viewportStressStore';

describe('Viewport DOM matrix and planning-grid structure (jsdom)', () => {
    beforeEach(seedViewportStressStore);
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    describe('4. Scoped planning grid breakpoint and layout verification', () => {
        it('4.1: CycleEditor uses the scoped responsive planning grid', () => {
            const { container } = render(
                <CycleEditor
                    routines={[
                        { id: 'r1', name: 'Upper A', exercises: [] }
                    ]}
                    onSave={vi.fn()}
                    onCancel={vi.fn()}
                />
            );

            expect(container.querySelector('.planning-editor-grid')).not.toBeNull();
            const planningCss = fs.readFileSync(
                path.resolve(__dirname, '../../../src/components/Training/planning/planning-redesign.css'),
                'utf-8'
            );
            expect(planningCss).toMatch(/\.planning-editor-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
            expect(planningCss).toMatch(/@media\s*\(max-width:\s*23\.75rem\)[\s\S]*?\.planning-editor-grid\s*\{\s*grid-template-columns:\s*1fr/);
        });


    });

    /* =========================================================================
     * SECTION 5: NARROW CONTAINER DOM MOUNT (jsdom does not calculate layout)
     * ========================================================================= */
    describe('5. DOM rendering matrix; actual browser geometry is not exercised', () => {
        it('5.1: mounts session, food and biometry controls in one narrow jsdom container', () => {
                const wrapper = document.createElement('div');
                wrapper.id = 'app-container';
                wrapper.style.width = '320px';
                wrapper.style.margin = '0 auto';
                wrapper.style.overflowX = 'clip';
                document.body.appendChild(wrapper);

                const { unmount } = render(
                    <div style={{ width: '100%', boxSizing: 'border-box' }}>
                        <SessionRatings
                            water="2.0"
                            setWater={vi.fn()}
                            mood="4"
                            setMood={vi.fn()}
                            pump="5"
                            setPump={vi.fn()}
                            fatigue="4"
                            setFatigue={vi.fn()}
                        />
                        <FoodItemRow
                            food={{ id: 'f1', name: 'Riso basmati', kcal: 350, baseQty: 100, unit: 'g', pro: 7, carbs: 78, fat: 1 }}
                            isLast={true}
                            mealTypes={['Colazione', 'Pranzo', 'Cena', 'Spuntini']}
                            onEdit={vi.fn()}
                            onDelete={vi.fn()}
                    onDuplicate={vi.fn()}
                            onQuickAddToMeal={vi.fn()}
                        />
                        <DataBiometryView />
                    </div>,
                    { container: wrapper }
                );

                expect(wrapper.querySelector('#water-intake')).not.toBeNull();
                expect(wrapper.querySelector('[aria-label="Umore, scala da 1 a 5"]')).not.toBeNull();
                expect(wrapper.querySelector('[aria-label="Pump, scala da 1 a 5"]')).not.toBeNull();
                expect(wrapper.querySelector('[aria-label="Stanchezza, scala da 1 a 5"]')).not.toBeNull();

                expect(wrapper.querySelector('#biometry-height')).not.toBeNull();
                expect(wrapper.querySelector('[aria-label="Riso basmati"]')).not.toBeNull();

                unmount();
                document.body.removeChild(wrapper);
        });
    });

    /* =========================================================================
     * SECTION 6: COMPREHENSIVE REPOSITORY-WIDE COMPLIANCE AUDIT
     * ========================================================================= */
});
