import { fetchMarkets, NetworkError, MarketListResponse } from '../api';

const emptyList: MarketListResponse = { markets: [], total: 0, page: 1, limit: 10 };

function mockFetch(body: unknown, status = 200) {
  return jest
    .spyOn(global, 'fetch')
    .mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

afterEach(() => jest.restoreAllMocks());

describe('fetchMarkets', () => {
  it('returns typed MarketListResponse', async () => {
    mockFetch(emptyList);
    const result = await fetchMarkets();
    expect(result).toEqual(emptyList);
  });

  it('appends filters and pagination as query params', async () => {
    const spy = mockFetch(emptyList);
    await fetchMarkets(
      { status: 'open', category: 'MMA', weight_class: 'heavyweight' },
      { page: 2, limit: 5 },
    );
    const url = spy.mock.calls[0][0] as string;
    expect(url).toContain('status=open');
    expect(url).toContain('category=MMA');
    expect(url).toContain('weight_class=heavyweight');
    expect(url).toContain('page=2');
    expect(url).toContain('limit=5');
  });

  it('includes advanced fighter and schedule filters in the request', async () => {
    const spy = mockFetch(emptyList);
    await fetchMarkets({
      fighter: 'Ada Lovelace',
      dateFrom: '2026-06-01',
      dateTo: '2026-06-30',
    });

    const url = new URL(spy.mock.calls[0][0] as string);
    expect(url.searchParams.get('fighter')).toBe('Ada Lovelace');
    expect(url.searchParams.get('dateFrom')).toBe('2026-06-01');
    expect(url.searchParams.get('dateTo')).toBe('2026-06-30');
  });

  it('omits query string when no params provided', async () => {
    const spy = mockFetch(emptyList);
    await fetchMarkets();
    expect(spy.mock.calls[0][0]).not.toContain('?');
  });

  it('throws NetworkError on non-200 status', async () => {
    mockFetch({}, 500);
    await expect(fetchMarkets()).rejects.toBeInstanceOf(NetworkError);
  });

  it('throws NetworkError on fetch failure', async () => {
    jest.spyOn(global, 'fetch').mockRejectedValue(new Error('connection refused'));
    await expect(fetchMarkets()).rejects.toBeInstanceOf(NetworkError);
  });
});
