'use client';

/**
 * Route-Level Error Boundary
 * Catches errors in route components without affecting the entire app
 */

import { useEffect, useState } from 'react';
import { ErrorLogger } from '../../lib/errorTracking/errorLogger';
import { RecoveryManager } from '../../lib/errorTracking/recoveryStrategies';
import { ErrorMetadata } from '../../lib/errorTracking/errorTypes';
import { ErrorFallbackUI } from './ErrorFallbackUI';

interface RouteErrorBoundaryProps {
  children: React.ReactNode;
  onError?: (error: Error) => void;
}

/**
 * Error boundary for route-level errors (uses error.tsx in Next.js)
 * This is a functional component wrapper for use in layouts and error pages
 */
export function RouteErrorBoundary({
  children,
  onError,
}: RouteErrorBoundaryProps): JSX.Element {
  const [hasError, setHasError] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recovered, setRecovered] = useState(false);

  useEffect(() => {
    // Global error event listener for unhandled errors
    const handleError = (event: ErrorEvent) => {
      ErrorLogger.initialize();
      const errorMetadata = ErrorLogger.logError(event.error, 'route');
      setError(event.error);
      setHasError(true);

      if (onError) {
        onError(event.error);
      }

      attemptRecovery(errorMetadata);
      event.preventDefault();
    };

    // Unhandled promise rejection listener
    const handleRejection = (event: PromiseRejectionEvent) => {
      ErrorLogger.initialize();
      const errorMetadata = ErrorLogger.logError(event.reason, 'route');
      setError(
        event.reason instanceof Error ? event.reason : new Error(String(event.reason))
      );
      setHasError(true);

      if (onError) {
        onError(
          event.reason instanceof Error
            ? event.reason
            : new Error(String(event.reason))
        );
      }

      attemptRecovery(errorMetadata);
      event.preventDefault();
    };

    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleRejection);

    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleRejection);
    };
  }, [onError]);

  const attemptRecovery = async (errorMetadata: ErrorMetadata) => {
    if (!RecoveryManager.canAutoRecover(errorMetadata)) {
      return;
    }

    setRecovering(true);

    try {
      const result = await RecoveryManager.executeRecovery(errorMetadata);

      if (result.success) {
        ErrorLogger.updateRecoveryStatus(errorMetadata.id, true, 1);
        setRecovered(true);

        // Auto-reset after 2 seconds
        setTimeout(() => {
          reset();
        }, 2000);
      } else {
        setRecovering(false);
      }
    } catch (err) {
      console.error('Recovery failed:', err);
      setRecovering(false);
    }
  };

  const reset = () => {
    setHasError(false);
    setError(null);
    setRecovering(false);
    setRecovered(false);
  };

  if (hasError && error) {
    return (
      <ErrorFallbackUI
        error={error}
        level="route"
        recovering={recovering}
        recovered={recovered}
        onReset={reset}
        onReload={() => window.location.reload()}
      />
    );
  }

  return <>{children}</>;
}
