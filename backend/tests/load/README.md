# Backend load tests

These k6 profiles exercise the backend health endpoint and enforce a 1-second
load-phase p95 latency and less than 1% failed HTTP requests. Run them only
against an isolated test or staging deployment; sustained and spike profiles
can create significant load.

From `backend/`, with k6 installed and the service running:

```bash
BASE_URL=http://localhost:3001 npm run test:load:baseline
BASE_URL=http://localhost:3001 npm run test:load:spike
BASE_URL=http://localhost:3001 npm run test:load:sustained
BASE_URL=http://localhost:3001 npm run test:load:ramp-up
BASE_URL=http://localhost:3001 npm run test:load:chaos
```

The default workload is 10 requests/second. Set `BASELINE_RPS` to the measured
baseline rate for the deployment. The spike reaches exactly 10 times that rate.
The ramp-up profile increases from baseline to 10 times baseline over 26
minutes. The chaos profile alternates every 30 seconds between baseline and
10 times baseline for 10 minutes; it tests resilience to rapidly changing
traffic, not infrastructure fault injection. Fault-injection experiments
should be run separately with an environment-specific, approved chaos tool.

The sustained profile runs for eight hours by default. Override its duration
with `SUSTAINED_DURATION` when a shorter smoke run is needed; use the default
for the acceptance test. For profiles with a load drop (spike and chaos), a
separate health probe records the time to the first successful response and
requires recovery within five minutes.

```bash
BASE_URL=http://localhost:3001 \
BASELINE_RPS=10 \
PROFILE=forecast-accuracy \
FORECAST_URL='http://localhost:3001/api/capacity/forecast/cpu/usage?daysAhead=1&hoursBack=168' \
npm run test:load:forecast
```

The forecast profile expects the capacity forecast API response shape
`{ "forecast": { "mape": 0.04 } }`. `mape` is a decimal fraction, so `0.1`
means 10%. The backend's capacity-planning routes must be enabled and the
selected resource metric must have enough history; insufficient or unavailable
forecasts fail the profile. Forecast MAPE is calculated by walk-forward
backtesting on held-out historical samples, rather than the samples used to fit
the forecast. At least four samples are required to produce a meaningful
backtest; otherwise the reported error is 100%.

Useful overrides:

- `HEALTH_PATH` changes the health endpoint path (default `/health`).
- `MAX_VUS` caps k6's VU allocation (default is at least 100 and scales with
  `BASELINE_RPS`).
- `SUSTAINED_DURATION` changes the sustained run duration (default `8h`).

The CI smoke check is intentionally short. Run the eight-hour sustained
acceptance profile manually in staging rather than tying up ordinary CI
workers.
