'use client';

/**
 * Error Fallback UI Component
 * User-friendly error display with recovery options
 */

import React, { useState } from 'react';

interface ErrorFallbackUIProps {
  error: Error | null;
  level?: 'global' | 'route' | 'component';
  recovering?: boolean;
  recovered?: boolean;
  onReset?: () => void;
  onReload?: () => void;
}

export function ErrorFallbackUI({
  error,
  level = 'component',
  recovering = false,
  recovered = false,
  onReset,
  onReload,
}: ErrorFallbackUIProps): JSX.Element {
  const [showDetails, setShowDetails] = useState(false);

  const getErrorIcon = () => {
    switch (level) {
      case 'global':
        return '⚠️';
      case 'route':
        return '🛑';
      case 'component':
        return '❌';
      default:
        return '⚠️';
    }
  };

  const getLevelLabel = () => {
    switch (level) {
      case 'global':
        return 'Application Error';
      case 'route':
        return 'Page Error';
      case 'component':
        return 'Component Error';
      default:
        return 'Error';
    }
  };

  const getRecoveryMessage = () => {
    if (recovered) {
      return '✅ Error recovered! Reloading...';
    }
    if (recovering) {
      return '🔄 Attempting to recover...';
    }
    return null;
  };

  const isGlobalError = level === 'global';
  const bgClass = isGlobalError ? 'bg-red-50 dark:bg-red-950' : 'bg-yellow-50 dark:bg-yellow-900/20';
  const borderClass = isGlobalError ? 'border-red-200 dark:border-red-800' : 'border-yellow-200 dark:border-yellow-800/30';
  const textClass = isGlobalError ? 'text-red-900 dark:text-red-100' : 'text-yellow-900 dark:text-yellow-100';

  return (
    <div className={`flex items-center justify-center min-h-screen ${bgClass}`}>
      <div className={`max-w-md w-full mx-4 p-8 rounded-lg border-2 ${borderClass} ${textClass}`}>
        {/* Icon and Title */}
        <div className="text-center mb-6">
          <div className="text-5xl mb-4">{getErrorIcon()}</div>
          <h1 className="text-2xl font-bold mb-2">{getLevelLabel()}</h1>
          {getRecoveryMessage() && (
            <p className="text-sm font-semibold text-green-600 dark:text-green-400 mb-4">
              {getRecoveryMessage()}
            </p>
          )}
        </div>

        {/* Error Message */}
        <div className="mb-6">
          <p className="text-sm mb-4">
            {error?.message || 'Something unexpected happened. Please try again.'}
          </p>

          {/* Details Toggle */}
          <button
            onClick={() => setShowDetails(!showDetails)}
            className={`text-xs underline ${textClass} opacity-70 hover:opacity-100 transition-opacity`}
          >
            {showDetails ? 'Hide details' : 'Show details'}
          </button>

          {/* Error Details */}
          {showDetails && error?.stack && (
            <pre className="mt-4 p-3 bg-black bg-opacity-10 rounded text-xs overflow-auto max-h-40 font-mono">
              {error.stack}
            </pre>
          )}
        </div>

        {/* Recovery Info */}
        {!recovered && !recovering && (
          <div className="mb-6 text-sm opacity-75">
            <p>What you can try:</p>
            <ul className="list-disc list-inside mt-2 space-y-1">
              <li>Refresh the page</li>
              <li>Clear your browser cache</li>
              <li>Try again in a few moments</li>
            </ul>
          </div>
        )}

        {/* Action Buttons */}
        <div className="space-y-3">
          {!recovered && onReset && (
            <button
              onClick={onReset}
              disabled={recovering}
              className={`w-full py-2 px-4 rounded font-semibold transition-all ${
                isGlobalError
                  ? 'bg-red-600 hover:bg-red-700 dark:bg-red-600 dark:hover:bg-red-700 text-white'
                  : 'bg-yellow-600 hover:bg-yellow-700 dark:bg-yellow-600 dark:hover:bg-yellow-700 text-white'
              } disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              {recovering ? 'Recovering...' : 'Try Again'}
            </button>
          )}

          {onReload && (
            <button
              onClick={onReload}
              disabled={recovering}
              className={`w-full py-2 px-4 rounded font-semibold transition-all border-2 ${
                isGlobalError
                  ? `${borderClass} ${textClass}`
                  : `${borderClass} ${textClass}`
              } hover:bg-opacity-10 disabled:opacity-50 disabled:cursor-not-allowed`}
            >
              Reload Page
            </button>
          )}

          {/* Help Link */}
          <a
            href="mailto:support@bankerchanger.com?subject=Error%20Report"
            className="block w-full py-2 px-4 rounded text-center font-semibold transition-all border-2 border-transparent hover:border-current opacity-70 hover:opacity-100"
          >
            Get Help
          </a>
        </div>

        {/* Footer Info */}
        <div className="mt-6 pt-4 border-t border-current border-opacity-20 text-xs opacity-60 text-center">
          <p>Error ID: {error?.name || 'UNKNOWN'}</p>
          <p className="mt-1">Status: {recovering ? 'Recovering' : 'Error'}</p>
        </div>
      </div>
    </div>
  );
}
