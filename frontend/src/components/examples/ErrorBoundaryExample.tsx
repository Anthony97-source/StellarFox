'use client';

/**
 * Error Boundary Usage Examples
 * Demonstrates different ways to use the error boundary system
 */

import React, { useState } from 'react';
import { ComponentErrorBoundary } from '../errors/ComponentErrorBoundary';
import { useErrorHandler, useAsyncErrorHandler } from '../../hooks/useErrorHandler';

/**
 * Example 1: Component with error boundary and hooks
 */
export function FormWithErrorHandling(): JSX.Element {
  const [name, setName] = useState('');
  const { captureError, reportError } = useErrorHandler();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    try {
      if (!name.trim()) {
        throw new Error('Validation failed: Name is required');
      }

      // Simulate API call
      const response = await fetch('/api/submit', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      setName('');
    } catch (error) {
      captureError(error, 'api', {
        action: 'formSubmit',
        formData: { name },
      });
    }
  };

  return (
    <form onSubmit={handleSubmit} className="p-4 border rounded">
      <input
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Enter name"
        className="p-2 border rounded mr-2"
      />
      <button type="submit" className="p-2 bg-blue-500 text-white rounded">
        Submit
      </button>
    </form>
  );
}

/**
 * Example 2: Component with async error handling
 */
export function DataFetcher(): JSX.Element {
  const [data, setData] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const { handleAsync } = useAsyncErrorHandler();

  const fetchData = async () => {
    setLoading(true);
    const { data: result, error } = await handleAsync(
      async () => {
        const response = await fetch('/api/data');
        if (!response.ok) throw new Error('Failed to fetch');
        return response.json();
      },
      { action: 'fetchData' }
    );

    if (!error) {
      setData(result);
    }
    setLoading(false);
  };

  return (
    <div className="p-4 border rounded">
      <button
        onClick={fetchData}
        disabled={loading}
        className="p-2 bg-green-500 text-white rounded disabled:opacity-50"
      >
        {loading ? 'Loading...' : 'Fetch Data'}
      </button>
      {data && <pre className="mt-4 bg-gray-100 p-2">{JSON.stringify(data, null, 2)}</pre>}
    </div>
  );
}

/**
 * Example 3: Component that throws an error (for testing)
 */
function ThrowingComponent(): JSX.Element {
  const [shouldThrow, setShouldThrow] = useState(false);

  if (shouldThrow) {
    throw new Error('Intentional render error for testing error boundary');
  }

  return (
    <div className="p-4 border rounded bg-yellow-50">
      <p>This component can throw an error when you click the button below.</p>
      <button
        onClick={() => setShouldThrow(true)}
        className="mt-4 p-2 bg-red-500 text-white rounded"
      >
        Throw Error
      </button>
    </div>
  );
}

/**
 * Example 4: Component wrapped with error boundary
 */
export function WrappedThrowingComponent(): JSX.Element {
  const [key, setKey] = useState(0);

  return (
    <div>
      <ComponentErrorBoundary
        componentName="ThrowingComponent"
        fallback={(error, reset) => (
          <div className="p-4 border-l-4 border-red-500 bg-red-50 rounded">
            <p className="font-bold text-red-900">Component Error</p>
            <p className="text-sm text-red-800 mt-2">{error.message}</p>
            <button
              onClick={() => {
                setKey((k) => k + 1);
                reset();
              }}
              className="mt-4 p-2 bg-red-600 text-white rounded text-sm"
            >
              Reset Component
            </button>
          </div>
        )}
      >
        <ThrowingComponent key={key} />
      </ComponentErrorBoundary>
    </div>
  );
}

/**
 * Example 5: Transaction handler with network error recovery
 */
export function TransactionHandler(): JSX.Element {
  const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const { handleAsyncError } = useErrorHandler();

  const handleTransaction = async () => {
    setStatus('loading');

    try {
      // Simulate blockchain transaction
      const response = await fetch('/api/transaction', {
        method: 'POST',
        body: JSON.stringify({ amount: 100 }),
      });

      if (!response.ok) {
        throw new Error('Transaction failed');
      }

      const result = await response.json();
      setStatus('success');
      setMessage(`Transaction ID: ${result.id}`);
    } catch (error) {
      await handleAsyncError(error, {
        action: 'transaction',
        amount: 100,
      });

      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'Unknown error');
    }
  };

  const getStatusColor = () => {
    switch (status) {
      case 'loading':
        return 'text-blue-500';
      case 'success':
        return 'text-green-500';
      case 'error':
        return 'text-red-500';
      default:
        return 'text-gray-500';
    }
  };

  return (
    <div className="p-4 border rounded">
      <button
        onClick={handleTransaction}
        disabled={status === 'loading'}
        className="p-2 bg-purple-500 text-white rounded disabled:opacity-50"
      >
        {status === 'loading' ? 'Processing...' : 'Send Transaction'}
      </button>
      {message && (
        <p className={`mt-4 font-semibold ${getStatusColor()}`}>
          {status === 'loading' && '⏳ '}
          {status === 'success' && '✅ '}
          {status === 'error' && '❌ '}
          {message}
        </p>
      )}
    </div>
  );
}

/**
 * Example 6: Portfolio data with detailed error context
 */
export function PortfolioWithErrorContext(): JSX.Element {
  const [portfolio, setPortfolio] = useState<unknown>(null);
  const { captureError, getRecoverySuccessRate } = useErrorHandler();

  const loadPortfolio = async () => {
    try {
      const response = await fetch('/api/portfolio');
      if (!response.ok) throw new Error('Failed to load portfolio');
      const data = await response.json();
      setPortfolio(data);
    } catch (error) {
      captureError(error, 'api', {
        action: 'loadPortfolio',
        endpoint: '/api/portfolio',
        retryable: true,
      });
    }
  };

  return (
    <div className="p-4 border rounded">
      <div className="flex justify-between items-center mb-4">
        <button
          onClick={loadPortfolio}
          className="p-2 bg-indigo-500 text-white rounded"
        >
          Load Portfolio
        </button>
        <span className="text-sm text-gray-600">
          Recovery Rate: {getRecoverySuccessRate()}%
        </span>
      </div>
      {portfolio && (
        <div className="bg-gray-50 p-4 rounded">
          <pre>{JSON.stringify(portfolio, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}

/**
 * Example 7: Main demo component combining all examples
 */
export function ErrorBoundaryExamples(): JSX.Element {
  const [activeTab, setActiveTab] = useState<'form' | 'fetch' | 'error' | 'transaction' | 'portfolio'>(
    'form'
  );

  const tabs = [
    { id: 'form' as const, label: 'Form Handling', component: FormWithErrorHandling },
    { id: 'fetch' as const, label: 'Data Fetching', component: DataFetcher },
    { id: 'error' as const, label: 'Error Boundary', component: WrappedThrowingComponent },
    { id: 'transaction' as const, label: 'Transaction', component: TransactionHandler },
    { id: 'portfolio' as const, label: 'Portfolio', component: PortfolioWithErrorContext },
  ];

  const ActiveComponent = tabs.find((t) => t.id === activeTab)?.component || FormWithErrorHandling;

  return (
    <div className="max-w-2xl mx-auto p-6">
      <h1 className="text-3xl font-bold mb-6">Error Boundary Examples</h1>

      <div className="flex gap-2 mb-6 border-b">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`py-2 px-4 font-semibold border-b-2 transition-colors ${
              activeTab === tab.id
                ? 'border-blue-500 text-blue-600'
                : 'border-transparent text-gray-600 hover:text-gray-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="bg-white border rounded-lg p-6">
        <ActiveComponent />
      </div>

      <div className="mt-6 p-4 bg-blue-50 rounded-lg text-sm text-blue-800">
        <p>
          <strong>Tip:</strong> Open the browser DevTools console to see error logging in action.
          Check the Error Dashboard for real-time error tracking.
        </p>
      </div>
    </div>
  );
}
