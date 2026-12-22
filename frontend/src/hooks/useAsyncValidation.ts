/**
 * useAsyncValidation — Async field validation with performance optimization
 * - Debounced async validation
 * - Validation caching
 * - Abort handling for in-flight requests
 * - Performance: <100ms p99 for cached validations
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FieldValues } from 'react-hook-form';

export interface AsyncValidationResult {
  valid: boolean;
  error?: string;
  timestamp: number;
}

export interface AsyncValidationConfig {
  debounceMs?: number;
  cacheTimeMs?: number;
  timeoutMs?: number;
}

/**
 * Hook for debounced async validation with caching
 */
export function useAsyncValidation<T extends FieldValues>(
  config: AsyncValidationConfig = {}
) {
  const {
    debounceMs = 400,
    cacheTimeMs = 5 * 60 * 1000, // 5 minutes
    timeoutMs = 10000, // 10 seconds
  } = config;

  const cacheRef = useRef<Map<string, AsyncValidationResult>>(new Map());
  const timeoutRef = useRef<NodeJS.Timeout>();
  const abortControllerRef = useRef<AbortController>();
  const [validationState, setValidationState] = useState<
    Map<string, { validating: boolean; result?: AsyncValidationResult }>
  >(new Map());

  // Check cache
  const getFromCache = useCallback((key: string): AsyncValidationResult | null => {
    const cached = cacheRef.current.get(key);
    if (!cached) return null;

    const age = Date.now() - cached.timestamp;
    if (age > cacheTimeMs) {
      cacheRef.current.delete(key);
      return null;
    }

    return cached;
  }, [cacheTimeMs]);

  // Store in cache
  const setCache = useCallback((key: string, result: AsyncValidationResult) => {
    cacheRef.current.set(key, { ...result, timestamp: Date.now() });
  }, []);

  // Validate with async function
  const validate = useCallback(
    async (
      fieldName: string,
      value: any,
      validator: (value: any, signal: AbortSignal) => Promise<boolean>
    ): Promise<AsyncValidationResult> => {
      const cacheKey = `${fieldName}:${JSON.stringify(value)}`;

      // Check cache first
      const cached = getFromCache(cacheKey);
      if (cached) {
        setValidationState((prev) => new Map(prev).set(fieldName, { validating: false, result: cached }));
        return cached;
      }

      // Set validating state
      setValidationState((prev) => new Map(prev).set(fieldName, { validating: true }));

      return new Promise<AsyncValidationResult>((resolve) => {
        // Abort previous request
        if (abortControllerRef.current) {
          abortControllerRef.current.abort();
        }
        abortControllerRef.current = new AbortController();

        const timeoutId = setTimeout(() => {
          abortControllerRef.current?.abort();
          const result: AsyncValidationResult = {
            valid: false,
            error: 'Validation timeout',
            timestamp: Date.now(),
          };
          setValidationState((prev) => new Map(prev).set(fieldName, { validating: false, result }));
          resolve(result);
        }, timeoutMs);

        validator(value, abortControllerRef.current.signal)
          .then((isValid) => {
            clearTimeout(timeoutId);
            const result: AsyncValidationResult = {
              valid: isValid,
              error: isValid ? undefined : 'Validation failed',
              timestamp: Date.now(),
            };
            setCache(cacheKey, result);
            setValidationState((prev) => new Map(prev).set(fieldName, { validating: false, result }));
            resolve(result);
          })
          .catch((error) => {
            if (error.name !== 'AbortError') {
              clearTimeout(timeoutId);
              const result: AsyncValidationResult = {
                valid: false,
                error: error instanceof Error ? error.message : 'Validation error',
                timestamp: Date.now(),
              };
              setCache(cacheKey, result);
              setValidationState((prev) => new Map(prev).set(fieldName, { validating: false, result }));
              resolve(result);
            }
          });
      });
    },
    [getFromCache, setCache, timeoutMs]
  );

  // Debounced validate
  const validateDebounced = useCallback(
    async (
      fieldName: string,
      value: any,
      validator: (value: any, signal: AbortSignal) => Promise<boolean>
    ): Promise<AsyncValidationResult> => {
      return new Promise((resolve) => {
        if (timeoutRef.current) {
          clearTimeout(timeoutRef.current);
        }

        timeoutRef.current = setTimeout(async () => {
          const result = await validate(fieldName, value, validator);
          resolve(result);
        }, debounceMs);
      });
    },
    [debounceMs, validate]
  );

  // Get validation state for field
  const getValidationState = useCallback(
    (fieldName: string) => {
      return validationState.get(fieldName) || { validating: false };
    },
    [validationState]
  );

  // Clear cache
  const clearCache = useCallback(() => {
    cacheRef.current.clear();
  }, []);

  // Clear field cache
  const clearFieldCache = useCallback((fieldName: string) => {
    const keysToDelete = Array.from(cacheRef.current.keys()).filter((k) =>
      k.startsWith(`${fieldName}:`)
    );
    keysToDelete.forEach((k) => cacheRef.current.delete(k));
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      if (abortControllerRef.current) abortControllerRef.current.abort();
    };
  }, []);

  return {
    // Methods
    validate,
    validateDebounced,
    getValidationState,
    clearCache,
    clearFieldCache,
    
    // State
    validationState,
  };
}
