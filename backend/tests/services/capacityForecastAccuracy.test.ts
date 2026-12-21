jest.mock('../../src/db', () => ({ db: {} }), { virtual: true });
jest.mock(
  '../../src/db/schema',
  () => ({
    resourceMetrics: {},
    capacityTrends: {},
    capacityForecasts: {},
    capacityThresholds: {},
    capacityAlerts: {},
    capacityRecommendations: {},
  }),
  { virtual: true }
);

import { calculateForecastMape } from '../../src/services/capacityPlanning.service';

describe('capacity forecast backtest accuracy', () => {
  it('reports low error when held-out values follow the learned trend', () => {
    expect(calculateForecastMape([10, 12, 14, 16, 18])).toBeCloseTo(0);
  });

  it('reports held-out errors above the 10% target', () => {
    expect(calculateForecastMape([10, 12, 14, 16, 22])).toBeGreaterThan(0.1);
  });

  it('does not claim accuracy without enough history to hold out a sample', () => {
    expect(calculateForecastMape([10, 12, 14])).toBe(1);
  });
});
