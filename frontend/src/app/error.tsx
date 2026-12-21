'use client';

/**
 * Next.js Global Error Boundary
 * Catches errors in the entire application
 */

import { ErrorLogger } from '../lib/errorTracking/errorLogger';
import { ErrorFallbackUI } from '../components/errors/ErrorFallbackUI';

interface ErrorPageProps {
  error: Error & { digest?: string };
  reset: () => void;
}

export default function GlobalErrorPage({ error, reset }: ErrorPageProps): JSX.Element {
  // Initialize error logger
  ErrorLogger.initialize();

  // Log the error
  const errorMetadata = ErrorLogger.logError(error, 'global', {
    digest: error.digest,
  });

  return (
    <html>
      <body>
        <ErrorFallbackUI
          error={error}
          level="global"
          onReset={reset}
          onReload={() => {
            if (typeof window !== 'undefined') {
              window.location.href = '/';
            }
          }}
        />
      </body>
    </html>
  );
}
