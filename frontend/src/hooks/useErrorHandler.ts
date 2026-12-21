/**
 * Error Handling Hook
 * Provides error tracking and recovery utilities for components
 */

import { useCallback, useRef } from 'react';
import { ErrorLogger } from '../lib/errorTracking/errorLogger';
import { RecoveryManager } from '../lib/errorTracking/recoveryStrategies';
import { RecoveryResult } from '../lib/errorTracking/errorTypes';

export function useErrorHandler() {
  const recoveryCallbackRef = useRef<((result: RecoveryResult) => Promise<void>) | undefined>();

  /**
   * Initialize error logger on mount
   */
  if (typeof window !== 'undefined') {
    ErrorLogger.initialize();
  }

  /**
   * Capture and log an error
   */
  const captureError = useCallback(
    (error: unknown, source: 'component' | 'api' = 'component', context?: Record<string, unknown>) => {
      const errorMetadata = ErrorLogger.logError(error, source, context);
      return errorMetadata;
    },
    []
  );

  /**
   * Handle async error (e.g., from API calls)
   */
  const handleAsyncError = useCallback(
    async (error: unknown, context?: Record<string, unknown>) => {
      const errorMetadata = ErrorLogger.logError(error, 'api', context);

      // Auto-attempt recovery
      if (RecoveryManager.canAutoRecover(errorMetadata)) {
        const result = await RecoveryManager.executeRecovery(
          errorMetadata,
          recoveryCallbackRef.current
        );

        if (result.success) {
          ErrorLogger.updateRecoveryStatus(errorMetadata.id, true, 1);
        }

        return result;
      }

      return {
        success: false,
        message: 'No recovery available',
        recoveryTime: 0,
      };
    },
    []
  );

  /**
   * Report error to Sentry and tracking
   */
  const reportError = useCallback(
    (error: unknown, severity?: 'info' | 'warning' | 'error' | 'fatal') => {
      const errorMetadata = ErrorLogger.logError(error, 'component');

      if (typeof window !== 'undefined' && window.Sentry) {
        window.Sentry.captureException(error, {
          level: severity,
          tags: {
            category: errorMetadata.category,
          },
        });
      }

      return errorMetadata;
    },
    []
  );

  /**
   * Resolve an error (mark as fixed)
   */
  const resolveError = useCallback((errorId: string) => {
    ErrorLogger.resolveError(errorId);
  }, []);

  /**
   * Get error history
   */
  const getErrorHistory = useCallback((limit?: number) => {
    return ErrorLogger.getHistory(limit);
  }, []);

  /**
   * Get recovery success rate
   */
  const getRecoverySuccessRate = useCallback(() => {
    return ErrorLogger.getRecoverySuccessRate();
  }, []);

  /**
   * Set callback for recovery completion
   */
  const setRecoveryCallback = useCallback(
    (callback: (result: RecoveryResult) => Promise<void>) => {
      recoveryCallbackRef.current = callback;
    },
    []
  );

  return {
    captureError,
    handleAsyncError,
    reportError,
    resolveError,
    getErrorHistory,
    getRecoverySuccessRate,
    setRecoveryCallback,
  };
}

/**
 * Hook to handle errors in async operations (e.g., API calls)
 */
export function useAsyncErrorHandler() {
  const { handleAsyncError } = useErrorHandler();

  const handleAsync = useCallback(
    async <T,>(
      asyncFn: () => Promise<T>,
      context?: Record<string, unknown>
    ): Promise<{ data: T | null; error: Error | null }> => {
      try {
        const data = await asyncFn();
        return { data, error: null };
      } catch (error) {
        const result = await handleAsyncError(error, context);
        return {
          data: null,
          error: error instanceof Error ? error : new Error(String(error)),
        };
      }
    },
    [handleAsyncError]
  );

  return { handleAsync };
}
