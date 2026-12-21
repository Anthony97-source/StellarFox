'use client';

/**
 * Component-Level Error Boundary
 * For wrapping individual components to isolate errors
 */

import React, { ReactNode } from 'react';
import { ErrorLogger } from '../../lib/errorTracking/errorLogger';
import { ErrorBoundary } from './ErrorBoundary';

interface ComponentErrorBoundaryProps {
  children: ReactNode;
  componentName?: string;
  onError?: (error: Error) => void;
  fallback?: (error: Error, reset: () => void) => ReactNode;
}

export function ComponentErrorBoundary({
  children,
  componentName = 'Component',
  onError,
  fallback,
}: ComponentErrorBoundaryProps): JSX.Element {
  const handleComponentError = (error: Error, errorInfo: React.ErrorInfo) => {
    console.error(`Error in ${componentName}:`, error, errorInfo);
    if (onError) {
      onError(error);
    }
  };

  return (
    <ErrorBoundary
      level="component"
      onError={handleComponentError}
      fallback={fallback}
    >
      {children}
    </ErrorBoundary>
  );
}

/**
 * Hook to get error boundary functionality in functional components
 * Use with Suspense and error.tsx in Next.js App Router
 */
export function useComponentErrorHandler(componentName: string) {
  const handleError = (error: Error) => {
    ErrorLogger.initialize();
    ErrorLogger.logError(error, 'component', {
      componentName,
    });

    throw error;
  };

  return { handleError };
}
