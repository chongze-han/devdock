import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useDebouncedValue } from '@client/hooks/use-debounced-value';
import { useStoredApiToken } from '@client/hooks/use-stored-api-token';
import { API_TOKEN_STORAGE_KEY, setStoredApiToken } from '@client/lib/api';

describe('useDebouncedValue', () => {
  it('emits the latest value only after it stays unchanged for the delay', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useDebouncedValue(value, 250),
      {
        initialProps: { value: 'a' },
      },
    );
    expect(result.current).toBe('a');

    rerender({ value: 'ab' });
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(result.current).toBe('a');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe('ab');
  });

  it('restarts the timer on every keystroke (trailing edge only)', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useDebouncedValue(value, 250),
      {
        initialProps: { value: '' },
      },
    );

    rerender({ value: '机' });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender({ value: '机器' });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender({ value: '机器学习' });
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(result.current).toBe('');
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe('机器学习');
  });

  it('uses the latest delay value and cleans up pending timers on unmount', () => {
    vi.useFakeTimers();
    const { result, rerender, unmount } = renderHook(
      ({ value, delay }: { value: string; delay: number }) => useDebouncedValue(value, delay),
      { initialProps: { value: 'x', delay: 300 } },
    );
    rerender({ value: 'xy', delay: 100 });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(result.current).toBe('xy');
    rerender({ value: 'xyz', delay: 100 });
    unmount();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current).toBe('xy');
  });
});

describe('useStoredApiToken', () => {
  it('reads the token from localStorage and reacts to saves, trims and clears', () => {
    const { result, unmount } = renderHook(() => useStoredApiToken());
    expect(result.current).toBe('');

    act(() => {
      setStoredApiToken('  secret-token  ');
    });
    expect(result.current).toBe('secret-token');
    expect(window.localStorage.getItem(API_TOKEN_STORAGE_KEY)).toBe('secret-token');

    act(() => {
      setStoredApiToken('second-token');
    });
    expect(result.current).toBe('second-token');

    act(() => {
      setStoredApiToken(null);
    });
    expect(result.current).toBe('');
    expect(window.localStorage.getItem(API_TOKEN_STORAGE_KEY)).toBeNull();
    unmount();
  });

  it('picks up a token that was already stored before mounting', () => {
    window.localStorage.setItem(API_TOKEN_STORAGE_KEY, 'preset-token');
    const { result } = renderHook(() => useStoredApiToken());
    expect(result.current).toBe('preset-token');
  });
});
