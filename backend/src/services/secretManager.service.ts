import crypto from 'crypto';
import { EventEmitter } from 'events';
import { logger } from '../utils/logger';
import { cryptoService } from './crypto.service';
import { auditService } from './audit.service';

/**
 * Secret Manager Service
 *
 * Vault-compatible abstraction providing:
 *  - Encrypted storage (via crypto.service)
 *  - Versioned secret records
 *  - Role-based access control (RBAC) policy checks
 *  - Automated quarterly rotation scheduling
 *  - Rollback to prior versions
 *  - Audit trail for all secret operations
 *  - Git secret leakage detection hooks
 *
 * Zero secrets are stored in code; all values are resolved at runtime.
 */

export type SecretType =
  | 'api_key'
  | 'database_password'
  | 'jwt_secret'
  | 'encryption_key'
  | 'oauth_client_secret'
  | 'webhook_secret'
  | 'generic';

export type RotationPolicy = 'quarterly' | 'monthly' | 'weekly' | 'manual';

export interface SecretVersion {
  version: number;
  /** Encrypted ciphertext of the secret value */
  ciphertext: string;
  /** IV used for encryption */
  iv: string;
  /** Auth tag for AEAD ciphers */
  authTag?: string;
  /** Key version used to encrypt this secret version */
  keyVersion: string;
  createdAt: Date;
  createdBy: string;
  rotatedAt?: Date;
  rotatedBy?: string;
  /** Whether this version has been revoked */
  revoked: boolean;
  revokedAt?: Date;
  revokedBy?: string;
  /** Optional metadata (never contains the plaintext value) */
  metadata?: Record<string, unknown>;
}

export interface SecretRecord {
  id: string;
  name: string;
  path: string;
  type: SecretType;
  description?: string;
  /** Current active version number */
  currentVersion: number;
  versions: SecretVersion[];
  rotationPolicy: RotationPolicy;
  lastRotatedAt?: Date;
  nextRotationAt?: Date;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string;
  /** Roles permitted to read this secret */
  allowedRoles: string[];
  /** Roles permitted to rotate/rollback this secret */
  adminRoles: string[];
  /** Whether the secret is active */
  active: boolean;
  tags?: string[];
}

export interface AccessContext {
  principalId: string;
  roles: string[];
  /** Optional request correlation id for audit */
  requestId?: string;
  ipAddress?: string;
}

export interface RotationResult {
  secretId: string;
  previousVersion: number;
  newVersion: number;
  rotatedAt: Date;
  rotatedBy: string;
}

export interface RollbackResult {
  secretId: string;
  fromVersion: number;
  toVersion: number;
  rolledBackAt: Date;
  rolledBackBy: string;
}

export interface LeakageFinding {
  file: string;
  line: number;
  pattern: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  matchedSecretName?: string;
  snippet: string;
}

export interface LeakageScanResult {
  scannedAt: Date;
  filesScanned: number;
  findings: LeakageFinding[];
  clean: boolean;
}

export interface SecretManagerOptions {
  /** Namespace/prefix for secret paths (Vault-style) */
  namespace?: string;
  /** Default rotation policy for new secrets */
  defaultRotationPolicy?: RotationPolicy;
  /** Interval (ms) for rotation scheduler tick */
  rotationCheckIntervalMs?: number;
  /** Whether to auto-start the rotation scheduler */
  autoStartScheduler?: boolean;
}

/**
 * Patterns used by the git leakage detector. These are intentionally
 * conservative and match common credential shapes without embedding any
 * real credential values.
 */
const LEAKAGE_PATTERNS: Array<{
  name: string;
  regex: RegExp;
  severity: LeakageFinding['severity'];
}> = [
  {
    name: 'aws_access_key_id',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    severity: 'critical',
  },
  {
    name: 'private_key_block',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/g,
    severity: 'critical',
  },
  {
    name: 'generic_api_key_assignment',
    regex: /(?:api[_-]?key|apikey|secret[_-]?key)\s*[:=]\s*['"][A-Za-z0-9_\-]{16,}['"]/gi,
    severity: 'high',
  },
  {
    name: 'generic_password_assignment',
    regex: /(?:password|passwd|pwd)\s*[:=]\s*['"][^'"]{8,}['"]/gi,
    severity: 'high',
  },
  {
    name: 'bearer_token',
    regex: /Bearer\s+[A-Za-z0-9\-._~+/]{20,}=*/g,
    severity: 'high',
  },
  {
    name: 'jwt_like',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    severity: 'high',
  },
  {
    name: 'slack_token',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    severity: 'critical',
  },
  {
    name: 'github_token',
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    severity: 'critical',
  },
];

const ROTATION_INTERVAL_DAYS: Record<RotationPolicy, number | null> = {
  weekly: 7,
  monthly: 30,
  quarterly: 90,
  manual: null,
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export class SecretManagerService extends EventEmitter {
  private readonly namespace: string;
  private readonly defaultRotationPolicy: RotationPolicy;
  private readonly rotationCheckIntervalMs: number;
  private readonly secrets: Map<string, SecretRecord> = new Map();
  private rotationTimer: NodeJS.Timeout | null = null;
  private started = false;

  constructor(options: SecretManagerOptions = {}) {
    super();
    this.namespace = options.namespace ?? 'app';
    this.defaultRotationPolicy = options.defaultRotationPolicy ?? 'quarterly';
    this.rotationCheckIntervalMs = options.rotationCheckIntervalMs ?? 60 * 60 * 1000; // hourly

    if (options.autoStartScheduler) {
      this.startRotationScheduler();
    }
  }

  // ---------------------------------------------------------------------------
  // Secret lifecycle
  // ---------------------------------------------------------------------------

  /**
   * Create a new secret. The plaintext value is encrypted immediately and
   * never persisted in plaintext.
   */
  async createSecret(
    input: {
      name: string;
      value: string;
      type?: SecretType;
      description?: string;
      rotationPolicy?: RotationPolicy;
      allowedRoles?: string[];
      adminRoles?: string[];
      tags?: string[];
      metadata?: Record<string, unknown>;
    },
    ctx: AccessContext
  ): Promise<SecretRecord> {
    this.assertValidName(input.name);

    const path = this.buildPath(input.name);
    if (this.secrets.has(path)) {
      throw new Error(`Secret already exists at path: ${path}`);
    }

    const now = new Date();
    const encrypted = await this.encryptValue(input.value);

    const version: SecretVersion = {
      version: 1,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      keyVersion: encrypted.keyVersion,
      createdAt: now,
      createdBy: ctx.principalId,
      revoked: false,
      metadata: input.metadata,
    };

    const rotationPolicy = input.rotationPolicy ?? this.defaultRotationPolicy;

    const record: SecretRecord = {
      id: crypto.randomUUID(),
      name: input.name,
      path,
      type: input.type ?? 'generic',
      description: input.description,
      currentVersion: 1,
      versions: [version],
      rotationPolicy,
      lastRotatedAt: now,
      nextRotationAt: this.computeNextRotation(now, rotationPolicy),
      createdAt: now,
      updatedAt: now,
      createdBy: ctx.principalId,
      allowedRoles: input.allowedRoles ?? ['admin'],
      adminRoles: input.adminRoles ?? ['admin'],
      active: true,
      tags: input.tags,
    };

    this.secrets.set(path, record);

    await this.audit('secret.create', record, ctx, {
      version: 1,
      rotationPolicy,
    });

    this.emit('secret:created', { secretId: record.id, name: record.name });

    return this.sanitizeRecord(record);
  }

  /**
   * Retrieve and decrypt the current version of a secret.
   */
  async getSecret(name: string, ctx: AccessContext): Promise<string> {
    const record = this.requireRecord(name);
    this.assertAccess(record, ctx, 'read');

    const version = this.getVersion(record, record.currentVersion);
    if (version.revoked) {
      throw new Error(`Current version of secret "${name}" is revoked`);
    }

    const value = await this.decryptVersion(version);

    await this.audit('secret.read', record, ctx, {
      version: version.version,
    });

    return value;
  }

  /**
   * Retrieve a specific version of a secret (for rollback verification etc.).
   */
  async getSecretVersion(
    name: string,
    versionNumber: number,
    ctx: AccessContext
  ): Promise<string> {
    const record = this.requireRecord(name);
    this.assertAccess(record, ctx, 'read');

    const version = this.getVersion(record, versionNumber);
    if (version.revoked) {
      throw new Error(
        `Version ${versionNumber} of secret "${name}" is revoked`
      );
    }

    const value = await this.decryptVersion(version);

    await this.audit('secret.read_version', record, ctx, {
      version: versionNumber,
    });

    return value;
  }

  /**
   * Rotate a secret to a new value, creating a new version.
   */
  async rotateSecret(
    name: string,
    newValue: string,
    ctx: AccessContext,
    metadata?: Record<string, unknown>
  ): Promise<RotationResult> {
    const record = this.requireRecord(name);
    this.assertAccess(record, ctx, 'rotate');

    const now = new Date();
    const previousVersion = record.currentVersion;
    const newVersionNumber = previousVersion + 1;

    const encrypted = await this.encryptValue(newValue);

    const version: SecretVersion = {
      version: newVersionNumber,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      keyVersion: encrypted.keyVersion,
      createdAt: now,
      createdBy: ctx.principalId,
      rotatedAt: now,
      rotatedBy: ctx.principalId,
      revoked: false,
      metadata,
    };

    record.versions.push(version);
    record.currentVersion = newVersionNumber;
    record.lastRotatedAt = now;
    record.nextRotationAt = this.computeNextRotation(
      now,
      record.rotationPolicy
    );
    record.updatedAt = now;

    await this.audit('secret.rotate', record, ctx, {
      previousVersion,
      newVersion: newVersionNumber,
    });

    this.emit('secret:rotated', {
      secretId: record.id,
      name: record.name,
      previousVersion,
      newVersion: newVersionNumber,
    });

    return {
      secretId: record.id,
      previousVersion,
      newVersion: newVersionNumber,
      rotatedAt: now,
      rotatedBy: ctx.principalId,
    };
  }

  /**
   * Roll back a secret to a prior version. The prior version becomes the
   * current version again; intermediate versions are marked revoked.
   */
  async rollbackSecret(
    name: string,
    targetVersion: number,
    ctx: AccessContext
  ): Promise<RollbackResult> {
    const record = this.requireRecord(name);
    this.assertAccess(record, ctx, 'rotate');

    const target = this.getVersion(record, targetVersion);
    if (target.revoked) {
      throw new Error(
        `Cannot roll back to revoked version ${targetVersion} of secret "${name}"`
      );
    }

    const now = new Date();
    const fromVersion = record.currentVersion;

    if (targetVersion === fromVersion) {
      throw new Error(`Secret "${name}" is already at version ${targetVersion}`);
    }

    // Revoke versions newer than the target
    for (const v of record.versions) {
      if (v.version > targetVersion && !v.revoked) {
        v.revoked = true;
        v.revokedAt = now;
        v.revokedBy = ctx.principalId;
      }
    }

    record.currentVersion = targetVersion;
    record.updatedAt = now;

    await this.audit('secret.rollback', record, ctx, {
      fromVersion,
      toVersion: targetVersion,
    });

    this.emit('secret:rolled_back', {
      secretId: record.id,
      name: record.name,
      fromVersion,
      toVersion: targetVersion,
    });

    return {
      secretId: record.id,
      fromVersion,
      toVersion: targetVersion,
      rolledBackAt: now,
      rolledBackBy: ctx.principalId,
    };
  }

  /**
   * Revoke a specific version of a secret.
   */
  async revokeVersion(
    name: string,
    versionNumber: number,
    ctx: AccessContext
  ): Promise<void> {
    const record = this.requireRecord(name);
    this.assertAccess(record, ctx, 'rotate');

    const version = this.getVersion(record, versionNumber);
    if (version.revoked) {
      return;
    }

    version.revoked = true;
    version.revokedAt = new Date();
    version.revokedBy = ctx.principalId;
    record.updatedAt = new Date();

    await this.audit('secret.revoke_version', record, ctx, {
      version: versionNumber,
    });
  }

  /**
   * Delete a secret entirely (soft delete by deactivating).
   */
  async deleteSecret(name: string, ctx: AccessContext): Promise<void> {
    const record = this.requireRecord(name);
    this.assertAccess(record, ctx, 'rotate');

    record.active = false;
    record.updatedAt = new Date();

    await this.audit('secret.delete', record, ctx, {});
    this.emit('secret:deleted', { secretId: record.id, name: record.name });
  }

  /**
   * List secret metadata (never returns plaintext values).
   */
  listSecrets(ctx: AccessContext): Array<Omit<SecretRecord, 'versions'> & {
    versionCount: number;
  }> {
    const results: Array<Omit<SecretRecord, 'versions'> & {
      versionCount: number;
    }> = [];

    for (const record of this.secrets.values()) {
      if (!record.active) continue;
      if (!this.hasAccess(record, ctx, 'read')) continue;
      const { versions, ...rest } = record;
      results.push({ ...rest, versionCount: versions.length });
    }

    return results;
  }

  /**
   * Get metadata for a single secret (no plaintext).
   */
  getSecretMetadata(
    name: string,
    ctx: AccessContext
  ): Omit<SecretRecord, 'versions'> & { versionCount: number } {
    const record = this.requireRecord(name);
    this.assertAccess(record, ctx, 'read');
    const { versions, ...rest } = record;
    return { ...rest, versionCount: versions.length };
  }

  // ---------------------------------------------------------------------------
  // Rotation scheduling
  // ---------------------------------------------------------------------------

  startRotationScheduler(): void {
    if (this.started) return;
    this.started = true;
    this.rotationTimer = setInterval(() => {
      this.runDueRotations().catch((err) => {
        logger.error('Secret rotation scheduler error', { error: err });
      });
    }, this.rotationCheckIntervalMs);
    // Do not keep the process alive solely for the scheduler
    if (typeof this.rotationTimer.unref === 'function') {
      this.rotationTimer.unref();
    }
  }

  stopRotationScheduler(): void {
    if (this.rotationTimer) {
      clearInterval(this.rotationTimer);
      this.rotationTimer = null;
    }
    this.started = false;
  }

  /**
   * Identify secrets that are due for rotation. Emits `secret:rotation_due`
   * events so an external rotator (e.g. a job that generates new credentials
   * with the upstream provider) can supply the new value.
   */
  async runDueRotations(): Promise<string[]> {
    const now = new Date();
    const due: string[] = [];

    for (const record of this.secrets.values()) {
      if (!record.active) continue;
      if (record.rotationPolicy === 'manual') continue;
      if (!record.nextRotationAt) continue;
      if (record.nextRotationAt <= now) {
        due.push(record.name);
        this.emit('secret:rotation_due', {
          secretId: record.id,
          name: record.name,
          dueAt: record.nextRotationAt,
          policy: record.rotationPolicy,
        });
      }
    }

    if (due.length > 0) {
      logger.warn('Secrets due for rotation', { secrets: due });
    }

    return due;
  }

  /**
   * Compute the next rotation date for a given policy.
   */
  computeNextRotation(from: Date, policy: RotationPolicy): Date | undefined {
    const days = ROTATION_INTERVAL_DAYS[policy];
    if (days === null) return undefined;
    return new Date(from.getTime() + days * MS_PER_DAY);
  }

  // ---------------------------------------------------------------------------
  // RBAC
  // ---------------------------------------------------------------------------

  private hasAccess(
    record: SecretRecord,
    ctx: AccessContext,
    action: 'read' | 'rotate'
  ): boolean {
    const roles = ctx.roles ?? [];
    if (roles.includes('superadmin')) return true;

    if (action === 'read') {
      return roles.some(
        (r) => record.allowedRoles.includes(r) || record.adminRoles.includes(r)
      );
    }

    // rotate / admin actions
    return roles.some((r) => record.adminRoles.includes(r));
  }

  private assertAccess(
    record: SecretRecord,
    ctx: AccessContext,
    action: 'read' | 'rotate'
  ): void {
    if (!this.hasAccess(record, ctx, action)) {
      throw new Error(
        `Access denied: principal "${ctx.principalId}" lacks "${action}" permission for secret "${record.name}"`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Encryption helpers (delegated to crypto.service)
  // ---------------------------------------------------------------------------

  private async encryptValue(value: string): Promise<{
    ciphertext: string;
    iv: string;
    authTag?: string;
    keyVersion: string;
  }> {
    // cryptoService is expected to expose encrypt/decrypt with a managed key.
    const result = await cryptoService.encrypt(value);
    return {
      ciphertext: result.ciphertext,
      iv: result.iv,
      authTag: result.authTag,
      keyVersion: result.keyVersion ?? 'v1',
    };
  }

  private async decryptVersion(version: SecretVersion): Promise<string> {
    return cryptoService.decrypt({
      ciphertext: version.ciphertext,
      iv: version.iv,
      authTag: version.authTag,
      keyVersion: version.keyVersion,
    });
  }

  // ---------------------------------------------------------------------------
  // Audit trail
  // ---------------------------------------------------------------------------

  private async audit(
    action: string,
    record: SecretRecord,
    ctx: AccessContext,
    details: Record<string, unknown>
  ): Promise<void> {
    try {
      await auditService.log({
        action,
        resourceType: 'secret',
        resourceId: record.id,
        resourceName: record.name,
        principalId: ctx.principalId,
        roles: ctx.roles,
        requestId: ctx.requestId,
        ipAddress: ctx.ipAddress,
        details,
        timestamp: new Date(),
      });
    } catch (err) {
      // Audit failures must not silently drop; log loudly.
      logger.error('Failed to write secret audit entry', {
        action,
        secret: record.name,
        error: err,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Leakage detection (git scanning)
  // ---------------------------------------------------------------------------

  /**
   * Scan a set of file contents for secret leakage. Intended to be invoked
   * from a pre-commit hook or CI job that feeds changed files.
   */
  async scanForLeakage(
    files: Array<{ path: string; content: string }>
  ): Promise<LeakageScanResult> {
    const findings: LeakageFinding[] = [];

    for (const file of files) {
      const lines = file.content.split(/\r?\n/);
      for (const pattern of LEAKAGE_PATTERNS) {
        // Reset lastIndex for global regexes
        pattern.regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.regex.exec(file.content)) !== null) {
          const index = match.index;
          const lineNumber =
            file.content.slice(0, index).split(/\r?\n/).length;
          const snippet = this.redactSnippet(
            lines[lineNumber - 1] ?? match[0]
          );
          findings.push({
            file: file.path,
            line: lineNumber,
            pattern: pattern.name,
            severity: pattern.severity,
            snippet,
          });
        }
      }
    }

    const result: LeakageScanResult = {
      scannedAt: new Date(),
      filesScanned: files.length,
      findings,
      clean: findings.length === 0,
    };

    if (!result.clean) {
      logger.error('Secret leakage detected', {
        count: findings.length,
        files: [...new Set(findings.map((f) => f.file))],
      });
      this.emit('secret:leakage_detected', result);
    }

    return result;
  }

  /**
   * Hook for git pre-commit / CI integration. Accepts raw file paths and a
   * reader function so the service stays decoupled from the filesystem.
   */
  async scanGitFiles(
    filePaths: string[],
    readFile: (path: string) => Promise<string>
  ): Promise<LeakageScanResult> {
    const files: Array<{ path: string; content: string }> = [];
    for (const p of filePaths) {
      try {
        const content = await readFile(p);
        files.push({ path: p, content });
      } catch (err) {
        logger.warn('Leakage scan could not read file', { path: p, error: err });
      }
    }
    return this.scanForLeakage(files);
  }

  private redactSnippet(line: string): string {
    const trimmed = line.trim();
    if (trimmed.length <= 8) return '***';
    return `${trimmed.slice(0, 4)}***${trimmed.slice(-4)}`;
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private buildPath(name: string): string {
    const clean = name.replace(/^\/+/, '');
    return `${this.namespace}/${clean}`;
  }

  private assertValidName(name: string): void {
    if (!name || typeof name !== 'string') {
      throw new Error('Secret name is required');
    }
    if (!/^[A-Za-z0-9._\-/]+$/.test(name)) {
      throw new Error(
        `Invalid secret name "${name}". Allowed characters: letters, digits, . _ - /`
      );
    }
  }

  private requireRecord(name: string): SecretRecord {
    const path = this.buildPath(name);
    const record = this.secrets.get(path);
    if (!record || !record.active) {
      throw new Error(`Secret not found: ${name}`);
    }
    return record;
  }

  private getVersion(record: SecretRecord, versionNumber: number): SecretVersion {
    const version = record.versions.find((v) => v.version === versionNumber);
    if (!version) {
      throw new Error(
        `Version ${versionNumber} not found for secret "${record.name}"`
      );
    }
    return version;
  }

  private sanitizeRecord(record: SecretRecord): SecretRecord {
    // Return a copy without ciphertext material
    return {
      ...record,
      versions: record.versions.map((v) => ({
        ...v,
        ciphertext: '[redacted]',
        iv: '[redacted]',
        authTag: v.authTag ? '[redacted]' : undefined,
      })),
    };
  }
}

// Default singleton instance
export const secretManager = new SecretManagerService({
  namespace: process.env.SECRET_NAMESPACE || 'app',
  defaultRotationPolicy: 'quarterly',
  autoStartScheduler: process.env.NODE_ENV === 'production',
});

export default secretManager;