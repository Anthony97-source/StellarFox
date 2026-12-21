import {
  readSavedMarketSearches,
  writeSavedMarketSearches,
  type SavedMarketSearch,
} from '../market/savedMarketSearches';

describe('saved market searches', () => {
  beforeEach(() => localStorage.clear());

  it('persists named filters and returns them for reuse', () => {
    const saved: SavedMarketSearch[] = [
      {
        id: 'search-1',
        name: 'Upcoming MMA',
        filters: {
          category: 'MMA',
          status: 'open',
          fighter: 'Ada Lovelace',
          dateFrom: '2026-06-01',
          sort: 'date_asc',
        },
      },
    ];

    writeSavedMarketSearches(saved);

    expect(readSavedMarketSearches()).toEqual(saved);
  });

  it('reports corrupt saved-search data instead of silently discarding it', () => {
    localStorage.setItem('stellarfox:saved-market-searches:v1', '{');

    expect(() => readSavedMarketSearches()).toThrow();
  });
});
