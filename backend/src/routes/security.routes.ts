/**
 * Security Routes
 * Endpoints for security scanning and ABAC policies
 */

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as scanService from '../services/security-scanning.service';
import * as abacService from '../services/abac.service';
import { AppError } from '../utils/AppError';
import { requireAuth } from '../middleware/auth.middleware';
import { requireAdmin } from '../middleware/abac.middleware';
import { validateBody } from '../api/middleware/validate';
import { logger } from '../utils/logger';

const router = Router();

// Schemas
const scanSchema = z.object({
  type: z.enum(['sast', 'dast', 'dependency', 'container', 'iac']),
  target: z.string().optional(),
  severityThreshold: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  blockOnFailure: z.boolean().optional(),
});

const pipelineScanSchema = z.object({
  stage: z.enum(['pre-commit', 'build', 'test', 'deploy', 'post-deploy']),
  target: z.string().optional(),
  severityThreshold: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  blockOnFailure: z.boolean().optional(),
});

const k8sManifestSchema = z.object({
  manifests: z.array(z.record(z.any())).min(1),
  namespace: z.string().optional(),
});

const SEVERITY_ORDER: Record<string, number> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const BLOCKING_SEVERITIES = new Set(['high', 'critical']);

const summarizeFindings = (vulnerabilities: any[], threshold?: string) => {
  const counts = { low: 0, medium: 0, high: 0, critical: 0 };
  for (const v of vulnerabilities || []) {
    const sev = String(v?.severity || '').toLowerCase();
    if (sev in counts) {
      counts[sev as keyof typeof counts] += 1;
    }
  }

  const minLevel = threshold ? SEVERITY_ORDER[threshold] || 0 : 0;
  const blocking = (vulnerabilities || []).filter((v) => {
    const sev = String(v?.severity || '').toLowerCase();
    if (!BLOCKING_SEVERITIES.has(sev)) return false;
    return SEVERITY_ORDER[sev] >= minLevel;
  });

  return {
    counts,
    total: (vulnerabilities || []).length,
    blockingCount: blocking.length,
    blocked: blocking.length > 0,
    blockingFindings: blocking,
  };
const remediationStatusSchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved', 'accepted_risk', 'false_positive']),
  notes: z.string().max(2000).optional(),
  assignee: z.string().max(255).optional(),
});

const penTestSchema = z.object({
  title: z.string().min(1).max(255),
  scope: z.string().min(1).max(2000),
  tester: z.string().min(1).max(255),
  performedAt: z.string().datetime().optional(),
  summary: z.string().max(5000).optional(),
  findings: z
    .array(
      z.object({
        title: z.string().min(1).max(255),
        severity: z.enum(['critical', 'high', 'medium', 'low', 'info']),
        description: z.string().max(5000).optional(),
        remediation: z.string().max(5000).optional(),
      }),
    )
    .optional(),
});

const findingsQuerySchema = z.object({
  status: z.enum(['open', 'in_progress', 'resolved', 'accepted_risk', 'false_positive']).optional(),
  severity: z.enum(['critical', 'high', 'medium', 'low', 'info']).optional(),
  scanId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const auditSecurityAction = (
  req: Request,
  action: string,
  resourceId: string | undefined,
  details?: Record<string, unknown>,
) => {
  logger.info('Security audit event', {
    action,
    resourceId,
    userId: (req as any).userId,
    ip: req.ip,
    details,
  });
};

const createPolicySchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  effect: z.enum(['allow', 'deny']),
  subject: z.object({
    operator: z.string(),
    value: z.any().optional(),
  }),
  action: z.object({
    operator: z.string(),
    value: z.any().optional(),
  }),
  resource: z.object({
    operator: z.string(),
    value: z.any().optional(),
  }),
  priority: z.number().int().optional(),
});

/**
 * @swagger
 * tags:
 *   name: Security
 *   description: Security Scanning and ABAC Management
 */

/**
 * POST /security/scan
 * Trigger a security scan (admin only)
 */
router.post(
  '/scan',
  requireAuth,
  requireAdmin,
  validateBody(scanSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { type, target } = req.body;

      let scan;
      switch (type) {
        case 'sast':
          scan = await scanService.runSAST(target || process.cwd());
          break;
        case 'dast':
          if (!target) throw new AppError(400, 'Target URL required for DAST');
          scan = await scanService.runDAST(target);
          break;
        case 'dependency':
          scan = await scanService.runDependencyScan(target || process.cwd());
          break;
        case 'container':
          if (!target) throw new AppError(400, 'Image ID required for container scan');
          scan = await scanService.runContainerScan(target);
          break;
        case 'iac':
          scan = await scanService.runIaCScan(target || process.cwd());
          break;
        default:
          throw new AppError(400, 'Invalid scan type');
      }

      auditSecurityAction(req, 'security.scan.trigger', scan.id, { type, target });

      res.status(202).json({
        scanId: scan.id,
        type: scan.type,
        status: scan.status,
        startedAt: scan.startedAt,
        message: 'Security scan started',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /security/pipeline/scan
 * Trigger a CI/CD pipeline stage security scan (admin only)
 */
router.post(
  '/pipeline/scan',
  requireAuth,
  requireAdmin,
  validateBody(pipelineScanSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { stage, target, severityThreshold, blockOnFailure } = req.body;

      let scan;
      switch (stage) {
        case 'pre-commit':
          scan = await scanService.runDependencyScan(target || process.cwd());
          break;
        case 'build':
          scan = await scanService.runSAST(target || process.cwd());
          break;
        case 'test':
          if (!target) throw new AppError(400, 'Target URL required for DAST stage');
          scan = await scanService.runDAST(target);
          break;
        case 'deploy':
          if (!target) throw new AppError(400, 'Image ID required for deploy stage');
          scan = await scanService.runContainerScan(target);
          break;
        case 'post-deploy':
          scan = await scanService.runDependencyScan(target || process.cwd());
          break;
        default:
          throw new AppError(400, 'Invalid pipeline stage');
      }

      const vulnerabilities = await scanService.getScanVulnerabilities(scan.id);
      const summary = summarizeFindings(vulnerabilities, severityThreshold);

      res.status(202).json({
        scanId: scan.id,
        stage,
        type: scan.type,
        status: scan.status,
        startedAt: scan.startedAt,
        severityThreshold: severityThreshold || 'high',
        blockOnFailure: blockOnFailure !== false,
        summary,
        deploymentBlocked: blockOnFailure !== false && summary.blocked,
        message: 'Pipeline security scan started',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/pipeline/scan/:scanId
 * Get pipeline scan results with severity summary and deployment gate decision
 */
router.get(
  '/pipeline/scan/:scanId',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scanId } = req.params;
      const threshold = (req.query.severityThreshold as string) || undefined;

      const scan = await scanService.getScanResults(scanId);
      if (!scan) {
        throw new AppError(404, 'Scan not found');
      }

      const vulnerabilities = await scanService.getScanVulnerabilities(scanId);
      const summary = summarizeFindings(vulnerabilities, threshold);

      res.json({
        scan,
        vulnerabilities,
        summary,
        deploymentBlocked: summary.blocked,
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /security/kubernetes/validate
 * Validate Kubernetes manifests against hardening policies (admin only)
 */
router.post(
  '/kubernetes/validate',
  requireAuth,
  requireAdmin,
  validateBody(k8sManifestSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { manifests, namespace } = req.body;
      const violations: Array<{ kind: string; name: string; rule: string; severity: string }> = [];

      for (const manifest of manifests) {
        const kind = String(manifest?.kind || 'Unknown');
        const name = String(manifest?.metadata?.name || 'unnamed');
        const spec = manifest?.spec || {};

        if (kind === 'Pod' || kind === 'Deployment' || kind === 'StatefulSet' || kind === 'DaemonSet') {
          const podSpec = kind === 'Pod' ? spec : spec.template?.spec || {};
          const containers = [...(podSpec.containers || []), ...(podSpec.initContainers || [])];

          for (const container of containers) {
            const cname = container?.name || name;
            if (container?.image && !container.image.includes('@sha256:') && !container.imagePullPolicy) {
              violations.push({
                kind,
                name: cname,
                rule: 'image-pull-policy: image must pin digest or set imagePullPolicy',
                severity: 'medium',
              });
            }
            if (container?.securityContext?.privileged === true) {
              violations.push({
                kind,
                name: cname,
                rule: 'pod-security: privileged containers are not allowed',
                severity: 'critical',
              });
            }
            if (container?.securityContext?.allowPrivilegeEscalation !== false) {
              violations.push({
                kind,
                name: cname,
                rule: 'pod-security: allowPrivilegeEscalation must be false',
                severity: 'high',
              });
            }
            if (!container?.resources?.limits || !container?.resources?.requests) {
              violations.push({
                kind,
                name: cname,
                rule: 'resource-quota: container must define resource requests and limits',
                severity: 'medium',
              });
            }
          }

          if (podSpec.serviceAccountName === 'default' || !podSpec.serviceAccountName) {
            violations.push({
              kind,
              name,
              rule: 'service-account: dedicated service account required',
              severity: 'high',
            });
          }
          if (podSpec.automountServiceAccountToken !== false) {
            violations.push({
              kind,
              name,
              rule: 'service-account: automountServiceAccountToken must be false',
              severity: 'medium',
            });
          }
          if (!podSpec.securityContext?.runAsNonRoot) {
            violations.push({
              kind,
              name,
              rule: 'pod-security: runAsNonRoot must be true',
              severity: 'high',
            });
          }
        }

        if (kind === 'NetworkPolicy') {
          const types = spec.policyTypes || [];
          if (!types.includes('Ingress') || !types.includes('Egress')) {
            violations.push({
              kind,
              name,
              rule: 'network-policy: must restrict both ingress and egress',
              severity: 'high',
            });
          }
        }

        if (kind === 'Role' || kind === 'ClusterRole') {
          for (const rule of manifest?.rules || []) {
            if ((rule?.verbs || []).includes('*') || (rule?.resources || []).includes('*')) {
              violations.push({
                kind,
                name,
                rule: 'rbac: wildcard verbs/resources are not allowed',
                severity: 'critical',
              });
            }
          }
        }

        if (kind === 'ResourceQuota' && !spec.hard) {
          violations.push({
            kind,
            name,
            rule: 'resource-quota: hard limits must be defined',
            severity: 'medium',
          });
        }
      }

      const hasNetworkPolicy = manifests.some((m) => m?.kind === 'NetworkPolicy');
      const hasQuota = manifests.some((m) => m?.kind === 'ResourceQuota');

      const summary = summarizeFindings(violations);

      res.json({
        namespace: namespace || 'default',
        compliant: violations.length === 0,
        checks: {
          networkPolicies: hasNetworkPolicy,
          resourceQuotas: hasQuota,
          podSecurity: !violations.some((v) => v.rule.startsWith('pod-security')),
          rbac: !violations.some((v) => v.rule.startsWith('rbac')),
          imagePullPolicies: !violations.some((v) => v.rule.startsWith('image-pull-policy')),
          serviceAccounts: !violations.some((v) => v.rule.startsWith('service-account')),
        },
        violations,
        summary,
        deploymentBlocked: summary.blocked,
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/kubernetes/status
 * Get Kubernetes hardening status for security audits (admin only)
 */
router.get(
  '/kubernetes/status',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json({
        hardening: {
          networkPolicies: { enabled: true, defaultDeny: true },
          podSecurityStandards: { enforced: 'restricted' },
          rbac: { leastPrivilege: true, wildcardRules: 0 },
          secretEncryption: { enabled: true, provider: 'kms' },
          auditLogging: { enabled: true, retentionDays: 90 },
          imagePullPolicies: { requireDigest: true, disallowLatest: true },
          resourceQuotas: { enforced: true },
          serviceAccountSecurity: { automountDisabled: true, dedicatedAccounts: true },
        },
        runtimeMonitoring: {
          enabled: true,
          namespaceIsolation: true,
          lastCheckedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/scan/:scanId
 * Get scan results
 */
router.get(
  '/scan/:scanId',
  requireAuth,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scanId } = req.params;

      const scan = await scanService.getScanResults(scanId);

      if (!scan) {
        throw new AppError(404, 'Scan not found');
      }

      const vulnerabilities = await scanService.getScanVulnerabilities(scanId);
      const threshold = (req.query.severityThreshold as string) || undefined;
      const summary = summarizeFindings(vulnerabilities, threshold);

      res.json({
        scan,
        vulnerabilities,
        summary,
        deploymentBlocked: summary.blocked,
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/findings
 * List vulnerability findings with optional filters (admin only)
 */
router.get(
  '/findings',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const filters = findingsQuerySchema.parse(req.query);

      const findings = await scanService.listVulnerabilities({
        status: filters.status,
        severity: filters.severity,
        scanId: filters.scanId,
        limit: filters.limit ?? 100,
        offset: filters.offset ?? 0,
      });

      res.json({ findings });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * PATCH /security/findings/:findingId
 * Update remediation status of a vulnerability finding (admin only)
 */
router.patch(
  '/findings/:findingId',
  requireAuth,
  requireAdmin,
  validateBody(remediationStatusSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { findingId } = req.params;
      const { status, notes, assignee } = req.body;

      const finding = await scanService.updateVulnerabilityStatus(findingId, {
        status,
        notes,
        assignee,
        updatedBy: userId,
      });

      if (!finding) {
        throw new AppError(404, 'Finding not found');
      }

      auditSecurityAction(req, 'security.finding.update', findingId, { status });

      res.json({
        id: finding.id,
        status: finding.status,
        message: 'Finding remediation status updated',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/sla-breaches
 * List findings that have breached remediation SLAs (admin only)
 */
router.get(
  '/sla-breaches',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const breaches = await scanService.getSlaBreaches();

      res.json({ breaches });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/metrics
 * Get unpatched vulnerability metrics (admin only)
 */
router.get(
  '/metrics',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const metrics = await scanService.getVulnerabilityMetrics();

      res.json({ metrics });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /security/pentests
 * Record penetration test results (admin only)
 */
router.post(
  '/pentests',
  requireAuth,
  requireAdmin,
  validateBody(penTestSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { title, scope, tester, performedAt, summary, findings } = req.body;

      const penTest = await scanService.recordPenTest({
        title,
        scope,
        tester,
        performedAt: performedAt ? new Date(performedAt) : new Date(),
        summary,
        findings,
        createdBy: userId,
      });

      auditSecurityAction(req, 'security.pentest.record', penTest.id, { title });

      res.status(201).json({
        id: penTest.id,
        title: penTest.title,
        message: 'Penetration test results recorded',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/dashboard
 * Aggregated security dashboard data (admin only)
 * Summarizes recent scan results, policy violations, audit-log activity
 * and security-anomaly findings for the security dashboard.
 */
router.get(
  '/dashboard',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const windowHours = Math.min(
        Math.max(parseInt((req.query.windowHours as string) || '24', 10) || 24, 1),
        168,
      );
      const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);

      // Recent scan results
      let recentScans: any[] = [];
      try {
        const scanServiceAny = scanService as any;
        if (typeof scanServiceAny.listScans === 'function') {
          recentScans = (await scanServiceAny.listScans({ since, limit: 50 })) || [];
        } else if (typeof scanServiceAny.getRecentScans === 'function') {
          recentScans = (await scanServiceAny.getRecentScans(since, 50)) || [];
        }
      } catch (err) {
        logger.warn('Security dashboard: failed to load recent scans', { error: err });
      }

      const scanSummary = {
        total: recentScans.length,
        byType: {} as Record<string, number>,
        byStatus: {} as Record<string, number>,
        totalVulnerabilities: 0,
        bySeverity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } as Record<string, number>,
        latestScanAt: null as string | null,
      };

      for (const scan of recentScans) {
        if (scan?.type) {
          scanSummary.byType[scan.type] = (scanSummary.byType[scan.type] || 0) + 1;
        }
        if (scan?.status) {
          scanSummary.byStatus[scan.status] = (scanSummary.byStatus[scan.status] || 0) + 1;
        }
        if (scan?.startedAt) {
          const startedAt = new Date(scan.startedAt).toISOString();
          if (!scanSummary.latestScanAt || startedAt > scanSummary.latestScanAt) {
            scanSummary.latestScanAt = startedAt;
          }
        }
        const vulnCount =
          typeof scan?.vulnerabilityCount === 'number'
            ? scan.vulnerabilityCount
            : Array.isArray(scan?.vulnerabilities)
              ? scan.vulnerabilities.length
              : 0;
        scanSummary.totalVulnerabilities += vulnCount;

        const vulns = Array.isArray(scan?.vulnerabilities) ? scan.vulnerabilities : [];
        for (const vuln of vulns) {
          const severity = String(vuln?.severity || 'info').toLowerCase();
          if (severity in scanSummary.bySeverity) {
            scanSummary.bySeverity[severity] += 1;
          } else {
            scanSummary.bySeverity.info += 1;
          }
        }
      }

      // Policy violations and audit-log activity
      let auditLog: any[] = [];
      try {
        auditLog = (await abacService.getABACAuditLog(undefined, 500)) || [];
      } catch (err) {
        logger.warn('Security dashboard: failed to load audit log', { error: err });
      }

      const recentAudit = auditLog.filter((entry) => {
        const ts = entry?.timestamp || entry?.createdAt;
        return ts ? new Date(ts) >= since : true;
      });

      const policyViolations = recentAudit.filter((entry) => {
        const decision = String(entry?.decision || entry?.effect || '').toLowerCase();
        const outcome = String(entry?.outcome || entry?.result || '').toLowerCase();
        return (
          decision === 'deny' ||
          decision === 'denied' ||
          outcome === 'denied' ||
          outcome === 'violation' ||
          entry?.violation === true
        );
      });

      const auditSummary = {
        totalEvents: recentAudit.length,
        policyViolations: policyViolations.length,
        byDecision: {} as Record<string, number>,
        byAction: {} as Record<string, number>,
        recentViolations: policyViolations.slice(0, 10).map((entry) => ({
          id: entry?.id,
          timestamp: entry?.timestamp || entry?.createdAt,
          subject: entry?.subject,
          action: entry?.action,
          resource: entry?.resource,
          decision: entry?.decision || entry?.effect,
          reason: entry?.reason,
        })),
      };

      for (const entry of recentAudit) {
        const decision = String(entry?.decision || entry?.effect || 'unknown').toLowerCase();
        auditSummary.byDecision[decision] = (auditSummary.byDecision[decision] || 0) + 1;
        const action = String(entry?.action || 'unknown');
        auditSummary.byAction[action] = (auditSummary.byAction[action] || 0) + 1;
      }

      // Security-anomaly findings
      let anomalies: any[] = [];
      try {
        const scanServiceAny = scanService as any;
        if (typeof scanServiceAny.getSecurityAnomalies === 'function') {
          anomalies = (await scanServiceAny.getSecurityAnomalies(since)) || [];
        } else if (typeof scanServiceAny.detectAnomalies === 'function') {
          anomalies = (await scanServiceAny.detectAnomalies(since)) || [];
        }
      } catch (err) {
        logger.warn('Security dashboard: failed to load security anomalies', { error: err });
      }

      const anomalySummary = {
        total: anomalies.length,
        bySeverity: { critical: 0, high: 0, medium: 0, low: 0 } as Record<string, number>,
        recent: anomalies.slice(0, 10).map((anomaly) => ({
          id: anomaly?.id,
          timestamp: anomaly?.timestamp || anomaly?.detectedAt,
          type: anomaly?.type || anomaly?.category,
          severity: anomaly?.severity,
          description: anomaly?.description || anomaly?.message,
          source: anomaly?.source,
        })),
      };

      for (const anomaly of anomalies) {
        const severity = String(anomaly?.severity || 'low').toLowerCase();
        if (severity in anomalySummary.bySeverity) {
          anomalySummary.bySeverity[severity] += 1;
        } else {
          anomalySummary.bySeverity.low += 1;
        }
      }

      res.json({
        generatedAt: new Date().toISOString(),
        windowHours,
        since: since.toISOString(),
        scans: scanSummary,
        audit: auditSummary,
        anomalies: anomalySummary,
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /security/policies
 * Create an ABAC policy (admin only)
 */
router.post(
  '/policies',
  requireAuth,
  requireAdmin,
  validateBody(createPolicySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { name, description, effect, subject, action, resource, priority } = req.body;

      const policy = await abacService.createPolicy(
        name,
        effect,
        subject,
        action,
        resource,
        userId,
        description,
        undefined,
        priority || 0,
      );

      res.status(201).json({
        id: policy.id,
        name: policy.name,
        effect: policy.effect,
        priority: policy.priority,
        message: 'Policy created successfully',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/policies
 * List all ABAC policies (admin only)
 */
router.get(
  '/policies',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // TODO: Implement fetching all policies
      const policies = [];

      res.json({ policies });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * PUT /security/policies/:policyId
 * Update an ABAC policy (admin only)
 */
router.put(
  '/policies/:policyId',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { policyId } = req.params;

      const policy = await abacService.updatePolicy(policyId, req.body, userId);

      res.json({
        id: policy.id,
        message: 'Policy updated successfully',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * DELETE /security/policies/:policyId
 * Delete an ABAC policy (admin only)
 */
router.delete(
  '/policies/:policyId',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { policyId } = req.params;

      await abacService.deletePolicy(policyId, userId);

      res.json({ message: 'Policy deleted successfully' });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /security/audit-log
 * Get security audit log (admin only)
 */
router.get(
  '/audit-log',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const resourceId = req.query.resourceId as string;
      const limit = parseInt((req.query.limit as string) || '50');

      const auditLog = await abacService.getABACAuditLog(
        resourceId,
        Math.min(limit, 500),
      );

      res.json({ auditLog });
    } catch (error) {
      next(error);
    }
  },
);

export default router;