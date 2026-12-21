'use client';

/**
 * Global Error Boundary
 * Catches render errors at any level and provides recovery UI
 */

import React, { ReactNode, ErrorInfo } from 'react';
import { ErrorLogger } from '../../lib/errorTracking/errorLogger';
import { RecoveryManager } from '../../lib/errorTracking/recoveryStrategies';
import { ErrorMetadata, RecoveryStrategy } from '../../lib/errorTracking/errorTypes';
import { ErrorFallbackUI } from './ErrorFallbackUI';

interface Props {
  children: ReactNode;
  level?: 'global' | 'route' | 'component';
  fallback?: (error: Error, reset: () => void) => ReactNode;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  isolate?: boolean; // If true, error doesn't propagate to parent boundary
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorMetadata: ErrorMetadata | null;
  recovering: boolean;
  recovered: boolean;
  recoveryAttempts: number;
}

export class ErrorBoundary extends React.Component<Props, State> {
  private resetTimeout: NodeJS.Timeout | null = null;
  private recoveryTimeout: NodeJS.Timeout | null = null;

  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorMetadata: null,
      recovering: false,
      recovered: false,
      recoveryAttempts: 0,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      error,
    };
  }

  async componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    const { level = 'component', onError } = this.props;

    // Initialize error logger if needed
    ErrorLogger.initialize();

    // Log the error
    const errorMetadata = ErrorLogger.logError(error, level, {
      componentStack: errorInfo.componentStack,
    });

    this.setState({
      errorMetadata,
    });

    // Call custom error handler if provided
    if (onError) {
      onError(error, errorInfo);
    }

    // Auto-attempt recovery if applicable
    await this.attemptRecovery(errorMetadata);
  }

  /**
   * Attempt automatic recovery
   */
  private async attemptRecovery(errorMetadata: ErrorMetadata): Promise<void> {
    if (!RecoveryManager.canAutoRecover(errorMetadata)) {
      return;
    }

    this.setState({ recovering: true });

    try {
      const result = await RecoveryManager.executeRecovery(
        errorMetadata,
        async (recoveryResult) => {
          if (recoveryResult.success) {
            this.setState((prevState) => ({
              recoveryAttempts: prevState.recoveryAttempts + 1,
            }));

            // Auto-reset for certain strategies
            if (
              recoveryResult.nextAction === 'retry' ||
              recoveryResult.nextAction === 'navigate'
            ) {
              this.scheduleReset();
            }
          }
        }
      );

      if (result.success) {
        // Update error metadata with recovery info
        ErrorLogger.updateRecoveryStatus(
          errorMetadata.id,
          true,
          this.state.recoveryAttempts + 1
        );

        this.setState({
          recovering: false,
          recovered: true,
        });
      } else {
        this.setState({ recovering: false });
      }
    } catch (err) {
      console.error('Recovery failed:', err);
      this.setState({ recovering: false });
    }
  }

  /**
   * Schedule automatic reset
   */
  private scheduleReset(): void {
    if (this.resetTimeout) clearTimeout(this.resetTimeout);

    this.resetTimeout = setTimeout(() => {
      this.reset();
    }, 3000);
  }

  /**
   * Manual reset
   */
  reset = (): void => {
    if (this.resetTimeout) clearTimeout(this.resetTimeout);
    if (this.recoveryTimeout) clearTimeout(this.recoveryTimeout);

    const { errorMetadata } = this.state;
    if (errorMetadata) {
      ErrorLogger.resolveError(errorMetadata.id);
    }

    this.setState({
      hasError: false,
      error: null,
      errorMetadata: null,
      recovering: false,
      recovered: false,
      recoveryAttempts: 0,
    });
  };

  /**
   * Force reload
   */
  forceReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  componentWillUnmount(): void {
    if (this.resetTimeout) clearTimeout(this.resetTimeout);
    if (this.recoveryTimeout) clearTimeout(this.recoveryTimeout);
  }

  render(): ReactNode {
    const { hasError, error, recovering, recovered } = this.state;
    const { children, fallback, level = 'component' } = this.props;

    if (!hasError) {
      return children;
    }

    if (fallback && error) {
      return fallback(error, this.reset);
    }

    return (
      <ErrorFallbackUI
        error={error}
        level={level}
        recovering={recovering}
        recovered={recovered}
        onReset={this.reset}
        onReload={this.forceReload}
      />
    );
  }
}
