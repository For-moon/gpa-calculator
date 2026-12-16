import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  getInitialTheme,
  THEME_STORAGE_KEY,
} from './useTheme';

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = '';
  vi.restoreAllMocks();
});

describe('useTheme helpers', () => {
  it('defaults to light when no preference or media match exists', () => {
    expect(getInitialTheme()).toBe('light');
  });

  it('uses prefers-color-scheme: dark when no stored theme is present', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: query === '(prefers-color-scheme: dark)',
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );

    expect(getInitialTheme()).toBe('dark');
  });

  it('prefers stored valid theme over system preference and ignores invalid stored values', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation(() => ({ matches: true })),
    );
    expect(getInitialTheme()).toBe('light');

    localStorage.setItem(THEME_STORAGE_KEY, 'neon-garbage');
    expect(getInitialTheme()).toBe('dark');
  });

  it('applyTheme sets data-theme attribute and colorScheme on root document element', () => {
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');

    applyTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });
});
