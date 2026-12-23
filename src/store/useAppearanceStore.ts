import { create } from 'zustand';

interface AppearanceState {
  resolvedTheme: 'dark';
}

export const useAppearanceStore = create<AppearanceState>(() => ({ resolvedTheme: 'dark' }));

/** Applies the fixed theme without reading, changing or deleting old preferences. */
export function initializeAppearance(): () => void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = 'dark';
    root.style.colorScheme = 'dark';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#000000');
  }
  return () => undefined;
}

/** Canvas charts cannot inherit CSS variables, so expose their resolved colors. */
export function getChartColors() {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim();

  return {
    text: token('--text-main'),
    muted: token('--text-muted'),
    grid: token('--chart-grid'),
    surface: token('--surface-color'),
    primary: token('--chart-series'),
    mixedBar: token('--chart-mixed-bar'),
    mixedLine: token('--chart-mixed-line'),
    secondary: token('--accent-color'),
    warning: token('--warning-color'),
    success: token('--success-color'),
    danger: token('--danger-color'),
  };
}
