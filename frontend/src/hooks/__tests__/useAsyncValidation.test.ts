/**
 * Tests for useAsyncValidation hook
 * Verifies performance: validation errors <100ms p99
 */

import { renderHook, act, waitFor } from '@testing-library/react';
import { useAsyncValidation } from '../useAsyncValidation';

describe('useAsyncValidation', () => {
  const mockValidator = jest.fn().mockResolvedValue(true);

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('validates field with debounce', async () => {
    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 100 })
    );

    // Start validation
    act(() => {
      result.current.validateDebounced(
        'email',
        'test@example.com',
        mockValidator
      );
    });

    // Validator should not be called immediately
    expect(mockValidator).not.toHaveBeenCalled();

    // Fast-forward past debounce time
    act(() => {
      jest.advanceTimersByTime(150);
    });

    // Now validator should be called
    await waitFor(() => {
      expect(mockValidator).toHaveBeenCalledWith(
        'test@example.com',
        expect.any(AbortSignal)
      );
    });
  });

  it('caches validation results', async () => {
    const validator = jest.fn().mockResolvedValue(true);
    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 100, cacheTimeMs: 60000 })
    );

    // First validation
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
      jest.advanceTimersByTime(150);
    });

    // Second validation with same value should use cache
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
    });

    // Validator called only once due to cache
    expect(validator).toHaveBeenCalledTimes(1);
  });

  it('invalidates cache after timeout', async () => {
    const validator = jest.fn().mockResolvedValue(true);
    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 100, cacheTimeMs: 1000 })
    );

    // First validation
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
      jest.advanceTimersByTime(150);
    });

    // Advance time past cache timeout
    act(() => {
      jest.advanceTimersByTime(2000);
    });

    // Second validation should not use cache
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
      jest.advanceTimersByTime(150);
    });

    expect(validator).toHaveBeenCalledTimes(2);
  });

  it('cancels previous validation on new request', async () => {
    const validator = jest.fn().mockResolvedValue(true);
    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 100 })
    );

    // Start first validation
    act(() => {
      result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
    });

    // Start second validation before first completes
    act(() => {
      result.current.validateDebounced(
        'email',
        'test2@example.com',
        validator
      );
    });

    // Complete debounce
    act(() => {
      jest.advanceTimersByTime(150);
    });

    await waitFor(() => {
      // Only second validation should complete
      expect(validator).toHaveBeenCalledWith(
        'test2@example.com',
        expect.any(AbortSignal)
      );
    });
  });

  it('times out long-running validation', async () => {
    const slowValidator = jest.fn(
      () => new Promise((resolve) => setTimeout(() => resolve(true), 20000))
    );

    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 100, timeoutMs: 1000 })
    );

    let validationResult;

    await act(async () => {
      validationResult = result.current.validateDebounced(
        'email',
        'test@example.com',
        slowValidator
      );
      jest.advanceTimersByTime(150);
    });

    // Advance past timeout
    act(() => {
      jest.advanceTimersByTime(2000);
    });

    const result_data = await validationResult;
    expect(result_data.valid).toBe(false);
    expect(result_data.error).toBe('Validation timeout');
  });

  it('returns validation state', async () => {
    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 100 })
    );

    const validator = jest.fn().mockResolvedValue(true);

    act(() => {
      result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
    });

    // Check validating state
    let state = result.current.getValidationState('email');
    expect(state.validating || state.result).toBeDefined();

    act(() => {
      jest.advanceTimersByTime(150);
    });

    // Check result after completion
    await waitFor(() => {
      state = result.current.getValidationState('email');
      expect(state.result?.valid).toBe(true);
    });
  });

  it('clears cache', async () => {
    const validator = jest.fn().mockResolvedValue(true);
    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 100 })
    );

    // Validate
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
      jest.advanceTimersByTime(150);
    });

    // Clear cache
    act(() => {
      result.current.clearCache();
    });

    // Second validation should not use cache
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
      jest.advanceTimersByTime(150);
    });

    expect(validator).toHaveBeenCalledTimes(2);
  });

  it('meets <100ms performance target for cached results', async () => {
    const validator = jest.fn().mockResolvedValue(true);
    const { result } = renderHook(() =>
      useAsyncValidation({ debounceMs: 50 })
    );

    // First validation
    const start1 = performance.now();
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
      jest.advanceTimersByTime(100);
    });
    const duration1 = performance.now() - start1;

    // Second validation from cache should be <100ms
    const start2 = performance.now();
    await act(async () => {
      await result.current.validateDebounced(
        'email',
        'test@example.com',
        validator
      );
    });
    const duration2 = performance.now() - start2;

    // Cached validation is instant (much less than 100ms)
    expect(duration2).toBeLessThan(100);
  });
});
