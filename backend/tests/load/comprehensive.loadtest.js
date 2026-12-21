import { check, sleep } from 'k6';
import http from 'k6/http';
import { Gauge, Rate, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3001').replace(/\/$/, '');
const PROFILE = __ENV.PROFILE || 'baseline';
const BASELINE_RPS = Number(__ENV.BASELINE_RPS || 10);
const MAX_VUS = Number(__ENV.MAX_VUS || Math.max(100, BASELINE_RPS * 10));
const FORECAST_URL = __ENV.FORECAST_URL;
const RECOVERY_WINDOW_MS = 5 * 60 * 1000;

if (!Number.isInteger(BASELINE_RPS) || BASELINE_RPS < 1) {
  throw new Error('BASELINE_RPS must be a positive integer');
}
if (!Number.isInteger(MAX_VUS) || MAX_VUS < BASELINE_RPS) {
  throw new Error('MAX_VUS must be an integer greater than or equal to BASELINE_RPS');
}

const forecastMape = new Trend('forecast_mape');
const forecastAccuracyPassed = new Rate('forecast_accuracy_passed');
const recoveryTime = new Gauge('recovery_time_ms');
const recoverySucceeded = new Rate('recovery_succeeded');

const preAllocatedVUs = Math.max(20, BASELINE_RPS * 2);
const loadScenario = {
  exec: 'runLoad',
  startRate: BASELINE_RPS,
  timeUnit: '1s',
  preAllocatedVUs,
  maxVUs: MAX_VUS,
  gracefulStop: '30s',
};

const chaosStages = [];
for (let cycle = 0; cycle < 10; cycle += 1) {
  chaosStages.push(
    { duration: '30s', target: BASELINE_RPS * 10 },
    { duration: '30s', target: BASELINE_RPS }
  );
}

const profileScenarios = {
  baseline: {
    load: {
      ...loadScenario,
      executor: 'constant-arrival-rate',
      rate: BASELINE_RPS,
      duration: '5m',
    },
  },
  spike: {
    load: {
      ...loadScenario,
      executor: 'ramping-arrival-rate',
      stages: [
        { duration: '1m', target: BASELINE_RPS },
        { duration: '30s', target: BASELINE_RPS * 10 },
        { duration: '2m', target: BASELINE_RPS * 10 },
        { duration: '30s', target: 0 },
      ],
    },
    recovery: {
      exec: 'runRecovery',
      executor: 'constant-vus',
      vus: 1,
      startTime: '4m',
      duration: '5m',
      gracefulStop: '0s',
    },
  },
  sustained: {
    load: {
      ...loadScenario,
      executor: 'constant-arrival-rate',
      rate: BASELINE_RPS,
      duration: __ENV.SUSTAINED_DURATION || '8h',
    },
  },
  'ramp-up': {
    load: {
      ...loadScenario,
      executor: 'ramping-arrival-rate',
      stages: [
        { duration: '1m', target: BASELINE_RPS },
        { duration: '5m', target: BASELINE_RPS * 2 },
        { duration: '5m', target: BASELINE_RPS * 4 },
        { duration: '5m', target: BASELINE_RPS * 6 },
        { duration: '5m', target: BASELINE_RPS * 8 },
        { duration: '5m', target: BASELINE_RPS * 10 },
        { duration: '1m', target: BASELINE_RPS },
      ],
    },
  },
  chaos: {
    load: {
      ...loadScenario,
      executor: 'ramping-arrival-rate',
      stages: chaosStages,
    },
    recovery: {
      exec: 'runRecovery',
      executor: 'constant-vus',
      vus: 1,
      startTime: '10m',
      duration: '5m',
      gracefulStop: '0s',
    },
  },
  'forecast-accuracy': {},
};

if (!Object.prototype.hasOwnProperty.call(profileScenarios, PROFILE)) {
  throw new Error(
    `Unknown PROFILE "${PROFILE}". Choose baseline, spike, sustained, ramp-up, chaos, or forecast-accuracy`
  );
}
if (PROFILE === 'forecast-accuracy' && !FORECAST_URL) {
  throw new Error('FORECAST_URL is required for PROFILE=forecast-accuracy');
}

const scenarios = profileScenarios[PROFILE];
if (PROFILE === 'forecast-accuracy') {
  scenarios.forecast = {
    exec: 'checkForecastAccuracy',
    executor: 'shared-iterations',
    iterations: 1,
    vus: 1,
    maxDuration: '30s',
  };
}

const thresholds = {};
if (PROFILE !== 'forecast-accuracy') {
  thresholds['checks{phase:load}'] = ['rate>0.99'];
  thresholds['http_req_failed{phase:load}'] = ['rate<0.01'];
  thresholds['http_req_duration{phase:load}'] = ['p(95)<1000'];
  thresholds.dropped_iterations = ['count==0'];
}
if (scenarios.recovery) {
  thresholds.recovery_succeeded = ['rate==1'];
  thresholds.recovery_time_ms = [`max<${RECOVERY_WINDOW_MS}`];
}
if (PROFILE === 'forecast-accuracy') {
  thresholds['checks{phase:forecast}'] = ['rate==1'];
  thresholds.forecast_accuracy_passed = ['rate==1'];
  thresholds.forecast_mape = ['max<=0.1'];
}

export const options = { scenarios, thresholds };

export function runLoad() {
  const response = http.get(`${BASE_URL}${__ENV.HEALTH_PATH || '/health'}`, {
    tags: { phase: 'load', profile: PROFILE },
    timeout: '30s',
  });
  check(
    response,
    { 'health endpoint returns 200': (res) => res.status === 200 },
    { phase: 'load' }
  );
}

export function runRecovery() {
  const startedAt = Date.now();
  let recovered = false;

  while (Date.now() - startedAt < RECOVERY_WINDOW_MS) {
    const response = http.get(`${BASE_URL}${__ENV.HEALTH_PATH || '/health'}`, {
      tags: { phase: 'recovery', profile: PROFILE },
      timeout: '30s',
    });
    const healthy = response.status === 200;
    check(response, { 'service is healthy during recovery': () => healthy }, { phase: 'recovery' });

    if (healthy && !recovered) {
      recoveryTime.add(Date.now() - startedAt);
      recovered = true;
    }
    sleep(1);
  }

  recoverySucceeded.add(recovered ? 1 : 0);
}

export function checkForecastAccuracy() {
  const response = http.get(FORECAST_URL, { timeout: '30s' });
  let mape;
  try {
    mape = response.json('forecast.mape');
  } catch (error) {
    console.error(`Forecast endpoint returned invalid JSON: ${String(error)}`);
  }

  const validForecast =
    response.status === 200 && typeof mape === 'number' && Number.isFinite(mape);
  const meetsAccuracyTarget = validForecast && mape <= 0.1;
  if (validForecast) forecastMape.add(mape);
  forecastAccuracyPassed.add(meetsAccuracyTarget ? 1 : 0);

  check(
    response,
    {
      'forecast endpoint returns a numeric MAPE at or below 10%': () => meetsAccuracyTarget,
    },
    { phase: 'forecast' }
  );
}
