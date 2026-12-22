# Performance Monitoring Infrastructure — Setup Complete ✅

## What Was Set Up

A comprehensive, production-ready performance monitoring infrastructure for StellarFox tracking:

- **API Latency** — p50, p95, p99 percentiles by endpoint
- **Page Load Time** — Navigation timing, JavaScript execution
- **Memory Usage** — Heap, RSS, event loop lag
- **Bundle Size** — JavaScript, CSS with budget enforcement
- **Database Queries** — Duration by operation type
- **Business Metrics** — Markets, bets, users, revenue
- **System Resources** — CPU, memory, connections
- **Performance Budgets** — Automated threshold enforcement
- **Alerting** — Real-time alerts on regressions
- **Dashboards** — Grafana + custom observability UI

## 📁 Files Created

### Documentation
- `docs/performance-monitoring.md` — 500+ line comprehensive guide
- `docs/PERFORMANCE_QUICK_REFERENCE.md` — Developer cheat sheet
- `PERFORMANCE_MONITORING.md` — Root-level quick start

### Backend Code
- `backend/src/utils/performance-collector.ts` — Metrics collection & analysis
- `backend/src/routes/observability.routes.ts` — API endpoints for monitoring

### Scripts
- `scripts/check-performance-budgets.js` — Bundle size validation

## 🚀 Getting Started

### 1. Start the Monitoring Stack

```bash
cd /workspaces/StellarFox

# Start all services (app + monitoring)
docker compose -f docker-compose.yml -f docker-compose.monitoring.yml up -d

# Or just monitoring services against existing app
docker compose -f docker-compose.monitoring.yml up -d
```

### 2. Access the Dashboards

| Service | URL | Purpose |
|---------|-----|---------|
| **Observability** | http://localhost:3000/observability | Real-time metrics UI |
| **Grafana** | http://localhost:3003 (admin/admin) | Dashboards & visualization |
| **Prometheus** | http://localhost:9090 | Metrics database & queries |
| **Alertmanager** | http://localhost:9093 | Alert management |

### 3. Check Performance Right Now

```bash
# Frontend bundle size
npm --prefix frontend run build
npm --prefix frontend run analyze

# Backend load test
npm --prefix backend run test:load:baseline

# Check budgets
node scripts/check-performance-budgets.js
```

## 📊 Key Features

### 1. Real-Time Monitoring
- **Observability Page** — http://localhost:3000/observability
  - 6 dashboard tabs: Operations, Performance, Business, Security, SLO, Cost
  - Real-time updates (< 5 seconds)
  - Code-split lazy loading for performance

### 2. Prometheus Integration
- **Comprehensive Metrics** — HTTP, database, cache, WebSocket, business
- **Queries** — PromQL for precise analysis
- **15-day Retention** — Full historical data

### 3. Alerting
- **Alert Rules** — Defined in `monitoring/prometheus/rules/`
- **Thresholds** — Customizable, with 90% warnings
- **Automatic** — Integrated with Alertmanager

### 4. Performance Budgets
- **Bundle Size** — Total < 350 KB, JS < 300 KB, CSS < 50 KB
- **Latency** — p95 < 300ms, p99 < 1000ms
- **Memory** — < 85% usage

### 5. Load Testing
- **Baseline** — Steady-state performance
- **Spike** — Sudden traffic surge
- **Sustained** — Prolonged high load
- **Chaos** — Failure injection + latency

## 📈 Performance Baselines

### Frontend
```
Bundle:     < 350 KB (alert at 90%)
JS:         < 300 KB (alert at 90%)
CSS:        < 50 KB  (alert at 90%)
LCP:        < 2.5s   (alert > 3s)
FID:        < 100ms  (alert > 150ms)
CLS:        < 0.1    (alert > 0.15)
```

### Backend API
```
p50:        < 50ms   (alert > 80ms)
p95:        < 200ms  (alert > 300ms)
p99:        < 500ms  (alert > 1000ms)
Error rate: < 1%     (alert > 2%)
```

### System
```
Memory:     < 70%   (alert > 85%)
CPU:        < 80%   (alert > 90%)
Event Loop: < 100ms (alert > 200ms)
```

## 🔍 Common Tasks

### Check Current Performance
```bash
curl http://localhost:3001/api/observability/performance | jq
curl http://localhost:3001/api/observability/health | jq
```

### Query Metrics
```bash
# API p95 latency
curl 'http://localhost:9090/api/v1/query?query=histogram_quantile(0.95,rate(http_request_duration_seconds_bucket%5B5m%5D))' | jq

# Error rate
curl 'http://localhost:9090/api/v1/query?query=rate(http_requests_total{status_code=~%225..%22}%5B5m%5D)' | jq
```

### Generate Reports
```bash
# Bundle analysis
npm --prefix frontend run analyze && open frontend/analyze/client.html

# Performance budgets
node scripts/check-performance-budgets.js

# Load test report
npm --prefix backend run test:load:baseline
```

### Record Custom Metrics (Backend)
```typescript
import { getGlobalCollector } from '@/utils/performance-collector';

const collector = getGlobalCollector();
collector.recordLatency('payment_processing', 234);
const summary = collector.getSummary('payment_processing');
console.log(summary.stats.p95);
```

### Track Frontend Metrics (React)
```typescript
import { usePerformanceMetrics } from '@/hooks/usePerformanceMetrics';

const { metrics, isRealTime } = usePerformanceMetrics({
  refreshInterval: 3000,
});
```

## 📚 Documentation

| Document | Purpose |
|----------|---------|
| `docs/performance-monitoring.md` | Complete setup & reference (500+ lines) |
| `docs/PERFORMANCE_QUICK_REFERENCE.md` | Quick commands & queries |
| `PERFORMANCE_MONITORING.md` | Quick start guide |
| `docs/observability.md` | Metrics architecture (existing) |

## 🎯 Next Steps

1. **Configure Baselines**
   - Run load tests to establish true baselines
   - Update thresholds based on actual performance
   - Document baseline context (network conditions, etc.)

2. **Set Up Notifications**
   - Configure Alertmanager integrations (Slack, PagerDuty, etc.)
   - Create SLO-based alert rules
   - Set up dashboard sharing with team

3. **Enable Frontend Tracking**
   - Deploy Web Vitals tracking to production
   - Set up Real User Monitoring (RUM)
   - Track third-party script impact

4. **Integrate with CI/CD**
   - Add performance tests to GitHub Actions
   - Fail builds on budget violations
   - Track performance trends over commits

5. **Regular Maintenance**
   - Review metrics weekly
   - Update budgets after optimizations
   - Archive old dashboards
   - Train team on interpretation

## 🔧 Configuration Files

### Services Configuration
- `docker-compose.monitoring.yml` — Full monitoring stack
- `monitoring/prometheus/prometheus.yml` — Scraping config
- `monitoring/prometheus/rules/` — Alert rules
- `monitoring/grafana/provisioning/` — Dashboards & data sources
- `monitoring/alertmanager/alertmanager.yml` — Alert routing

### Application Configuration
- `frontend/next.config.js` — Bundle optimization
- `backend/src/middleware/performance.middleware.ts` — HTTP metrics
- `backend/src/services/metrics.service.ts` — Prometheus metrics
- `scripts/check-performance-budgets.js` — Budget validation

## 🆘 Troubleshooting

### No metrics showing?
```bash
curl http://localhost:3001/metrics | head -20
# Should see Prometheus format output
```

### Alerts not firing?
```bash
# Check rules are loaded
curl http://localhost:9090/api/v1/rules | jq '.data.groups[].rules'
```

### High memory usage?
```bash
curl http://localhost:3001/api/observability/health | jq '.memory'
```

### Bundle size bloated?
```bash
npm --prefix frontend run analyze
# Review frontend/analyze/client.html
```

## ✅ Verification Checklist

- [ ] Docker services running: `docker compose ps`
- [ ] Prometheus scraping: http://localhost:9090/targets
- [ ] Metrics available: http://localhost:3001/metrics
- [ ] Observability UI loads: http://localhost:3000/observability
- [ ] Grafana accessible: http://localhost:3003
- [ ] Sample query works: http://localhost:9090 → Query tab
- [ ] Alerts visible: http://localhost:9090/alerts
- [ ] Bundle analysis generated: frontend/analyze/client.html
- [ ] Budgets pass: `node scripts/check-performance-budgets.js`

## 📞 Support

For issues, refer to:
1. Performance Monitoring Guide → Troubleshooting section
2. Quick Reference → Common PromQL queries
3. Prometheus docs: https://prometheus.io/docs/
4. Grafana docs: https://grafana.com/docs/

---

**Setup Complete!** 🎉

Your performance monitoring infrastructure is ready. Start with the observability dashboard and load tests to establish baselines, then configure alerts and integrate with your CI/CD pipeline.
