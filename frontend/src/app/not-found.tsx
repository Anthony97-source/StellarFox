'use client';

/**
 * Next.js 404 Error Page
 */

import Link from 'next/link';

export default function NotFound(): JSX.Element {
  return (
    <div className="flex items-center justify-center min-h-screen bg-gray-50 dark:bg-gray-950">
      <div className="max-w-md w-full mx-4 p-8 rounded-lg border-2 border-gray-200 dark:border-gray-800 text-gray-900 dark:text-white">
        <div className="text-center mb-6">
          <div className="text-5xl mb-4">🔍</div>
          <h1 className="text-2xl font-bold mb-2">Page Not Found</h1>
        </div>

        <div className="mb-6">
          <p className="text-sm mb-4">
            The page you're looking for doesn't exist or has been moved.
          </p>
        </div>

        <div className="space-y-3">
          <Link
            href="/"
            className="w-full py-2 px-4 rounded font-semibold transition-all bg-amber-600 hover:bg-amber-700 dark:bg-amber-600 dark:hover:bg-amber-700 text-white block text-center"
          >
            Go Home
          </Link>

          <Link
            href="/portfolio"
            className="w-full py-2 px-4 rounded font-semibold transition-all border-2 border-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950 dark:border-amber-600 text-amber-600 dark:text-amber-400 block text-center"
          >
            View Portfolio
          </Link>
        </div>

        <div className="mt-6 pt-4 border-t border-gray-200 dark:border-gray-800 text-xs opacity-60 text-center">
          <p>Error Code: 404</p>
        </div>
      </div>
    </div>
  );
}
