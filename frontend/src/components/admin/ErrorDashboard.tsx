'use client';

/**
 * Error Tracking Dashboard
 * Real-time view of errors, recovery statistics, and history
 */

import React, { useState, useEffect } from 'react';
import { ErrorLogger } from '../../lib/errorTracking/errorLogger';
import {
  ErrorCategory,
  ErrorSeverity,
  ErrorHistoryEntry,
  ErrorDashboardData,
} from '../../lib/errorTracking/errorTypes';

export function ErrorDashboard(): JSX.Element {
  const [dashboardData, setDashboardData] = useState<ErrorDashboardData | null>(
    null
  );
  const [selectedError, setSelectedError] = useState<ErrorHistoryEntry | null>(
    null
  );
  const [autoRefresh, setAutoRefresh] = useState(true);

  useEffect(() => {
    ErrorLogger.initialize();

    const updateDashboard = () => {
      const data = ErrorLogger.getDashboardData();
      setDashboardData(data);
    };

    updateDashboard();

    if (autoRefresh) {
      const interval = setInterval(updateDashboard, 5000);
      return () => clearInterval(interval);
    }
  }, [autoRefresh]);

  if (!dashboardData) {
    return <div className="p-4">Loading error dashboard...</div>;
  }

  const getSeverityColor = (severity: ErrorSeverity): string => {
    switch (severity) {
      case ErrorSeverity.INFO:
        return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-100';
      case ErrorSeverity.WARNING:
        return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-100';
      case ErrorSeverity.ERROR:
        return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-100';
      case ErrorSeverity.CRITICAL:
        return 'bg-red-200 text-red-900 dark:bg-red-800 dark:text-red-50';
    }
  };

  const getCategoryIcon = (category: ErrorCategory): string => {
    switch (category) {
      case ErrorCategory.AUTH:
        return '🔐';
      case ErrorCategory.NETWORK:
        return '🌐';
      case ErrorCategory.VALIDATION:
        return '✓';
      case ErrorCategory.RENDER:
        return '🖼️';
      case ErrorCategory.STORAGE:
        return '💾';
      case ErrorCategory.TRANSACTION:
        return '📊';
      case ErrorCategory.BLOCKCHAIN:
        return '⛓️';
      default:
        return '❓';
    }
  };

  const formatTime = (timestamp: number): string => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString();
  };

  const formatDuration = (ms: number): string => {
    if (ms < 1000) return `${Math.round(ms)}ms`;
    return `${(ms / 1000).toFixed(2)}s`;
  };

  return (
    <div className="p-6 bg-gray-50 dark:bg-gray-950 min-h-screen">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex justify-between items-center mb-8">
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white">
            Error Dashboard
          </h1>
          <div className="flex gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                className="w-4 h-4"
              />
              <span className="text-sm">Auto Refresh</span>
            </label>
            <button
              onClick={() => ErrorLogger.clearHistory()}
              className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded font-semibold"
            >
              Clear History
            </button>
          </div>
        </div>

        {/* Key Metrics */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-8">
          <MetricCard
            title="Total Errors"
            value={dashboardData.totalErrors}
            icon="📊"
          />
          <MetricCard
            title="Recovery Rate"
            value={`${dashboardData.recoverySuccessRate}%`}
            icon="✅"
          />
          <MetricCard
            title="Critical Errors"
            value={dashboardData.errorsBySeverity[ErrorSeverity.CRITICAL] || 0}
            icon="🚨"
          />
          <MetricCard
            title="Top Error"
            value={dashboardData.topErrors[0]?.count || 0}
            icon="⚠️"
          />
        </div>

        {/* Charts Section */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
          {/* Errors by Category */}
          <div className="bg-white dark:bg-gray-900 rounded-lg p-6 shadow">
            <h2 className="text-lg font-bold mb-4">By Category</h2>
            <div className="space-y-2">
              {Object.entries(dashboardData.errorsByCategory).map(
                ([category, count]) => (
                  <div
                    key={category}
                    className="flex items-center justify-between p-2 bg-gray-50 dark:bg-gray-800 rounded"
                  >
                    <span>
                      {getCategoryIcon(category as ErrorCategory)} {category}
                    </span>
                    <span className="font-bold">{count}</span>
                  </div>
                )
              )}
            </div>
          </div>

          {/* Errors by Severity */}
          <div className="bg-white dark:bg-gray-900 rounded-lg p-6 shadow">
            <h2 className="text-lg font-bold mb-4">By Severity</h2>
            <div className="space-y-2">
              {Object.entries(dashboardData.errorsBySeverity).map(
                ([severity, count]) => (
                  <div
                    key={severity}
                    className={`flex items-center justify-between p-2 rounded ${getSeverityColor(
                      severity as ErrorSeverity
                    )}`}
                  >
                    <span>{severity}</span>
                    <span className="font-bold">{count}</span>
                  </div>
                )
              )}
            </div>
          </div>

          {/* Top Errors */}
          <div className="bg-white dark:bg-gray-900 rounded-lg p-6 shadow">
            <h2 className="text-lg font-bold mb-4">Most Common</h2>
            <div className="space-y-2">
              {dashboardData.topErrors.slice(0, 5).map((error, idx) => (
                <div
                  key={error.fingerprint}
                  className="flex items-center justify-between p-2 bg-gray-50 dark:bg-gray-800 rounded text-sm"
                >
                  <span>#{idx + 1}</span>
                  <span className="font-bold">{error.count}x</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Recent Errors */}
        <div className="bg-white dark:bg-gray-900 rounded-lg p-6 shadow mb-8">
          <h2 className="text-lg font-bold mb-4">Recent Errors</h2>
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {dashboardData.recentErrors.length === 0 ? (
              <div className="p-4 text-center text-gray-500">No errors recorded</div>
            ) : (
              dashboardData.recentErrors.map((error) => (
                <button
                  key={error.id}
                  onClick={() => setSelectedError(error)}
                  className={`w-full text-left p-4 rounded border-l-4 transition-all ${getSeverityColor(
                    error.severity
                  )} hover:shadow-md cursor-pointer`}
                >
                  <div className="flex justify-between items-start">
                    <div>
                      <div className="font-semibold">{error.message}</div>
                      <div className="text-xs mt-1">
                        {getCategoryIcon(error.category)} {error.category} •{' '}
                        {error.source} • {formatTime(error.timestamp)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-xs font-semibold">
                        {error.recovered ? '✅' : '❌'}
                      </div>
                      <div className="text-xs text-gray-500">
                        {error.recoveryAttempts} attempts
                      </div>
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        {/* Error Details Modal */}
        {selectedError && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
            <div className="bg-white dark:bg-gray-900 rounded-lg p-8 max-w-2xl w-full max-h-96 overflow-y-auto">
              <div className="flex justify-between items-start mb-6">
                <h3 className="text-xl font-bold">{selectedError.message}</h3>
                <button
                  onClick={() => setSelectedError(null)}
                  className="text-2xl cursor-pointer"
                >
                  ✕
                </button>
              </div>

              <div className="space-y-4">
                <DetailRow label="ID" value={selectedError.id} />
                <DetailRow label="Category" value={selectedError.category} />
                <DetailRow label="Severity" value={selectedError.severity} />
                <DetailRow label="Source" value={selectedError.source} />
                <DetailRow
                  label="Recovered"
                  value={selectedError.recovered ? 'Yes' : 'No'}
                />
                <DetailRow
                  label="Recovery Attempts"
                  value={String(selectedError.recoveryAttempts)}
                />
                <DetailRow
                  label="Recovery Time"
                  value={
                    selectedError.recoveredAt
                      ? formatDuration(selectedError.recoveredAt - selectedError.timestamp)
                      : 'N/A'
                  }
                />
                <DetailRow
                  label="Timestamp"
                  value={new Date(selectedError.timestamp).toLocaleString()}
                />

                {selectedError.stack && (
                  <div>
                    <label className="block text-sm font-semibold mb-2">Stack Trace</label>
                    <pre className="bg-gray-900 text-gray-100 p-4 rounded text-xs overflow-x-auto">
                      {selectedError.stack}
                    </pre>
                  </div>
                )}

                {selectedError.componentStack && (
                  <div>
                    <label className="block text-sm font-semibold mb-2">
                      Component Stack
                    </label>
                    <pre className="bg-gray-900 text-gray-100 p-4 rounded text-xs overflow-x-auto">
                      {selectedError.componentStack}
                    </pre>
                  </div>
                )}
              </div>

              <button
                onClick={() => setSelectedError(null)}
                className="mt-6 w-full py-2 px-4 bg-amber-600 hover:bg-amber-700 text-white rounded font-semibold"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Metric Card Component
 */
function MetricCard({
  title,
  value,
  icon,
}: {
  title: string;
  value: string | number;
  icon: string;
}): JSX.Element {
  return (
    <div className="bg-white dark:bg-gray-900 rounded-lg p-6 shadow">
      <div className="text-3xl mb-2">{icon}</div>
      <div className="text-sm text-gray-600 dark:text-gray-400">{title}</div>
      <div className="text-3xl font-bold text-gray-900 dark:text-white">{value}</div>
    </div>
  );
}

/**
 * Detail Row Component
 */
function DetailRow({
  label,
  value,
}: {
  label: string;
  value: string;
}): JSX.Element {
  return (
    <div className="flex gap-4">
      <label className="font-semibold text-sm w-32">{label}:</label>
      <div className="flex-1 text-sm break-all">{value}</div>
    </div>
  );
}
