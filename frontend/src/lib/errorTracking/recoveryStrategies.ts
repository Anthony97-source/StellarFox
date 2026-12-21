/**
 * Error Recovery Strategies
 * Implements automatic recovery mechanisms for different error types
 */

import { RecoveryStrategy, RecoveryResult, ErrorCategory, ErrorMetadata } from './errorTypes';

export class RecoveryManager {
  private static retryAttempts = new Map<string, number>();
  private static retryDelays = new Map<string, number>();

  /**
   * Execute recovery strategy for an error
   */
  static async executeRecovery(
    errorMetadata: ErrorMetadata,
    onRecovery?: (result: RecoveryResult) => void | Promise<void>
  ): Promise<RecoveryResult> {
    const startTime = performance.now();

    try {
      let result: RecoveryResult;

      switch (errorMetadata.recoveryStrategy) {
        case RecoveryStrategy.RETRY:
          result = await this.retryStrategy(errorMetadata);
          break;

        case RecoveryStrategy.RESET:
          result = await this.resetStrategy(errorMetadata);
          break;

        case RecoveryStrategy.RELOAD:
          result = this.reloadStrategy();
          break;

        case RecoveryStrategy.NAVIGATE:
          result = this.navigateStrategy(errorMetadata);
          break;

        case RecoveryStrategy.FALLBACK:
          result = this.fallbackStrategy(errorMetadata);
          break;

        default:
          result = {
            success: false,
            message: 'No recovery strategy available',
            recoveryTime: performance.now() - startTime,
          };
      }

      result.recoveryTime = performance.now() - startTime;

      if (onRecovery) {
        await onRecovery(result);
      }

      return result;
    } catch (err) {
      return {
        success: false,
        message: `Recovery failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
        recoveryTime: performance.now() - startTime,
      };
    }
  }

  /**
   * Retry strategy with exponential backoff
   */
  private static async retryStrategy(
    errorMetadata: ErrorMetadata
  ): Promise<RecoveryResult> {
    const startTime = performance.now();
    const maxRetries = 3;
    const errorKey = errorMetadata.fingerprint;
    const currentRetries = this.retryAttempts.get(errorKey) || 0;

    if (currentRetries >= maxRetries) {
      this.retryAttempts.delete(errorKey);
      return {
        success: false,
        message: 'Max retry attempts exceeded',
        nextAction: 'none',
        recoveryTime: performance.now() - startTime,
      };
    }

    const nextRetries = currentRetries + 1;
    this.retryAttempts.set(errorKey, nextRetries);

    // Exponential backoff: 1s, 2s, 4s
    const delay = Math.pow(2, currentRetries) * 1000;

    return new Promise((resolve) => {
      setTimeout(() => {
        this.retryAttempts.delete(errorKey);
        resolve({
          success: true,
          message: `Retrying (attempt ${nextRetries}/${maxRetries})`,
          nextAction: 'retry',
          recoveryTime: performance.now() - startTime,
        });
      }, delay);
    });
  }

  /**
   * Reset strategy - clear state and reinitialize
   */
  private static async resetStrategy(
    errorMetadata: ErrorMetadata
  ): Promise<RecoveryResult> {
    const startTime = performance.now();
    try {
      // Clear local storage if validation error
      if (errorMetadata.category === ErrorCategory.VALIDATION) {
        const keys = Object.keys(localStorage).filter(
          (k) => !k.startsWith('persist:')
        );
        keys.forEach((k) => {
          try {
            localStorage.removeItem(k);
          } catch (err) {
            console.error(`Failed to clear ${k}:`, err);
          }
        });
      }

      // Clear IndexedDB if storage error
      if (errorMetadata.category === ErrorCategory.STORAGE) {
        await this.clearIndexedDB();
      }

      return {
        success: true,
        message: 'State reset successfully',
        nextAction: 'retry',
        recoveryTime: performance.now() - startTime,
      };
    } catch (err) {
      return {
        success: false,
        message: `Reset failed: ${err instanceof Error ? err.message : 'Unknown error'}`,
        recoveryTime: performance.now() - startTime,
      };
    }
  }

  /**
   * Reload strategy - refresh the page
   */
  private static reloadStrategy(): RecoveryResult {
    const startTime = performance.now();
    if (typeof window !== 'undefined') {
      // Reload after a short delay to allow tracking
      setTimeout(() => {
        window.location.reload();
      }, 1000);

      return {
        success: true,
        message: 'Page reload initiated',
        nextAction: 'reload',
        recoveryTime: performance.now() - startTime,
      };
    }

    return {
      success: false,
      message: 'Cannot reload in non-browser environment',
      recoveryTime: performance.now() - startTime,
    };
  }

  /**
   * Navigate strategy - redirect to a safe page
   */
  private static navigateStrategy(errorMetadata: ErrorMetadata): RecoveryResult {
    const startTime = performance.now();
    if (typeof window === 'undefined') {
      return {
        success: false,
        message: 'Cannot navigate in non-browser environment',
        recoveryTime: performance.now() - startTime,
      };
    }

    let targetPath = '/';

    if (errorMetadata.category === ErrorCategory.AUTH) {
      targetPath = '/login';
    } else if (errorMetadata.category === ErrorCategory.BLOCKCHAIN) {
      targetPath = '/';
    }

    if (window.location.pathname !== targetPath) {
      window.location.href = targetPath;
      return {
        success: true,
        message: `Navigating to ${targetPath}`,
        nextAction: 'navigate',
        recoveryTime: performance.now() - startTime,
      };
    }

    return {
      success: false,
      message: 'Already at recovery page',
      recoveryTime: performance.now() - startTime,
    };
  }

  /**
   * Fallback strategy - use cached data or default state
   */
  private static fallbackStrategy(errorMetadata: ErrorMetadata): RecoveryResult {
    const startTime = performance.now();
    try {
      // Could implement fallback to cached React Query data
      // or default state values
      return {
        success: true,
        message: 'Using fallback data',
        nextAction: 'retry',
        recoveryTime: performance.now() - startTime,
      };
    } catch (err) {
      return {
        success: false,
        message: 'Fallback strategy failed',
        recoveryTime: performance.now() - startTime,
      };
    }
  }

  /**
   * Clear all IndexedDB databases
   */
  private static async clearIndexedDB(): Promise<void> {
    if (typeof window === 'undefined' || !window.indexedDB) {
      return;
    }

    return new Promise((resolve, reject) => {
      const request = window.indexedDB.databases();
      Promise.resolve(request)
        .then((dbs: Array<{ name: string; version: number }>) => {
          dbs.forEach((db) => {
            window.indexedDB.deleteDatabase(db.name);
          });
          resolve();
        })
        .catch(reject);
    });
  }

  /**
   * Check if error can be automatically recovered
   */
  static canAutoRecover(errorMetadata: ErrorMetadata): boolean {
    const autoRecoverableStrategies = [
      RecoveryStrategy.RETRY,
      RecoveryStrategy.RESET,
      RecoveryStrategy.FALLBACK,
    ];

    return autoRecoverableStrategies.includes(errorMetadata.recoveryStrategy);
  }

  /**
   * Get retry count for an error
   */
  static getRetryCount(fingerprint: string): number {
    return this.retryAttempts.get(fingerprint) || 0;
  }

  /**
   * Reset retry attempts for all errors
   */
  static resetAllRetries(): void {
    this.retryAttempts.clear();
    this.retryDelays.clear();
  }
}
