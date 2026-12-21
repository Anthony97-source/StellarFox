'use client';

import { useCallback, useState, type ReactElement } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { MarketCard } from '../components/market/MarketCard';
import { MarketCardSkeleton } from '../components/market/MarketCardSkeleton';
import { MarketFilters } from '../components/market/MarketFilters';
import { StatsBanner } from '../components/ui/StatsBanner';
import { useDashboardShortcuts } from '../hooks/useDashboardShortcuts';
import { useMarkets } from '../hooks/useMarkets';
import { fetchAllMarkets, downloadMarketData } from '../utils/marketExport';
import type { MarketFilters as MarketFilterValues } from '../services/api';
import { MARKET_CATEGORY_FILTERS } from '../services/api';

const PAGE_SIZE = 12;

const VALID_STATUSES = ['open', 'locked', 'resolved', 'cancelled', 'disputed'] as const;
const VALID_SORTS = ['date_asc', 'date_desc', 'pool_desc'] as const;

function validStatus(value: string | null): MarketFilterValues['status'] {
  return value && VALID_STATUSES.includes(value as (typeof VALID_STATUSES)[number])
    ? value
    : undefined;
}

function validCategory(value: string | null): MarketFilterValues['category'] {
  return value &&
    MARKET_CATEGORY_FILTERS.includes(value as (typeof MARKET_CATEGORY_FILTERS)[number])
    ? (value as MarketFilterValues['category'])
    : undefined;
}

function validSort(value: string | null): NonNullable<MarketFilterValues['sort']> {
  return value && VALID_SORTS.includes(value as (typeof VALID_SORTS)[number])
    ? (value as NonNullable<MarketFilterValues['sort']>)
    : 'date_desc';
}

export default function HomePage(): ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [helpOpen, setHelpOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const pageValue = Number(searchParams.get('page') ?? '1');
  const page = Number.isInteger(pageValue) && pageValue > 0 ? pageValue : 1;
  const filters: MarketFilterValues = {
    status: validStatus(searchParams.get('status')),
    category: validCategory(searchParams.get('category')),
    weight_class: searchParams.get('weight_class') || undefined,
    search: searchParams.get('search') || undefined,
    fighter: searchParams.get('fighter') || undefined,
    dateFrom: searchParams.get('dateFrom') || undefined,
    dateTo: searchParams.get('dateTo') || undefined,
    sort: validSort(searchParams.get('sort')),
  };
  const { markets, total, isLoading, error } = useMarkets(filters, { page, limit: PAGE_SIZE });
  const totalPages = Math.ceil(total / PAGE_SIZE);

  const openHelp = useCallback(() => setHelpOpen(true), []);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  useDashboardShortcuts({ onHelp: openHelp, onCloseHelp: closeHelp });

  const setPage = (nextPage: number) => {
    const params = new URLSearchParams(searchParams.toString());
    if (nextPage <= 1) params.delete('page');
    else params.set('page', String(nextPage));
    router.replace(`?${params.toString()}`);
  };

  const handleExport = async (format: 'csv' | 'json') => {
    setExporting(true);
    setExportError(null);
    try {
      const allMarkets = await fetchAllMarkets(filters);
      downloadMarketData(allMarkets, format);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Unable to export markets.');
    } finally {
      setExporting(false);
    }
  };

  const showSkeleton = isLoading && markets.length === 0;

  return (
    <main className="mx-auto w-full max-w-6xl space-y-6 px-4 py-5 sm:px-6 sm:py-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-white">BANKERCHANGER</h1>
          <p className="mt-1 text-sm text-gray-400">
            Decentralized combat sports prediction markets on Stellar
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            disabled={exporting}
            className="rounded bg-gray-800 px-3 py-2 text-sm text-white hover:bg-gray-700 disabled:opacity-50"
          >
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
          <button
            type="button"
            onClick={() => void handleExport('json')}
            disabled={exporting}
            className="rounded bg-gray-800 px-3 py-2 text-sm text-white hover:bg-gray-700 disabled:opacity-50"
          >
            Export JSON
          </button>
          <button
            type="button"
            onClick={openHelp}
            aria-label="Show keyboard shortcuts"
            className="rounded bg-gray-800 px-3 py-2 text-sm text-white hover:bg-gray-700"
          >
            Shortcuts (?)
          </button>
        </div>
      </div>

      <StatsBanner />

      <section className="space-y-4" aria-labelledby="markets-heading">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-xs font-semibold uppercase text-gray-500">Market board</p>
            <h2 id="markets-heading" className="text-xl font-bold text-white">
              {filters.status
                ? `${filters.status[0].toUpperCase()}${filters.status.slice(1)} markets`
                : 'All markets'}
            </h2>
          </div>
          <p className="text-sm text-gray-400">{total.toLocaleString()} markets</p>
        </div>

        <MarketFilters />

        {exportError && (
          <p role="alert" className="text-sm text-red-400">
            Export failed: {exportError}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-lg bg-red-900/20 px-4 py-2 text-sm text-red-400">
            Failed to load markets: {error.message}
          </p>
        )}

        {showSkeleton ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: PAGE_SIZE }).map((_, index) => (
              <MarketCardSkeleton key={index} />
            ))}
          </div>
        ) : markets.length === 0 ? (
          <p className="py-16 text-center text-gray-500">
            No markets found. Try changing your filters.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {markets.map((market) => (
              <MarketCard key={market.market_id} market={market} />
            ))}
          </div>
        )}

        {totalPages > 1 && (
          <div className="flex items-center justify-center gap-4 pt-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
              className="rounded-lg bg-gray-800 px-4 py-2 text-sm text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Previous
            </button>
            <span className="text-sm text-gray-400">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage(page + 1)}
              className="rounded-lg bg-gray-800 px-4 py-2 text-sm text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </section>

      {helpOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeHelp();
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcuts-title"
            className="w-full max-w-sm rounded-lg border border-gray-700 bg-gray-900 p-6 text-white shadow-2xl"
          >
            <div className="mb-5 flex items-center justify-between gap-4">
              <h2 id="shortcuts-title" className="text-lg font-bold">
                Keyboard shortcuts
              </h2>
              <button
                type="button"
                onClick={closeHelp}
                aria-label="Close shortcuts"
                className="rounded px-2 py-1 text-gray-400 hover:bg-gray-800 hover:text-white"
              >
                Close
              </button>
            </div>
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between gap-6">
                <dt className="text-gray-300">Focus search</dt>
                <dd>
                  <kbd>/</kbd>
                </dd>
              </div>
              <div className="flex justify-between gap-6">
                <dt className="text-gray-300">Focus status filters</dt>
                <dd>
                  <kbd>F</kbd>
                </dd>
              </div>
              <div className="flex justify-between gap-6">
                <dt className="text-gray-300">Show shortcuts</dt>
                <dd>
                  <kbd>?</kbd>
                </dd>
              </div>
              <div className="flex justify-between gap-6">
                <dt className="text-gray-300">Close dialog</dt>
                <dd>
                  <kbd>Esc</kbd>
                </dd>
              </div>
            </dl>
          </section>
        </div>
      )}
    </main>
  );
}
