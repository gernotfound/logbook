import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BrandLoadingScreen from './BrandLoadingScreen';
import KindeDiaryLoading from './KindeDiaryLoading';

afterEach(() => {
  cleanup();
});

describe('BrandLoadingScreen', () => {
  it('renders the canonical fullscreen loading splash', () => {
    const { container } = render(<BrandLoadingScreen label="Avvio test" />);
    const status = screen.getByRole('status', { name: 'Avvio test' });

    expect(status.className).toBe('brand-loading-screen');
    expect(status.getAttribute('aria-busy')).toBe('true');

    const mascot = container.querySelector<HTMLImageElement>('.brand-loading-screen__mascot');
    expect(mascot?.getAttribute('src')).toContain('/loading-wait.svg?v=20261007-waiting-mascot');
    expect(mascot?.getAttribute('fetchpriority')).toBe('high');

    const wordmark = container.querySelector('.brand-loading-screen__wordmark');
    expect(wordmark?.querySelector('h1')?.textContent).toBe('CARICAMENT');
    expect(wordmark?.querySelectorAll('.brand-loading-screen__spinner')).toHaveLength(1);
    expect(wordmark?.querySelector('.brand-loading-screen__spinner')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('uses the same loading contract for lazy content loading', () => {
    const { container } = render(
      <BrandLoadingScreen variant="content" label="Caricamento sezione" />,
    );
    const status = screen.getByRole('status', { name: 'Caricamento sezione' });

    expect(status.className).toContain('brand-loading-screen--content');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(container.querySelector('.brand-loading-screen__wordmark h1')?.textContent).toBe('CARICAMENT');
    expect(container.querySelectorAll('.brand-loading-screen__spinner')).toHaveLength(1);
    expect(container.querySelector('.brand-loading-screen__mascot')).not.toBeNull();
    expect(container.querySelector('.brand-loading-screen__wordmark')).not.toBeNull();
  });
});

describe('Kinde diary blocking readiness', () => {
  it('uses the canonical mascot online and distinguishes waiting for connectivity from loading', () => {
    const connectivity = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    try {
      const { container } = render(<KindeDiaryLoading />);
      const online = screen.getByRole('status', { name: 'Caricamento del diario' });
      expect(online.className).toBe('brand-loading-screen');
      expect(online.querySelector('.brand-loading-screen__mascot')).not.toBeNull();
      expect(online.querySelector('.brand-loading-screen__spinner')).not.toBeNull();
      expect(online.textContent).toBe('CARICAMENT');

      connectivity.mockReturnValue(false);
      act(() => { window.dispatchEvent(new Event('offline')); });
      expect(screen.getByRole('status', { name: 'In attesa della connessione' })).toBeTruthy();
      expect(container.querySelector('.brand-loading-screen')).toBeNull();

      connectivity.mockReturnValue(true);
      act(() => { window.dispatchEvent(new Event('online')); });
      expect(screen.getByRole('status', { name: 'Caricamento del diario' }).className).toBe('brand-loading-screen');
      expect(screen.queryByRole('status', { name: 'In attesa della connessione' })).toBeNull();
    } finally {
      connectivity.mockRestore();
    }
  });
});
