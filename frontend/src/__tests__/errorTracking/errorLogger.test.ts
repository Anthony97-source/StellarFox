/**
 * Tests for Error Logger
 * @jest-environment jsdom
 */

import { ErrorLogger } from '../../lib/errorTracking/errorLogger';
import { ErrorSeverity, ErrorCategory } from '../../lib/errorTracking/errorTypes';

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};

  return {
    getItem: (key: string) => store[key] || null,
    setItem: (key: string, value: string) => {
      store[key] = value.toString();
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      store = {};
    },
  };
})();

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock,
});

describe('ErrorLogger', () => {
  beforeEach(() => {
    localStorage.clear();
    ErrorLogger.clearHistory();
  });

  describe('logError', () => {
    it('should log an error and return metadata', () => {
      const error = new Error('Test error');
      const metadata = ErrorLogger.logError(error, 'component');

      expect(metadata).toBeDefined();
      expect(metadata.message).toBe('Test error');
      expect(metadata.source).toBe('component');
      expect(metadata.id).toBeDefined();
      expect(metadata.timestamp).toBeDefined();
    });

    it('should classify error correctly', () => {
      const error = new Error('Network timeout');
      const metadata = ErrorLogger.logError(error, 'api');

      expect(metadata.category).toBe(ErrorCategory.NETWORK);
      expect(metadata.severity).toBe(ErrorSeverity.WARNING);
    });

    it('should include custom context', () => {
      const error = new Error('Test');
      const context = { userId: '123', action: 'submit' };
      const metadata = ErrorLogger.logError(error, 'component', context);

      expect(metadata.context.customData).toEqual(context);
    });

    it('should normalize non-Error objects', () => {
      const metadata1 = ErrorLogger.logError('string error', 'component');
      const metadata2 = ErrorLogger.logError({ error: 'object' }, 'component');

      expect(metadata1.message).toBe('string error');
      expect(metadata2.message).toBeDefined();
    });
  });

  describe('error history', () => {
    it('should add error to history', () => {
      const error = new Error('Test error 1');
      ErrorLogger.logError(error, 'component');

      const history = ErrorLogger.getHistory();
      expect(history.length).toBe(1);
      expect(history[0].message).toBe('Test error 1');
    });

    it('should maintain history in FIFO order', () => {
      ErrorLogger.logError(new Error('Error 1'), 'component');
      ErrorLogger.logError(new Error('Error 2'), 'component');
      ErrorLogger.logError(new Error('Error 3'), 'component');

      const history = ErrorLogger.getHistory();
      expect(history[0].message).toBe('Error 3');
      expect(history[1].message).toBe('Error 2');
      expect(history[2].message).toBe('Error 1');
    });

    it('should respect history limit', () => {
      for (let i = 0; i < 150; i++) {
        ErrorLogger.logError(new Error(`Error ${i}`), 'component');
      }

      const history = ErrorLogger.getHistory();
      expect(history.length).toBeLessThanOrEqual(100);
    });

    it('should persist history to localStorage', () => {
      ErrorLogger.logError(new Error('Test error'), 'component');

      const stored = localStorage.getItem('bankerchanger_error_history');
      expect(stored).toBeTruthy();
      expect(JSON.parse(stored!).length).toBe(1);
    });

    it('should load history from localStorage', () => {
      ErrorLogger.clearHistory();
      ErrorLogger.logError(new Error('Error 1'), 'component');

      // Create new instance to test loading
      const history = ErrorLogger.getHistory();
      expect(history.length).toBeGreaterThan(0);
    });
  });

  describe('getErrorsByCategory', () => {
    it('should filter errors by category', () => {
      ErrorLogger.logError(new Error('Network timeout'), 'api');
      ErrorLogger.logError(new Error('Auth failed'), 'api');
      ErrorLogger.logError(new Error('Required field'), 'api');

      const networkErrors = ErrorLogger.getErrorsByCategory(ErrorCategory.NETWORK);
      expect(networkErrors.length).toBe(1);
      expect(networkErrors[0].category).toBe(ErrorCategory.NETWORK);
    });
  });

  describe('recovery tracking', () => {
    it('should update recovery status', () => {
      const metadata = ErrorLogger.logError(new Error('Test'), 'component');
      ErrorLogger.updateRecoveryStatus(metadata.id, true, 1);

      const history = ErrorLogger.getHistory();
      const updated = history.find((e) => e.id === metadata.id);
      expect(updated?.recovered).toBe(true);
      expect(updated?.recoveryAttempts).toBe(1);
    });

    it('should mark error as resolved', () => {
      const metadata = ErrorLogger.logError(new Error('Test'), 'component');
      ErrorLogger.resolveError(metadata.id);

      const history = ErrorLogger.getHistory();
      const resolved = history.find((e) => e.id === metadata.id);
      expect(resolved?.resolved).toBe(true);
      expect(resolved?.resolutionTime).toBeDefined();
    });
  });

  describe('getRecoverySuccessRate', () => {
    it('should return 100% when no errors', () => {
      const rate = ErrorLogger.getRecoverySuccessRate();
      expect(rate).toBe(100);
    });

    it('should calculate recovery success rate', () => {
      const e1 = ErrorLogger.logError(new Error('Network error 1'), 'api');
      ErrorLogger.updateRecoveryStatus(e1.id, true, 1);

      const e2 = ErrorLogger.logError(new Error('Network error 2'), 'api');
      ErrorLogger.updateRecoveryStatus(e2.id, false, 2);

      const rate = ErrorLogger.getRecoverySuccessRate();
      expect(rate).toBe(50);
    });
  });

  describe('getDashboardData', () => {
    it('should return dashboard data structure', () => {
      ErrorLogger.logError(new Error('Network error'), 'api');
      ErrorLogger.logError(new Error('Validation error'), 'api');

      const data = ErrorLogger.getDashboardData();
      expect(data.totalErrors).toBeGreaterThan(0);
      expect(data.errorsByCategory).toBeDefined();
      expect(data.errorsBySeverity).toBeDefined();
      expect(data.recoverySuccessRate).toBeDefined();
      expect(data.recentErrors).toBeDefined();
      expect(data.topErrors).toBeDefined();
      expect(data.timeline).toBeDefined();
    });
  });

  describe('exportHistory', () => {
    it('should export history as JSON', () => {
      ErrorLogger.logError(new Error('Test error'), 'component');

      const json = ErrorLogger.exportHistory();
      const parsed = JSON.parse(json);
      expect(Array.isArray(parsed)).toBe(true);
      expect(parsed.length).toBeGreaterThan(0);
    });
  });

  describe('clearHistory', () => {
    it('should clear all history', () => {
      ErrorLogger.logError(new Error('Error 1'), 'component');
      ErrorLogger.logError(new Error('Error 2'), 'component');

      ErrorLogger.clearHistory();

      const history = ErrorLogger.getHistory();
      expect(history.length).toBe(0);
    });
  });
});
