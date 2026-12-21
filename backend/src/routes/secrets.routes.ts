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
});

const rotateSecretSchema = z.object({
  secretId: z.string().min(1),
  newValue: z.string().min(1),
  reason: z.string().optional(),
});

const deleteSecretSchema = z.object({
  secretId: z.string().min(1),
});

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
      const { name, type, value, rotationInterval, expiresAt } = req.body;

      const secret = await secretsService.createSecret(
        name,
        type,
        value,
        userId,
        rotationInterval,
        expiresAt ? new Date(expiresAt) : undefined,
      );

      res.status(201).json({
        id: secret.id,
        name: secret.name,
        type: secret.type,
        rotationInterval: secret.rotationInterval,
        nextRotationAt: secret.nextRotationAt,
        expiresAt: secret.expiresAt,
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
