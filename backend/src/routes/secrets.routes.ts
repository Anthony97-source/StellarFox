/**
 * Secrets Management Routes
 * Endpoints for managing encrypted secrets
 */

import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import * as secretsService from '../services/secrets.service';
import { AppError } from '../utils/AppError';
import { requireAuth } from '../middleware/auth.middleware';
import { requireAdmin } from '../middleware/abac.middleware';
import { validateBody } from '../api/middleware/validate';
import { logger } from '../utils/logger';

const router = Router();

// Schemas
const createSecretSchema = z.object({
  name: z.string().min(1).max(255),
  type: z.enum(['api_key', 'database_url', 'token', 'custom']),
  value: z.string().min(1),
  rotationInterval: z.number().int().positive().optional(),
  expiresAt: z.string().datetime().optional(),
  // DR: replicate the secret to secondary regions for failover
  replicateRegions: z.array(z.string().min(1).max(64)).max(10).optional(),
  // K8s: mark secret as a service account token / kubeconfig style secret
  serviceAccountName: z.string().min(1).max(255).optional(),
  namespace: z.string().min(1).max(253).optional(),
});

const rotateSecretSchema = z.object({
  secretId: z.string().min(1),
  newValue: z.string().min(1),
  reason: z.string().optional(),
});

const deleteSecretSchema = z.object({
  secretId: z.string().min(1),
});

const replicationSchema = z.object({
  secretId: z.string().min(1),
  regions: z.array(z.string().min(1).max(64)).min(1).max(10),
});

const rotationPolicySchema = z.object({
  secretId: z.string().min(1),
  rotationInterval: z.number().int().positive(),
  enforce: z.boolean().optional(),
});

const k8sEncryptionConfigSchema = z.object({
  provider: z.enum(['kms', 'hsm', 'aescbc']),
  keyId: z.string().min(1).max(512),
  resources: z.array(z.string().min(1)).min(1),
  identity: z.string().min(1).optional(),
});

const serviceAccountSecretSchema = z.object({
  namespace: z.string().min(1).max(253),
  serviceAccountName: z.string().min(1).max(255),
  audience: z.string().min(1).max(512).optional(),
  expirationSeconds: z.number().int().min(600).max(86400).optional(),
});

/**
 * Validate a Kubernetes encryption-at-rest configuration.
 * Ensures a KMS/HSM-backed provider is used and that secrets are covered.
 */
function validateK8sEncryptionConfig(config: z.infer<typeof k8sEncryptionConfigSchema>): void {
  if (config.provider === 'aescbc') {
    throw new AppError(400, 'aescbc provider is not permitted; use KMS or HSM backed encryption');
  }
  if (!config.resources.some((r) => r === 'secrets' || r.endsWith('.secrets'))) {
    throw new AppError(400, 'Encryption configuration must cover the "secrets" resource');
  }
}

const rollbackSecretSchema = z.object({
  secretId: z.string().min(1),
  version: z.number().int().positive(),
  reason: z.string().max(500).optional(),
});

const updateRotationSchema = z.object({
  secretId: z.string().min(1),
  rotationInterval: z.number().int().positive().nullable(),
  nextRotationAt: z.string().datetime().optional(),
});

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(500).optional(),
  action: z.string().max(100).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

/**
 * @swagger
 * tags:
 *   name: Secrets
 *   description: Encrypted Secrets Management
 */

/**
 * POST /secrets/create
 * Create a new encrypted secret (admin only)
 */
router.post(
  '/create',
  requireAuth,
  requireAdmin,
  validateBody(createSecretSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const {
        name,
        type,
        value,
        rotationInterval,
        expiresAt,
        replicateRegions,
        serviceAccountName,
        namespace,
      } = req.body;

      const secret = await secretsService.createSecret(
        name,
        type,
        value,
        userId,
        rotationInterval,
        expiresAt ? new Date(expiresAt) : undefined,
      );

      // DR: replicate to secondary regions when requested
      if (replicateRegions && replicateRegions.length > 0) {
        await secretsService.replicateSecret(secret.id, replicateRegions, userId);
      }

      // K8s: register service account secret metadata for rotation tracking
      if (serviceAccountName) {
        await secretsService.registerServiceAccountSecret(
          secret.id,
          namespace || 'default',
          serviceAccountName,
          userId,
        );
      }

      logger.info('Secret created', {
        secretId: secret.id,
        type: secret.type,
        replicatedRegions: replicateRegions?.length ?? 0,
        serviceAccount: serviceAccountName || null,
      });

      res.status(201).json({
        id: secret.id,
        name: secret.name,
        type: secret.type,
        rotationInterval: secret.rotationInterval,
        nextRotationAt: secret.nextRotationAt,
        expiresAt: secret.expiresAt,
        replicatedRegions: replicateRegions || [],
        message: 'Secret created successfully',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /secrets/:identifier
 * Retrieve a secret by ID or name (admin only)
 */
router.get(
  '/:identifier',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { identifier } = req.params;

      const secret = await secretsService.getSecret(identifier, userId);

      if (!secret) {
        throw new AppError(404, 'Secret not found');
      }

      res.json({
        id: secret.id,
        name: secret.name,
        type: secret.type,
        value: secret.value,
        rotationInterval: secret.rotationInterval,
        nextRotationAt: secret.nextRotationAt,
        expiresAt: secret.expiresAt,
        createdAt: secret.createdAt,
        updatedAt: secret.updatedAt,
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /secrets/rotate
 * Rotate a secret (admin only)
 */
router.post(
  '/rotate',
  requireAuth,
  requireAdmin,
  validateBody(rotateSecretSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { secretId, newValue, reason } = req.body;

      const rotation = await secretsService.rotateSecret(
        secretId,
        newValue,
        userId,
        reason || 'manual_rotation',
      );

      res.json({
        rotationId: rotation.id,
        secretId: rotation.secretId,
        rotatedAt: rotation.rotatedAt,
        status: rotation.status,
        message: 'Secret rotated successfully',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /secrets/delete
 * Delete/archive a secret (admin only)
 */
router.post(
  '/delete',
  requireAuth,
  requireAdmin,
  validateBody(deleteSecretSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { secretId } = req.body;

      await secretsService.deleteSecret(secretId, userId);

      res.json({ message: 'Secret deleted successfully' });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /secrets
 * List all secrets (admin only, without values)
 */
router.get(
  '/',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;

      const secrets = await secretsService.listSecrets(userId);

      res.json({ secrets });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /secrets/replicate
 * Replicate a secret to secondary regions for DR failover (admin only)
 */
router.post(
  '/replicate',
  requireAuth,
  requireAdmin,
  validateBody(replicationSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { secretId, regions } = req.body;

      const replicas = await secretsService.replicateSecret(secretId, regions, userId);

      res.json({
        secretId,
        regions,
        replicas,
        message: 'Secret replicated successfully',
      });
 * GET /secrets/:secretId/versions
 * List version metadata for a secret (admin only, without values)
 */
router.get(
  '/:secretId/versions',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { secretId } = req.params;

      const versions = await secretsService.listSecretVersions(secretId, userId);

      res.json({ versions });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /secrets/rotation-policy
 * Configure or enforce a rotation policy for a secret (admin only)
 */
router.post(
  '/rotation-policy',
  requireAuth,
  requireAdmin,
  validateBody(rotationPolicySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { secretId, rotationInterval, enforce } = req.body;

      const policy = await secretsService.setRotationPolicy(
        secretId,
        rotationInterval,
        enforce ?? true,
        userId,
      );

      res.json({
        secretId,
        rotationInterval: policy.rotationInterval,
        enforced: policy.enforced,
        nextRotationAt: policy.nextRotationAt,
        message: 'Rotation policy updated successfully',
 * POST /secrets/rollback
 * Roll a secret back to a previous version (admin only)
 */
router.post(
  '/rollback',
  requireAuth,
  requireAdmin,
  validateBody(rollbackSecretSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { secretId, version, reason } = req.body;

      const result = await secretsService.rollbackSecret(
        secretId,
        version,
        userId,
        reason || 'manual_rollback',
      );

      logger.info('Secret rolled back', { secretId, version, userId });

      res.json({
        secretId: result.secretId,
        version: result.version,
        rolledBackAt: result.rolledBackAt,
        message: 'Secret rolled back successfully',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /secrets/k8s/validate-encryption
 * Validate a Kubernetes secret encryption-at-rest configuration (admin only)
 */
router.post(
  '/k8s/validate-encryption',
  requireAuth,
  requireAdmin,
  validateBody(k8sEncryptionConfigSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const config = req.body as z.infer<typeof k8sEncryptionConfigSchema>;
      validateK8sEncryptionConfig(config);

      res.json({
        valid: true,
        provider: config.provider,
        resources: config.resources,
        message: 'Kubernetes encryption configuration is valid',
 * POST /secrets/rotation-schedule
 * Update the rotation schedule for a secret (admin only)
 */
router.post(
  '/rotation-schedule',
  requireAuth,
  requireAdmin,
  validateBody(updateRotationSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { secretId, rotationInterval, nextRotationAt } = req.body;

      const updated = await secretsService.updateRotationSchedule(
        secretId,
        rotationInterval,
        userId,
        nextRotationAt ? new Date(nextRotationAt) : undefined,
      );

      res.json({
        secretId: updated.id,
        rotationInterval: updated.rotationInterval,
        nextRotationAt: updated.nextRotationAt,
        message: 'Rotation schedule updated successfully',
      });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * POST /secrets/k8s/service-account
 * Issue a short-lived secret for a Kubernetes service account (admin only)
 */
router.post(
  '/k8s/service-account',
  requireAuth,
  requireAdmin,
  validateBody(serviceAccountSecretSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;
      const { namespace, serviceAccountName, audience, expirationSeconds } = req.body;

      const issued = await secretsService.issueServiceAccountSecret(
        namespace,
        serviceAccountName,
        userId,
        audience,
        expirationSeconds,
      );

      res.status(201).json({
        namespace,
        serviceAccountName,
        expiresAt: issued.expiresAt,
        message: 'Service account secret issued successfully',
      });
 * GET /secrets/rotation/due
 * List secrets due for rotation (admin only)
 */
router.get(
  '/rotation/due',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = (req as any).userId;

      const due = await secretsService.getSecretsDueForRotation(userId);

      res.json({ secrets: due });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /secrets/:secretId/audit-log
 * Get audit log for a secret (admin only)
 */
router.get(
  '/:secretId/audit-log',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { secretId } = req.params;
      const parsed = auditQuerySchema.parse({
        limit: req.query.limit,
        action: req.query.action,
        from: req.query.from,
        to: req.query.to,
      });

      const auditLog = await secretsService.getSecretAuditLog(secretId, {
        limit: parsed.limit ?? 50,
        action: parsed.action,
        from: parsed.from ? new Date(parsed.from) : undefined,
        to: parsed.to ? new Date(parsed.to) : undefined,
      });

      res.json({ auditLog });
    } catch (error) {
      next(error);
    }
  },
);

/**
 * GET /secrets/audit-log
 * Get the global secrets audit trail (admin only)
 */
router.get(
  '/audit-log',
  requireAuth,
  requireAdmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = auditQuerySchema.parse({
        limit: req.query.limit,
        action: req.query.action,
        from: req.query.from,
        to: req.query.to,
      });

      const auditLog = await secretsService.getAuditTrail({
        limit: parsed.limit ?? 100,
        action: parsed.action,
        from: parsed.from ? new Date(parsed.from) : undefined,
        to: parsed.to ? new Date(parsed.to) : undefined,
      });

      res.json({ auditLog });
    } catch (error) {
      next(error);
    }
  },
);

export default router;
