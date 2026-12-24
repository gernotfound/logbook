import { describe, test, expect, beforeEach } from 'vitest';
import { deviceKey, protectedDeviceKey } from '../../../src/lib/sync/deviceStorage';
import { captureSession } from '../../../src/lib/sync/session';
import { prepareUnlockedTestArchive } from '../../secureVaultFixture';
import React from 'react';
import { screen, act, fireEvent } from '@testing-library/react';
import { renderWithReadyGuest } from '../../setup';
import { validateWorkoutRatings } from '../../../src/lib/calc/workoutSession';
import WorkoutTimer from '../../../src/components/Training/WorkoutTimer';
import { readWorkoutTimerSnapshot, resetGlobalWorkoutTimer, writeWorkoutTimerSnapshot } from '../../../src/lib/workoutTimerStorage';

describe('Workout rating validation and owner-scoped timer actions', () => {
  beforeEach(() => { localStorage.clear(); });

  test.each<[string, unknown[], boolean, unknown[]]>([
    ['nothing', ['', null, undefined], true, [null, null, null]],
    ['only some', [4, ' ', null], true, [4, null, null]],
    ['both ends of the scale, as text', ['1', '5', ' 3 '], true, [1, 5, 3]],
    ['numbers outside the scale', [15, 0, -2], false, [null, null, null]],
    ['one fraction', ['5,5', 5, 1], false, [null, 5, 1]],
    ['text or objects', ['bene', { mood: 4 }, 2], false, [null, null, 2]],
  ])('ratings are optional and go from 1 to 5: %s', (_name, input, isValid, values) => {
    const result = validateWorkoutRatings(...input as [unknown, unknown, unknown]);
    expect(result.isValid).toBe(isValid);
    expect([result.mood, result.pump, result.fatigue]).toEqual(values);
    expect(Object.values(result.errors).some(error => error?.includes('da 1 a 5'))).toBe(!isValid);
  });

  describe('Top Timer Reset on Session Actions', () => {
    test('ignores a reset event for another owner without falsifying the displayed timer', async () => {
      const owner = captureSession().owner;
      await prepareUnlockedTestArchive(owner);
      const running = {
        version: 1 as const, state: 'running' as const,
        startTime: Date.now() - 70000, accumulated: 0,
      };
      writeWorkoutTimerSnapshot(running, owner);
      const { container } = renderWithReadyGuest(<WorkoutTimer />, { dataOwner: owner });
      expect(container.textContent).toContain('01:10');

      act(() => {
        window.dispatchEvent(new CustomEvent('logbook_reset_timer', {
          detail: { owner: 'user:another-account' },
        }));
      });
      expect(container.textContent).toContain('01:10');
      expect(readWorkoutTimerSnapshot(owner)).toEqual(running);
    });

    test('refuses a stale timer action instead of overwriting a newer device snapshot', async () => {
      const owner = captureSession().owner;
      await prepareUnlockedTestArchive(owner);
      writeWorkoutTimerSnapshot({ version: 1, state: 'stopped', startTime: 0, accumulated: 0 }, owner);
      renderWithReadyGuest(<WorkoutTimer />, { dataOwner: owner });
      expect(screen.getByRole('button', { name: 'Avvia recupero' })).toBeDefined();

      // Another tab wrote this state without notifying the mounted React component.
      const newer = {
        version: 1 as const, state: 'running' as const,
        startTime: Date.now() - 6000, accumulated: 0,
      };
      writeWorkoutTimerSnapshot(newer, owner);
      fireEvent.click(screen.getByRole('button', { name: 'Avvia recupero' }));

      expect(readWorkoutTimerSnapshot(owner)).toEqual(newer);
      expect(screen.getByText("Timer aggiornato da un'altra scheda. Ripeti l'azione per modificarlo.")).toBeDefined();
      expect(screen.getByRole('button', { name: 'Pausa recupero' })).toBeDefined();

      fireEvent.click(screen.getByRole('button', { name: 'Pausa recupero' }));
      expect(readWorkoutTimerSnapshot(owner)).toMatchObject({
        version: 1, state: 'paused', startTime: 0,
      });
      expect(screen.queryByText("Timer aggiornato da un'altra scheda. Ripeti l'azione per modificarlo.")).toBeNull();
    });

    test('resetGlobalWorkoutTimer persists stopped snapshot and updates displayed timer', async () => {
      const owner = captureSession().owner;
      await prepareUnlockedTestArchive(owner);
      const running = { version: 1 as const, state: 'running' as const, startTime: Date.now() - 5000, accumulated: 0 };
      writeWorkoutTimerSnapshot(running, owner);
      const sealedKey = protectedDeviceKey('timer', owner);
      const before = localStorage.getItem(sealedKey);
      expect(before).toMatch(/^tlb-sealed:v1:/);
      expect(localStorage.getItem(deviceKey('timer', owner))).toBeNull();

      const { container } = renderWithReadyGuest(<WorkoutTimer />);
      expect(readWorkoutTimerSnapshot(owner)).toEqual(running);

      act(() => {
        expect(resetGlobalWorkoutTimer(owner)).toBe(true);
      });

      expect(readWorkoutTimerSnapshot(owner)).toEqual({
        version: 1, state: 'stopped', startTime: 0, accumulated: 0,
      });
      expect(localStorage.getItem(sealedKey)).toMatch(/^tlb-sealed:v1:/);
      expect(localStorage.getItem(sealedKey)).not.toBe(before);
      expect(localStorage.getItem(deviceKey('timer', owner))).toBeNull();
      expect(container.textContent).toContain('00:00');
    });
  });
});
