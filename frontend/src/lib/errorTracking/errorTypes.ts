/**
 * Error Tracking & Recovery System Types
 * Defines error classification, severity levels, and tracking metadata
 */

export enum ErrorSeverity {
  INFO = 'info',
  WARNING = 'warning',
  ERROR = 'error',
  CRITICAL = 'critical',
}

export enum ErrorCategory {
  AUTH = 'auth',
  NETWORK = 'network',
  VALIDATION = 'validation',
  RENDER = 'render',
  STORAGE = 'storage',
  TRANSACTION = 'transaction',
  BLOCKCHAIN = 'blockchain',
  UNKNOWN = 'unknown',
}

export enum RecoveryStrategy {
  RETRY = 'retry',
  FALLBACK = 'fallback',
  RESET = 'reset',
  RELOAD = 'reload',
  NAVIGATE = 'navigate',
  NONE = 'none',
}

export interface ErrorContext {
  userId?: string;
  sessionId?: string;
  url?: string;
  timestamp?: number;
  userAgent?: string;
  viewport?: {
    width: number;
    height: number;
  };
  networkStatus?: 'online' | 'offline';
  customData?: Record<string, unknown>;
}

export interface ErrorMetadata {
  id: string;
  category: ErrorCategory;
  severity: ErrorSeverity;
  message: string;
  stack?: string;
  context: ErrorContext;
  recoveryStrategy: RecoveryStrategy;
  recoveryAttempts: number;
  recovered: boolean;
  recoveredAt?: number;
  timestamp: number;
  source: 'global' | 'route' | 'component' | 'api';
  componentStack?: string;
  fingerprint: string;
}

export interface RecoveryResult {
  success: boolean;
  message: string;
  nextAction?: 'retry' | 'navigate' | 'reload' | 'none';
  recoveryTime: number;
}

export interface ErrorHistoryEntry extends ErrorMetadata {
  resolved: boolean;
  resolutionTime?: number;
}

export interface ErrorDashboardData {
  totalErrors: number;
  errorsByCategory: Record<ErrorCategory, number>;
  errorsBySeverity: Record<ErrorSeverity, number>;
  recoverySuccessRate: number;
  recentErrors: ErrorHistoryEntry[];
  topErrors: Array<{ fingerprint: string; count: number; lastOccurrence: number }>;
  timeline: Array<{ timestamp: number; count: number }>;
}
