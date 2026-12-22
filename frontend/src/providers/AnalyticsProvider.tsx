import React, { useEffect } from 'react';
import { initializeAnalytics, getAnalytics } from '../lib/analytics';
import { initRum, getRum } from '../lib/rum';
import { useAuth } from './AuthContext'; // Assuming you have an auth context

// Module-level guard so multiple rendered providers don't double-initialize
let rumInitialized = false;

/**
 * Provider to initialize and manage analytics for the entire app
 */
export const AnalyticsProvider: React.FC<{
  children: React.ReactNode;
  apiBaseUrl?: string;
  trackErrors?: boolean;
  trackPageViews?: boolean;
  rumEnabled?: boolean;
}> = ({
  children,
  apiBaseUrl = process.env.REACT_APP_API_URL || '/api',
  trackErrors = true,
  trackPageViews = true,
  rumEnabled = true,
}) => {
  useEffect(() => {
    const sampleRate = process.env.NODE_ENV === 'production' ? 0.5 : 1.0;

    // Initialize analytics
    const analytics = initializeAnalytics({
      enabled: true,
      apiBaseUrl,
      trackErrors,
      trackPageViews,
      sampleRate,
    });

    // Start session - you might want to get user ID from auth context
    analytics.initSession();

    // Initialize RUM collector once, alongside analytics
    let rum: ReturnType<typeof initRum> | null = null;
    if (rumEnabled && !rumInitialized) {
      rum = initRum({ apiBaseUrl, sampleRate });
      rumInitialized = true;
    } else if (rumEnabled) {
      rum = getRum();
    }

    // Global error listeners for RUM
    const handleError = (event: ErrorEvent) => {
      rum?.recordError?.(event.error ?? event.message, {
        source: 'window.onerror',
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
    };
    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      rum?.recordError?.(event.reason, { source: 'unhandledrejection' });
    };

    if (rumEnabled && rum) {
      window.addEventListener('error', handleError);
      window.addEventListener('unhandledrejection', handleUnhandledRejection);
    }

    // Flush RUM data when the page is hidden or unloaded
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        rum?.flush?.();
      }
    };
    const handlePageHide = () => {
      rum?.flush?.();
    };

    if (rumEnabled && rum) {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('pagehide', handlePageHide);
    }

    // End session and flush RUM on page unload
    const handleBeforeUnload = () => {
      rum?.flush?.();
      analytics.endSession();
    };

    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      if (rumEnabled && rum) {
        window.removeEventListener('error', handleError);
        window.removeEventListener('unhandledrejection', handleUnhandledRejection);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.removeEventListener('pagehide', handlePageHide);
        // Clean up observers (PerformanceObserver, etc.) on unmount
        rum.destroy?.();
        rumInitialized = false;
      }
      // Optionally end session on component unmount (though beforeunload should handle it)
    };
  }, [apiBaseUrl, trackErrors, trackPageViews, rumEnabled]);

  return <>{children}</>;
};

/**
 * Hook to get analytics instance (for use within components)
 */
export function useAnalyticsInstance() {
  return getAnalytics();
}

export default AnalyticsProvider;
