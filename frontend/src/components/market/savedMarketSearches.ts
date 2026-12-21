export type MarketFilterKey =
  | 'search'
  | 'fighter'
  | 'status'
  | 'category'
  | 'weight_class'
  | 'dateFrom'
  | 'dateTo'
  | 'sort';

export type SavedMarketSearchFilters = Partial<Record<MarketFilterKey, string>>;

export interface SavedMarketSearch {
  id: string;
  name: string;
  filters: SavedMarketSearchFilters;
}

const STORAGE_KEY = 'stellarfox:saved-market-searches:v1';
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

function isSavedSearch(value: unknown): value is SavedMarketSearch {
  if (!value || typeof value !== 'object') return false;
  const search = value as Partial<SavedMarketSearch>;
  if (typeof search.id !== 'string' || typeof search.name !== 'string') return false;
  if (!search.filters || typeof search.filters !== 'object' || Array.isArray(search.filters)) {
    return false;
  }
  return Object.entries(search.filters).every(
    ([key, filterValue]) =>
      FILTER_KEYS.includes(key as MarketFilterKey) && typeof filterValue === 'string',
  );
}

export function readSavedMarketSearches(
  storage: Storage = window.localStorage,
): SavedMarketSearch[] {
  const stored = storage.getItem(STORAGE_KEY);
  if (stored === null) return [];

  const parsed: unknown = JSON.parse(stored);
  if (!Array.isArray(parsed) || !parsed.every(isSavedSearch)) {
    throw new Error('Saved searches are invalid. Remove the saved-search data to continue.');
  }
  return parsed;
}

export function writeSavedMarketSearches(
  searches: SavedMarketSearch[],
  storage: Storage = window.localStorage,
): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(searches));
}
