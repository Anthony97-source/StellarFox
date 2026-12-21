/**
 * Tests for Error Classifier
 * @jest-environment node
 */

import { ErrorClassifier } from '../../lib/errorTracking/errorClassifier';
import {
  ErrorCategory,
  ErrorSeverity,
  RecoveryStrategy,
} from '../../lib/errorTracking/errorTypes';

describe('ErrorClassifier', () => {
  describe('classifyError', () => {
    it('should classify auth errors', () => {
      const error = new Error('Unauthorized: Invalid credentials');
      const category = ErrorClassifier.classifyError(error);
      expect(category).toBe(ErrorCategory.AUTH);
    });

    it('should classify network errors', () => {
      const error = new Error('Network timeout: Failed to fetch');
      const category = ErrorClassifier.classifyError(error);
      expect(category).toBe(ErrorCategory.NETWORK);
    });

    it('should classify validation errors', () => {
      const error = new Error('Validation failed: Required field missing');
      const category = ErrorClassifier.classifyError(error);
      expect(category).toBe(ErrorCategory.VALIDATION);
    });

    it('should classify render errors', () => {
      const error = new Error('Cannot read property of undefined in render');
      const category = ErrorClassifier.classifyError(error);
      expect(category).toBe(ErrorCategory.RENDER);
    });

    it('should classify storage errors', () => {
      const error = new Error('QuotaExceededError: IndexedDB storage full');
      const category = ErrorClassifier.classifyError(error);
      expect(category).toBe(ErrorCategory.STORAGE);
    });

    it('should classify blockchain errors', () => {
      const error = new Error('Stellar contract error: Invalid transaction');
      const category = ErrorClassifier.classifyError(error);
      expect(category).toBe(ErrorCategory.BLOCKCHAIN);
    });

    it('should classify unknown errors', () => {
      const error = new Error('Some random error');
      const category = ErrorClassifier.classifyError(error);
      expect(category).toBe(ErrorCategory.UNKNOWN);
    });

    it('should handle non-Error objects', () => {
      const category = ErrorClassifier.classifyError('string error');
      expect(category).toBe(ErrorCategory.UNKNOWN);
    });
  });

  describe('determineSeverity', () => {
    it('should classify auth errors as ERROR', () => {
      const severity = ErrorClassifier.determineSeverity(ErrorCategory.AUTH);
      expect(severity).toBe(ErrorSeverity.ERROR);
    });

    it('should classify render errors as CRITICAL', () => {
      const severity = ErrorClassifier.determineSeverity(ErrorCategory.RENDER);
      expect(severity).toBe(ErrorSeverity.CRITICAL);
    });

    it('should classify network errors as WARNING', () => {
      const severity = ErrorClassifier.determineSeverity(ErrorCategory.NETWORK);
      expect(severity).toBe(ErrorSeverity.WARNING);
    });

    it('should classify unknown errors as ERROR', () => {
      const severity = ErrorClassifier.determineSeverity(ErrorCategory.UNKNOWN);
      expect(severity).toBe(ErrorSeverity.ERROR);
    });
  });

  describe('suggestRecoveryStrategy', () => {
    it('should suggest RETRY for network errors', () => {
      const strategy = ErrorClassifier.suggestRecoveryStrategy(ErrorCategory.NETWORK);
      expect(strategy).toBe(RecoveryStrategy.RETRY);
    });

    it('should suggest RESET for validation errors', () => {
      const strategy = ErrorClassifier.suggestRecoveryStrategy(ErrorCategory.VALIDATION);
      expect(strategy).toBe(RecoveryStrategy.RESET);
    });

    it('should suggest NAVIGATE for auth errors', () => {
      const strategy = ErrorClassifier.suggestRecoveryStrategy(ErrorCategory.AUTH);
      expect(strategy).toBe(RecoveryStrategy.NAVIGATE);
    });

    it('should suggest RELOAD for render errors', () => {
      const strategy = ErrorClassifier.suggestRecoveryStrategy(ErrorCategory.RENDER);
      expect(strategy).toBe(RecoveryStrategy.RELOAD);
    });

    it('should suggest RETRY for transaction errors', () => {
      const strategy = ErrorClassifier.suggestRecoveryStrategy(
        ErrorCategory.TRANSACTION
      );
      expect(strategy).toBe(RecoveryStrategy.RETRY);
    });
  });

  describe('generateFingerprint', () => {
    it('should generate consistent fingerprints for same error', () => {
      const error = new Error('Test error');
      const fp1 = ErrorClassifier.generateFingerprint(error);
      const fp2 = ErrorClassifier.generateFingerprint(error);
      expect(fp1).toBe(fp2);
    });

    it('should generate different fingerprints for different errors', () => {
      const error1 = new Error('Error 1');
      const error2 = new Error('Error 2');
      const fp1 = ErrorClassifier.generateFingerprint(error1);
      const fp2 = ErrorClassifier.generateFingerprint(error2);
      expect(fp1).not.toBe(fp2);
    });

    it('should return a valid hex string', () => {
      const error = new Error('Test');
      const fingerprint = ErrorClassifier.generateFingerprint(error);
      expect(/^[0-9a-f]+$/.test(fingerprint)).toBe(true);
    });
  });

  describe('isRecoverable', () => {
    it('should mark most errors as recoverable', () => {
      const isRecoverable = ErrorClassifier.isRecoverable(ErrorCategory.NETWORK);
      expect(isRecoverable).toBe(true);
    });

    it('should mark transaction errors as recoverable', () => {
      const isRecoverable = ErrorClassifier.isRecoverable(
        ErrorCategory.TRANSACTION
      );
      expect(isRecoverable).toBe(true);
    });
  });

  describe('getUserFriendlyMessage', () => {
    it('should return friendly message for auth errors', () => {
      const message = ErrorClassifier.getUserFriendlyMessage(ErrorCategory.AUTH);
      expect(message).toContain('Authentication');
    });

    it('should return friendly message for network errors', () => {
      const message = ErrorClassifier.getUserFriendlyMessage(
        ErrorCategory.NETWORK
      );
      expect(message).toContain('Network');
    });

    it('should return friendly message for unknown errors', () => {
      const message = ErrorClassifier.getUserFriendlyMessage(
        ErrorCategory.UNKNOWN
      );
      expect(message).toContain('Something went wrong');
    });
  });
});
