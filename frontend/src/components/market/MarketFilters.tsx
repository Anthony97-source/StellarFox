'use client';

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { MarketSearchAutocomplete } from './MarketSearchAutocomplete';
import {
  readSavedMarketSearches,
  writeSavedMarketSearches,
  type MarketFilterKey,
  type SavedMarketSearch,
  type SavedMarketSearchFilters,
} from './savedMarketSearches';

const FILTER_KEYS: MarketFilterKey[] = [
  'search',
  'fighter',
  'status',
  'category',
  'weight_class',
  'dateFrom',
  'dateTo',
  'sort',
];

const WEIGHT_CLASSES = [
  'Heavyweight',
  'Light Heavyweight',
  'Super Middleweight',
  'Middleweight',
  'Super Welterweight',
  'Welterweight',
  'Super Lightweight',
  'Lightweight',
  'Super Featherweight',
  'Featherweight',
  'Super Bantamweight',
  'Bantamweight',
  'Super Flyweight',
  'Flyweight',
  'Minimumweight',
] as const;

const CATEGORIES = [
  { value: 'BOXING', label: 'Boxing' },
  { value: 'MMA', label: 'MMA' },
  { value: 'KICKBOXING', label: 'Kickboxing' },
  { value: 'OTHER', label: 'Other' },
  { value: 'COMBAT_SPORTS', label: 'Combat Sports' },
] as const;

const STATUSES = [
  { label: 'All', value: '' },
  { label: 'Open', value: 'open' },
  { label: 'Locked', value: 'locked' },
  { label: 'Resolved', value: 'resolved' },
  { label: 'Cancelled', value: 'cancelled' },
  { label: 'Disputed', value: 'disputed' },
] as const;

const SORT_OPTIONS = [
  { label: 'Newest', value: 'date_desc' },
  { label: 'Ending soon', value: 'date_asc' },
  { label: 'Biggest pool', value: 'pool_desc' },
] as const;

function readCurrentFilters(params: URLSearchParams): SavedMarketSearchFilters {
  const filters: SavedMarketSearchFilters = {};
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  return filters;
}

export function MarketFilters(): ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const paramsString = searchParams.toString();
  const currentFilters = readCurrentFilters(new URLSearchParams(paramsString));
  const status = currentFilters.status ?? '';
  const sort = currentFilters.sort ?? 'date_desc';
  const search = currentFilters.search ?? '';
  const [savedSearches, setSavedSearches] = useState<SavedMarketSearch[]>([]);
  const [searchName, setSearchName] = useState('');
  const [selectedSearchId, setSelectedSearchId] = useState('');
  const [storageError, setStorageError] = useState<string | null>(null);
  const statusTabsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      setSavedSearches(readSavedMarketSearches());
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : 'Unable to load saved searches.');
    }
  }, []);

  const updateQuery = useCallback(
    (updates: Partial<Record<MarketFilterKey, string | null>>) => {
      const params = new URLSearchParams(paramsString);
      for (const [key, value] of Object.entries(updates)) {
        if (!value) params.delete(key);
        else params.set(key, value);
      }
      params.delete('page');
      router.replace(`?${params.toString()}`);
    },
    [paramsString, router],
  );

  const applySearch = (savedSearch: SavedMarketSearch) => {
    const params = new URLSearchParams(paramsString);
    for (const key of FILTER_KEYS) params.delete(key);
    for (const [key, value] of Object.entries(savedSearch.filters)) {
      if (value) params.set(key, value);
    }
    params.delete('page');
    router.replace(`?${params.toString()}`);
  };

  const saveCurrentSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = searchName.trim();
    if (!name) return;
    if (savedSearches.some((saved) => saved.name.toLowerCase() === name.toLowerCase())) {
      setStorageError('A saved search with that name already exists.');
      return;
    }

    const next = [
      ...savedSearches,
      { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name, filters: currentFilters },
    ];
    try {
      writeSavedMarketSearches(next);
      setSavedSearches(next);
      setSearchName('');
      setStorageError(null);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : 'Unable to save this search.');
    }
  };

  const deleteSelectedSearch = () => {
    const next = savedSearches.filter((saved) => saved.id !== selectedSearchId);
    try {
      writeSavedMarketSearches(next);
      setSavedSearches(next);
      setSelectedSearchId('');
      setStorageError(null);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : 'Unable to delete this search.');
    }
  };

  const handleStatusKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(
      statusTabsRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [],
    );
    const currentIndex = tabs.findIndex((tab) => tab === document.activeElement);
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      tabs[(currentIndex + direction + tabs.length) % tabs.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      tabs[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      tabs[tabs.length - 1]?.focus();
    }
  };

  return (
    <section aria-label="Market search and filters" className="space-y-3">
      <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MarketSearchAutocomplete
          value={search}
          onCommit={(value) => updateQuery({ search: value })}
          placeholder="Search markets or fighters…"
          className="w-full"
        />

        <select
          value={currentFilters.category ?? ''}
          onChange={(event) => updateQuery({ category: event.target.value })}
          aria-label="Filter by market category"
          className="min-h-11 rounded-lg bg-gray-800 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
        >
          <option value="">All categories</option>
          {CATEGORIES.map((category) => (
            <option key={category.value} value={category.value}>
              {category.label}
            </option>
          ))}
        </select>

        <select
          value={currentFilters.weight_class ?? ''}
          onChange={(event) => updateQuery({ weight_class: event.target.value })}
          aria-label="Filter by weight class"
          className="min-h-11 rounded-lg bg-gray-800 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
        >
          <option value="">All weight classes</option>
          {WEIGHT_CLASSES.map((weightClass) => (
            <option key={weightClass} value={weightClass}>
              {weightClass}
            </option>
          ))}
        </select>

        <select
          value={sort}
          onChange={(event) => updateQuery({ sort: event.target.value })}
          aria-label="Sort markets"
          className="min-h-11 rounded-lg bg-gray-800 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      <div
        ref={statusTabsRef}
        id="market-status-filter"
        role="tablist"
        aria-label="Filter by market status"
        onKeyDown={handleStatusKeyDown}
        className="flex max-w-full overflow-x-auto rounded-lg border border-gray-700"
      >
        {STATUSES.map((option) => (
          <button
            key={option.value || 'all'}
            type="button"
            role="tab"
            aria-selected={status === option.value}
            tabIndex={status === option.value ? 0 : -1}
            onClick={() => updateQuery({ status: option.value })}
            className={`min-h-11 shrink-0 px-4 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-inset ${
              status === option.value
                ? 'bg-amber-500 text-black'
                : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>

      <details className="rounded-lg border border-gray-800 bg-gray-900/60">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-gray-200">
          Advanced filters and saved searches
        </summary>
        <div className="space-y-4 border-t border-gray-800 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs text-gray-400">
              Fighter name
              <input
                type="search"
                value={currentFilters.fighter ?? ''}
                onChange={(event) => updateQuery({ fighter: event.target.value })}
                placeholder="Filter by fighter"
                className="min-h-11 w-full rounded-lg bg-gray-800 px-3 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </label>
            <label className="space-y-1 text-xs text-gray-400">
              Scheduled from
              <input
                type="date"
                value={currentFilters.dateFrom ?? ''}
                max={currentFilters.dateTo}
                onChange={(event) => updateQuery({ dateFrom: event.target.value })}
                className="min-h-11 w-full rounded-lg bg-gray-800 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </label>
            <label className="space-y-1 text-xs text-gray-400">
              Scheduled through
              <input
                type="date"
                value={currentFilters.dateTo ?? ''}
                min={currentFilters.dateFrom}
                onChange={(event) => updateQuery({ dateTo: event.target.value })}
                className="min-h-11 w-full rounded-lg bg-gray-800 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </label>
          </div>

          <div className="space-y-3 border-t border-gray-800 pt-4">
            <h3 className="text-sm font-semibold text-white">Saved searches</h3>
            <form onSubmit={saveCurrentSearch} className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="saved-search-name" className="sr-only">
                Saved search name
              </label>
              <input
                id="saved-search-name"
                value={searchName}
                onChange={(event) => setSearchName(event.target.value)}
                maxLength={60}
                placeholder="Name this search"
                className="min-h-11 min-w-0 flex-1 rounded-lg bg-gray-800 px-3 text-sm text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <button
                type="submit"
                disabled={!searchName.trim()}
                className="min-h-11 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-black disabled:cursor-not-allowed disabled:opacity-50"
              >
                Save current search
              </button>
            </form>

            <div className="flex flex-col gap-2 sm:flex-row">
              <label htmlFor="saved-search-select" className="sr-only">
                Choose a saved search
              </label>
              <select
                id="saved-search-select"
                value={selectedSearchId}
                onChange={(event) => setSelectedSearchId(event.target.value)}
                className="min-h-11 min-w-0 flex-1 rounded-lg bg-gray-800 px-3 text-sm text-white focus:outline-none focus:ring-2 focus:ring-amber-500"
              >
                <option value="">Choose a saved search</option>
                {savedSearches.map((saved) => (
                  <option key={saved.id} value={saved.id}>
                    {saved.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!selectedSearchId}
                onClick={() => {
                  const selected = savedSearches.find((saved) => saved.id === selectedSearchId);
                  if (selected) applySearch(selected);
                }}
                className="min-h-11 rounded-lg bg-gray-700 px-4 text-sm font-semibold text-white hover:bg-gray-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Apply search
              </button>
              <button
                type="button"
                disabled={!selectedSearchId}
                onClick={deleteSelectedSearch}
                className="min-h-11 rounded-lg border border-red-900 px-4 text-sm font-semibold text-red-300 hover:bg-red-950 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Delete
              </button>
            </div>
          </div>

          {storageError && (
            <p role="alert" className="text-sm text-red-400">
              {storageError}
            </p>
          )}
        </div>
      </details>
    </section>
  );
}
