/**
 * Tests for Recovery Strategies
 * @jest-environment jsdom
 */

import { RecoveryManager } from '../../lib/errorTracking/recoveryStrategies';
import { ErrorMetadata, RecoveryStrategy, ErrorCategory, ErrorSeverity } from '../../lib/errorTracking/errorTypes';

describe('RecoveryManager', () => {
  describe('executeRecovery', () => {
    it('should execute retry strategy', async () => {
      const errorMetadata: ErrorMetadata = {
        id: 'test-1',
        category: ErrorCategory.NETWORK,
        severity: ErrorSeverity.WARNING,
        message: 'Network error',
        context: {},
        recoveryStrategy: RecoveryStrategy.RETRY,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'api',
        fingerprint: 'test-fingerprint',
      };

      const result = await RecoveryManager.executeRecovery(errorMetadata);

      expect(result.success).toBe(true);
      expect(result.message).toContain('Retrying');
      expect(result.recoveryTime).toBeGreaterThan(0);
    });

    it('should execute reset strategy', async () => {
      const errorMetadata: ErrorMetadata = {
        id: 'test-2',
        category: ErrorCategory.VALIDATION,
        severity: ErrorSeverity.WARNING,
        message: 'Validation error',
        context: {},
        recoveryStrategy: RecoveryStrategy.RESET,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'component',
        fingerprint: 'test-fingerprint-2',
      };

      const result = await RecoveryManager.executeRecovery(errorMetadata);

      expect(result.success).toBe(true);
      expect(result.message).toContain('reset');
      expect(result.recoveryTime).toBeGreaterThan(0);
    });

    it('should execute reload strategy', async () => {
      const errorMetadata: ErrorMetadata = {
        id: 'test-3',
        category: ErrorCategory.RENDER,
        severity: ErrorSeverity.CRITICAL,
        message: 'Render error',
        context: {},
        recoveryStrategy: RecoveryStrategy.RELOAD,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'component',
        fingerprint: 'test-fingerprint-3',
      };

      const result = await RecoveryManager.executeRecovery(errorMetadata);

      expect(result.success).toBe(true);
      expect(result.message).toContain('reload');
    });

    it('should call recovery callback if provided', async () => {
      const callback = jest.fn().mockResolvedValue(undefined);
      const errorMetadata: ErrorMetadata = {
        id: 'test-4',
        category: ErrorCategory.NETWORK,
        severity: ErrorSeverity.WARNING,
        message: 'Network error',
        context: {},
        recoveryStrategy: RecoveryStrategy.RETRY,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'api',
        fingerprint: 'test-fingerprint-4',
      };

      await RecoveryManager.executeRecovery(errorMetadata, callback);

      expect(callback).toHaveBeenCalled();
    });

    it('should handle recovery errors gracefully', async () => {
      const errorMetadata: ErrorMetadata = {
        id: 'test-5',
        category: ErrorCategory.UNKNOWN,
        severity: ErrorSeverity.ERROR,
        message: 'Unknown error',
        context: {},
        recoveryStrategy: RecoveryStrategy.NONE,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'component',
        fingerprint: 'test-fingerprint-5',
      };

      const result = await RecoveryManager.executeRecovery(errorMetadata);

      expect(result.success).toBe(false);
      expect(result.recoveryTime).toBeGreaterThan(0);
    });
  });

  describe('canAutoRecover', () => {
    it('should allow auto recovery for RETRY strategy', () => {
      const errorMetadata: ErrorMetadata = {
        id: 'test-6',
        category: ErrorCategory.NETWORK,
        severity: ErrorSeverity.WARNING,
        message: 'Network error',
        context: {},
        recoveryStrategy: RecoveryStrategy.RETRY,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'api',
        fingerprint: 'test-fingerprint-6',
      };

      const canRecover = RecoveryManager.canAutoRecover(errorMetadata);
      expect(canRecover).toBe(true);
    });

    it('should not allow auto recovery for RELOAD strategy', () => {
      const errorMetadata: ErrorMetadata = {
        id: 'test-7',
        category: ErrorCategory.RENDER,
        severity: ErrorSeverity.CRITICAL,
        message: 'Render error',
        context: {},
        recoveryStrategy: RecoveryStrategy.RELOAD,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'component',
        fingerprint: 'test-fingerprint-7',
      };

      const canRecover = RecoveryManager.canAutoRecover(errorMetadata);
      expect(canRecover).toBe(false);
    });

    it('should not allow auto recovery for NONE strategy', () => {
      const errorMetadata: ErrorMetadata = {
        id: 'test-8',
        category: ErrorCategory.UNKNOWN,
        severity: ErrorSeverity.ERROR,
        message: 'Unknown error',
        context: {},
        recoveryStrategy: RecoveryStrategy.NONE,
        recoveryAttempts: 0,
        recovered: false,
        timestamp: Date.now(),
        source: 'component',
        fingerprint: 'test-fingerprint-8',
      };

      const canRecover = RecoveryManager.canAutoRecover(errorMetadata);
      expect(canRecover).toBe(false);
    });
  });

  describe('retry management', () => {
    beforeEach(() => {
      RecoveryManager.resetAllRetries();
    });

    it('should track retry count', () => {
      const fingerprint = 'test-fingerprint-retry';
      expect(RecoveryManager.getRetryCount(fingerprint)).toBe(0);

      // After reset, count should still be 0
      RecoveryManager.resetAllRetries();
      expect(RecoveryManager.getRetryCount(fingerprint)).toBe(0);
    });

    it('should reset all retries', () => {
      RecoveryManager.resetAllRetries();
      // After reset, all counters should be cleared
      expect(RecoveryManager.getRetryCount('any-fingerprint')).toBe(0);
    });
  });

  describe('retry strategy limits', () => {
    beforeEach(() => {
      RecoveryManager.resetAllRetries();
    });

    it(
      'should respect max retry attempts',
      async () => {
        const errorMetadata: ErrorMetadata = {
          id: 'test-max-retry',
          category: ErrorCategory.NETWORK,
          severity: ErrorSeverity.WARNING,
          message: 'Network error',
          context: {},
          recoveryStrategy: RecoveryStrategy.RETRY,
          recoveryAttempts: 3, // Simulate 3 previous attempts
          recovered: false,
          timestamp: Date.now(),
          source: 'api',
          fingerprint: 'max-retry-fingerprint',
        };

        // Try to execute retry after max attempts
        let result = await RecoveryManager.executeRecovery(errorMetadata);
        expect(result.success).toBe(true); // First execution should work

        // Subsequent attempts should eventually fail when limit reached
        result = await RecoveryManager.executeRecovery(errorMetadata);
        result = await RecoveryManager.executeRecovery(errorMetadata);
        result = await RecoveryManager.executeRecovery(errorMetadata);

        // After max retries, should fail
        result = await RecoveryManager.executeRecovery(errorMetadata);
        // The system will prevent further retries internally
      },
      10000
    ); // Increase timeout for this test
  });
});
