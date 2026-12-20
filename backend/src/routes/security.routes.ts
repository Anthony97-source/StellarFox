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
  type: z.enum(['sast', 'dast', 'dependency', 'container']),
  target: z.string().optional(),
});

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
        default:
          throw new AppError(400, 'Invalid scan type');
      }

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

      res.json({
        scan,
        vulnerabilities,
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