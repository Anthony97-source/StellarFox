/**
 * Error Logger with Sentry Integration
 * Logs, tracks, and persists errors with optional Sentry integration
 */

import { ErrorMetadata, ErrorHistoryEntry, ErrorSeverity, ErrorCategory } from './errorTypes';
import { ErrorClassifier } from './errorClassifier';

const HISTORY_STORAGE_KEY = 'bankerchanger_error_history';
const MAX_HISTORY_SIZE = 100;
const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;

export class ErrorLogger {
  private static history: ErrorHistoryEntry[] = [];
  private static initialized = false;

  /**
   * Initialize error logger
   */
  static initialize(): void {
    if (this.initialized) return;

    this.loadHistoryFromStorage();

    if (typeof window !== 'undefined' && SENTRY_DSN) {
      this.initializeSentry();
    }

    this.initialized = true;
  }

  /**
   * Initialize Sentry if available
   */
  private static initializeSentry(): void {
    // Sentry initialization will be handled by middleware or Next.js config
    // This is a placeholder for custom Sentry setup
    if (typeof window !== 'undefined' && window.Sentry) {
      console.debug('[ErrorLogger] Sentry initialized');
    }
  }

  /**
   * Log an error with full context
   */
  static logError(
    error: unknown,
    source: 'global' | 'route' | 'component' | 'api',
    customContext?: Record<string, unknown>
  ): ErrorMetadata {
    const errorObj = this.normalizeError(error);
    const category = ErrorClassifier.classifyError(errorObj);
    const severity = ErrorClassifier.determineSeverity(category);
    const strategy = ErrorClassifier.suggestRecoveryStrategy(category);

    const metadata: ErrorMetadata = {
      id: this.generateErrorId(),
      category,
      severity,
      message: errorObj.message,
      stack: errorObj.stack,
      context: {
        ...this.collectContext(),
        customData: customContext,
      },
      recoveryStrategy: strategy,
      recoveryAttempts: 0,
      recovered: false,
      timestamp: Date.now(),
      source,
      componentStack: this.extractComponentStack(errorObj),
      fingerprint: ErrorClassifier.generateFingerprint(errorObj),
    };

    // Add to local history
    const historyEntry: ErrorHistoryEntry = {
      ...metadata,
      resolved: false,
    };
    this.addToHistory(historyEntry);

    // Log to console in development
    if (process.env.NODE_ENV === 'development') {
      console.error(`[${source.toUpperCase()}] ${category}:`, {
        message: metadata.message,
        stack: metadata.stack,
        context: metadata.context,
      });
    }

    // Send to Sentry if available
    this.sendToSentry(metadata);

    return metadata;
  }

  /**
   * Normalize error object
   */
  private static normalizeError(error: unknown): Error {
    if (error instanceof Error) {
      return error;
    }

    if (typeof error === 'string') {
      return new Error(error);
    }

    if (typeof error === 'object' && error !== null) {
      const obj = error as Record<string, unknown>;
      const message = obj.message || obj.toString?.() || 'Unknown error';
      const err = new Error(String(message));
      err.stack = obj.stack as string | undefined;
      return err;
    }

    return new Error('Unknown error');
  }

  /**
   * Collect runtime context
   */
  private static collectContext(): Record<string, unknown> {
    const context: Record<string, unknown> = {
      timestamp: Date.now(),
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      url: typeof window !== 'undefined' ? window.location.href : 'unknown',
    };

    if (typeof window !== 'undefined') {
      context.viewport = {
        width: window.innerWidth,
        height: window.innerHeight,
      };
    }

    // Add network status
    if (typeof navigator !== 'undefined' && 'onLine' in navigator) {
      context.networkStatus = navigator.onLine ? 'online' : 'offline';
    }

    return context;
  }

  /**
   * Extract component stack from error
   */
  private static extractComponentStack(error: Error): string | undefined {
    // React provides component stack in Error.prototype
    if ('componentStack' in error) {
      return (error as unknown as { componentStack: string }).componentStack;
    }
    return undefined;
  }

  /**
   * Send error to Sentry if configured
   */
  private static sendToSentry(metadata: ErrorMetadata): void {
    if (typeof window === 'undefined' || !window.Sentry) {
      return;
    }

    try {
      window.Sentry.captureException(new Error(metadata.message), {
        contexts: {
          errorMetadata: {
            category: metadata.category,
            severity: metadata.severity,
            source: metadata.source,
            recoveryStrategy: metadata.recoveryStrategy,
          },
        },
        tags: {
          category: metadata.category,
          severity: metadata.severity,
          source: metadata.source,
        },
        extra: metadata.context.customData,
      });
    } catch (err) {
      console.error('[ErrorLogger] Failed to send to Sentry:', err);
    }
  }

  /**
   * Add error to history
   */
  private static addToHistory(entry: ErrorHistoryEntry): void {
    this.history.unshift(entry);

    // Keep history size manageable
    if (this.history.length > MAX_HISTORY_SIZE) {
      this.history = this.history.slice(0, MAX_HISTORY_SIZE);
    }

    // Persist to storage
    this.saveHistoryToStorage();
  }

  /**
   * Mark error as resolved
   */
  static resolveError(errorId: string): void {
    const entry = this.history.find((e) => e.id === errorId);
    if (entry) {
      entry.resolved = true;
      entry.resolutionTime = Date.now() - entry.timestamp;
      this.saveHistoryToStorage();
    }
  }

  /**
   * Update recovery status
   */
  static updateRecoveryStatus(
    errorId: string,
    recovered: boolean,
    attempts: number
  ): void {
    const entry = this.history.find((e) => e.id === errorId);
    if (entry) {
      entry.recovered = recovered;
      entry.recoveryAttempts = attempts;
      if (recovered) {
        entry.recoveredAt = Date.now();
      }
      this.saveHistoryToStorage();
    }
  }

  /**
   * Get error history
   */
  static getHistory(limit = 50): ErrorHistoryEntry[] {
    return this.history.slice(0, limit);
  }

  /**
   * Get errors by category
   */
  static getErrorsByCategory(category: ErrorCategory): ErrorHistoryEntry[] {
    return this.history.filter((e) => e.category === category);
  }

  /**
   * Get recent critical errors
   */
  static getRecentCriticalErrors(minutes = 5): ErrorHistoryEntry[] {
    const cutoff = Date.now() - minutes * 60 * 1000;
    return this.history.filter(
      (e) => e.severity === ErrorSeverity.CRITICAL && e.timestamp > cutoff
    );
  }

  /**
   * Calculate recovery success rate
   */
  static getRecoverySuccessRate(): number {
    if (this.history.length === 0) return 100;

    const recoverable = this.history.filter(
      (e) => ErrorClassifier.isRecoverable(e.category)
    );
    if (recoverable.length === 0) return 100;

    const successful = recoverable.filter((e) => e.recovered).length;
    return Math.round((successful / recoverable.length) * 100);
  }

  /**
   * Clear error history
   */
  static clearHistory(): void {
    this.history = [];
    this.saveHistoryToStorage();
  }

  /**
   * Save history to localStorage
   */
  private static saveHistoryToStorage(): void {
    if (typeof window === 'undefined') return;

    try {
      localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(this.history));
    } catch (err) {
      console.error('[ErrorLogger] Failed to save history:', err);
    }
  }

  /**
   * Load history from localStorage
   */
  private static loadHistoryFromStorage(): void {
    if (typeof window === 'undefined') return;

    try {
      const stored = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (stored) {
        this.history = JSON.parse(stored) as ErrorHistoryEntry[];
      }
    } catch (err) {
      console.error('[ErrorLogger] Failed to load history:', err);
      this.history = [];
    }
  }

  /**
   * Generate unique error ID
   */
  private static generateErrorId(): string {
    return `err_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Export error history as JSON
   */
  static exportHistory(): string {
    return JSON.stringify(this.history, null, 2);
  }

  /**
   * Get dashboard data
   */
  static getDashboardData() {
    const totalErrors = this.history.length;
    const errorsByCategory: Record<string, number> = {};
    const errorsBySeverity: Record<string, number> = {};
    const recoveredErrors = this.history.filter((e) => e.recovered).length;

    this.history.forEach((e) => {
      errorsByCategory[e.category] = (errorsByCategory[e.category] || 0) + 1;
      errorsBySeverity[e.severity] = (errorsBySeverity[e.severity] || 0) + 1;
    });

    // Group by fingerprint for top errors
    const errorsByFingerprint = new Map<string, number>();
    const lastErrorByFingerprint = new Map<string, number>();

    this.history.forEach((e) => {
      errorsByFingerprint.set(e.fingerprint, (errorsByFingerprint.get(e.fingerprint) || 0) + 1);
      lastErrorByFingerprint.set(e.fingerprint, Math.max(
        lastErrorByFingerprint.get(e.fingerprint) || 0,
        e.timestamp
      ));
    });

    const topErrors = Array.from(errorsByFingerprint.entries())
      .map(([fingerprint, count]) => ({
        fingerprint,
        count,
        lastOccurrence: lastErrorByFingerprint.get(fingerprint) || 0,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    return {
      totalErrors,
      errorsByCategory,
      errorsBySeverity,
      recoverySuccessRate: this.getRecoverySuccessRate(),
      recentErrors: this.history.slice(0, 20),
      topErrors,
      timeline: this.buildTimeline(),
    };
  }

  /**
   * Build timeline data for charts
   */
  private static buildTimeline(): Array<{ timestamp: number; count: number }> {
    const timelineMap = new Map<number, number>();
    const now = Date.now();
    const hourAgo = now - 60 * 60 * 1000;

    this.history
      .filter((e) => e.timestamp > hourAgo)
      .forEach((e) => {
        const bucket = Math.floor(e.timestamp / (5 * 60 * 1000)) * (5 * 60 * 1000);
        timelineMap.set(bucket, (timelineMap.get(bucket) || 0) + 1);
      });

    return Array.from(timelineMap.entries())
      .map(([timestamp, count]) => ({ timestamp, count }))
      .sort((a, b) => a.timestamp - b.timestamp);
  }
}

// Extend Window interface for Sentry
declare global {
  interface Window {
    Sentry?: {
      captureException(error: Error, context?: Record<string, unknown>): void;
    };
  }
}
