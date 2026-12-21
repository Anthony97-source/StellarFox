/**
 * Error Classifier
 * Categorizes errors by type, determines severity, and suggests recovery strategies
 */

import {
  ErrorCategory,
  ErrorSeverity,
  RecoveryStrategy,
  ErrorContext,
} from './errorTypes';

export class ErrorClassifier {
  /**
   * Classify an error and determine its category
   */
  static classifyError(error: unknown): ErrorCategory {
    if (error instanceof Error) {
      const message = error.message.toLowerCase();
      const stack = error.stack?.toLowerCase() || '';

      if (
        message.includes('unauthorized') ||
        message.includes('forbidden') ||
        message.includes('auth') ||
        stack.includes('auth')
      ) {
        return ErrorCategory.AUTH;
      }

      if (
        message.includes('transaction') ||
        message.includes('contract') ||
        message.includes('stellar') ||
        message.includes('blockchain')
      ) {
        return ErrorCategory.BLOCKCHAIN;
      }

      if (
        message.includes('network') ||
        message.includes('fetch') ||
        message.includes('timeout') ||
        message.includes('cors') ||
        message.includes('connection') ||
        stack.includes('network')
      ) {
        return ErrorCategory.NETWORK;
      }

      if (
        message.includes('validation') ||
        message.includes('invalid') ||
        message.includes('required') ||
        stack.includes('validation')
      ) {
        return ErrorCategory.VALIDATION;
      }

      if (
        message.includes('render') ||
        message.includes('jsx') ||
        stack.includes('render')
      ) {
        return ErrorCategory.RENDER;
      }

      if (
        message.includes('storage') ||
        message.includes('quota') ||
        message.includes('indexeddb') ||
        message.includes('localstorage')
      ) {
        return ErrorCategory.STORAGE;
      }
    }

    return ErrorCategory.UNKNOWN;
  }

  /**
   * Determine error severity based on category and context
   */
  static determineSeverity(
    category: ErrorCategory,
    context?: ErrorContext
  ): ErrorSeverity {
    switch (category) {
      case ErrorCategory.AUTH:
        return ErrorSeverity.ERROR;
      case ErrorCategory.BLOCKCHAIN:
        return ErrorSeverity.ERROR;
      case ErrorCategory.TRANSACTION:
        return ErrorSeverity.ERROR;
      case ErrorCategory.NETWORK:
        // Network errors might be transient
        return ErrorSeverity.WARNING;
      case ErrorCategory.VALIDATION:
        return ErrorSeverity.WARNING;
      case ErrorCategory.STORAGE:
        return ErrorSeverity.WARNING;
      case ErrorCategory.RENDER:
        return ErrorSeverity.CRITICAL;
      default:
        return ErrorSeverity.ERROR;
    }
  }

  /**
   * Suggest a recovery strategy for the error
   */
  static suggestRecoveryStrategy(
    category: ErrorCategory,
    context?: ErrorContext
  ): RecoveryStrategy {
    switch (category) {
      case ErrorCategory.NETWORK:
        return RecoveryStrategy.RETRY;
      case ErrorCategory.VALIDATION:
        return RecoveryStrategy.RESET;
      case ErrorCategory.TRANSACTION:
        return RecoveryStrategy.RETRY;
      case ErrorCategory.AUTH:
        return RecoveryStrategy.NAVIGATE;
      case ErrorCategory.RENDER:
        return RecoveryStrategy.RELOAD;
      case ErrorCategory.STORAGE:
        return RecoveryStrategy.RESET;
      default:
        return RecoveryStrategy.NONE;
    }
  }

  /**
   * Generate error fingerprint for grouping similar errors
   */
  static generateFingerprint(error: Error): string {
    // Use first meaningful stack frame + message
    const stack = error.stack || '';
    const lines = stack.split('\n');
    const relevantLine = lines
      .find((line) => !line.includes('node_modules'))
      ?.trim() || lines[1]?.trim() || '';

    const combined = `${error.message}:${relevantLine}`;
    return this.hashString(combined);
  }

  /**
   * Simple hash function for fingerprinting
   */
  private static hashString(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = (hash << 5) - hash + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return Math.abs(hash).toString(16);
  }

  /**
   * Check if error is likely recoverable
   */
  static isRecoverable(category: ErrorCategory): boolean {
    const unrecoverableCategories = [
      // Some RENDER errors may be unrecoverable without reload
      // But most errors are technically recoverable with the right strategy
    ];
    return !unrecoverableCategories.includes(category);
  }

  /**
   * Get user-friendly error message
   */
  static getUserFriendlyMessage(
    category: ErrorCategory,
    originalMessage?: string
  ): string {
    const messages: Record<ErrorCategory, string> = {
      [ErrorCategory.AUTH]: 'Authentication failed. Please log in again.',
      [ErrorCategory.NETWORK]:
        'Network connection issue. Please check your internet connection.',
      [ErrorCategory.VALIDATION]: 'Invalid input. Please check the form and try again.',
      [ErrorCategory.RENDER]: 'Display error. Please try refreshing the page.',
      [ErrorCategory.STORAGE]: 'Storage error. Please clear some space and try again.',
      [ErrorCategory.TRANSACTION]: 'Transaction failed. Please try again.',
      [ErrorCategory.BLOCKCHAIN]: 'Blockchain error. Please try again later.',
      [ErrorCategory.UNKNOWN]: 'Something went wrong. Please try again.',
    };

    return messages[category] || messages[ErrorCategory.UNKNOWN];
  }
}
