import { EventEmitter } from 'events';
import { v4 as uuidv4 } from 'uuid';

/**
 * GDPR Compliance Service
 *
 * Implements:
 *  - Consent capture / withdrawal
 *  - Data subject request lifecycle (access, export, erasure, rectification, portability)
 *  - Processing agreements (DPA) and Data Protection Impact Assessments (DPIA)
 *  - Breach notification workflow
 *  - Retention policy enforcement
 *  - Audit logging of every action
 */

export type ConsentPurpose =
  | 'marketing'
  | 'analytics'
  | 'essential'
  | 'personalization'
  | 'third_party_sharing';

export type ConsentStatus = 'granted' | 'withdrawn' | 'expired';

export interface ConsentRecord {
  id: string;
  subjectId: string;
  purpose: ConsentPurpose;
  status: ConsentStatus;
  grantedAt?: Date;
  withdrawnAt?: Date;
  expiresAt?: Date;
  ipAddress?: string;
  userAgent?: string;
  version: string;
  metadata?: Record<string, unknown>;
}

export type DataSubjectRequestType =
  | 'access'
  | 'export'
  | 'erasure'
  | 'rectification'
  | 'portability';

export type DataSubjectRequestStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'rejected';

export interface DataSubjectRequest {
  id: string;
  subjectId: string;
  type: DataSubjectRequestType;
  status: DataSubjectRequestStatus;
  requestedAt: Date;
  dueAt: Date;
  completedAt?: Date;
  attempts: number;
  maxAttempts: number;
  lastError?: string;
  format?: 'json' | 'csv';
  payload?: unknown;
  rectification?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface ExportResult {
  requestId: string;
  subjectId: string;
  format: 'json' | 'csv';
  data: string;
  recordCount: number;
  generatedAt: Date;
}

export interface ProcessingAgreement {
  id: string;
  processorName: string;
  processorContact: string;
  controllerName: string;
  purposes: string[];
  dataCategories: string[];
  subProcessors: string[];
  signedAt: Date;
  expiresAt?: Date;
  transferMechanisms?: string[];
  status: 'active' | 'expired' | 'terminated';
}

export interface ImpactAssessment {
  id: string;
  title: string;
  description: string;
  processingActivity: string;
  risks: Array<{
    description: string;
    likelihood: 'low' | 'medium' | 'high';
    severity: 'low' | 'medium' | 'high';
    mitigation: string;
  }>;
  dpoApproved: boolean;
  approvedBy?: string;
  approvedAt?: Date;
  createdAt: Date;
  status: 'draft' | 'under_review' | 'approved' | 'rejected';
}

export interface BreachNotification {
  id: string;
  title: string;
  description: string;
  detectedAt: Date;
  occurredAt?: Date;
  affectedSubjects: string[];
  dataCategories: string[];
  severity: 'low' | 'medium' | 'high' | 'critical';
  containmentMeasures: string[];
  notifiedAuthorityAt?: Date;
  notifiedSubjectsAt?: Date;
  status: 'detected' | 'investigating' | 'contained' | 'notified' | 'closed';
  authorityReference?: string;
}

export interface RetentionPolicy {
  id: string;
  dataCategory: string;
  retentionDays: number;
  action: 'delete' | 'anonymize';
  legalBasis: string;
  createdAt: Date;
  active: boolean;
}

export interface AuditEntry {
  id: string;
  timestamp: Date;
  action: string;
  subjectId?: string;
  actorId?: string;
  resourceType?: string;
  resourceId?: string;
  details?: Record<string, unknown>;
}

export interface DataStoreAdapter {
  /** Collect all personal data for a subject. */
  collectSubjectData(subjectId: string): Promise<Record<string, unknown>>;
  /** Apply rectification updates to a subject's data. */
  rectifySubjectData(
    subjectId: string,
    updates: Record<string, unknown>,
  ): Promise<void>;
  /** Anonymize a subject's data (irreversible). */
  anonymizeSubject(subjectId: string): Promise<void>;
  /** Delete a subject's data. */
  deleteSubject(subjectId: string): Promise<void>;
  /** Find subjects whose data in a category is older than the cutoff. */
  findExpiredSubjects(
    dataCategory: string,
    cutoff: Date,
  ): Promise<string[]>;
}

export interface GdprServiceOptions {
  store: DataStoreAdapter;
  /** Days allowed for erasure SLA. Defaults to 30. */
  erasureSlaDays?: number;
  /** Days allowed for general DSR completion. Defaults to 30. */
  requestSlaDays?: number;
  /** Maximum retry attempts for export/erasure. Defaults to 5. */
  maxAttempts?: number;
  /** Retry backoff in milliseconds. Defaults to 1000. */
  retryBackoffMs?: number;
  /** Clock injection for testing. */
  now?: () => Date;
}

const DEFAULT_ERASURE_SLA_DAYS = 30;
const DEFAULT_REQUEST_SLA_DAYS = 30;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_BACKOFF_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return '';
  const headers = Array.from(
    rows.reduce<Set<string>>((set, row) => {
      Object.keys(row).forEach((k) => set.add(k));
      return set;
    }, new Set<string>()),
  );
  const escape = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    const str =
      typeof value === 'object' ? JSON.stringify(value) : String(value);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [headers.map(escape).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escape(row[h])).join(','));
  }
  return lines.join('\n');
}

function flattenToRows(data: Record<string, unknown>): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          rows.push({ category: key, ...(item as Record<string, unknown>) });
        } else {
          rows.push({ category: key, value: item });
        }
      }
    } else if (value && typeof value === 'object') {
      rows.push({ category: key, ...(value as Record<string, unknown>) });
    } else {
      rows.push({ category: key, value });
    }
  }
  return rows;
}

export class GdprService extends EventEmitter {
  private readonly store: DataStoreAdapter;
  private readonly erasureSlaDays: number;
  private readonly requestSlaDays: number;
  private readonly maxAttempts: number;
  private readonly retryBackoffMs: number;
  private readonly now: () => Date;

  private readonly consents = new Map<string, ConsentRecord>();
  private readonly requests = new Map<string, DataSubjectRequest>();
  private readonly agreements = new Map<string, ProcessingAgreement>();
  private readonly assessments = new Map<string, ImpactAssessment>();
  private readonly breaches = new Map<string, BreachNotification>();
  private readonly retentionPolicies = new Map<string, RetentionPolicy>();
  private readonly auditLog: AuditEntry[] = [];

  // Success tracking for export operations
  private exportAttempts = 0;
  private exportSuccesses = 0;

  constructor(options: GdprServiceOptions) {
    super();
    if (!options || !options.store) {
      throw new Error('GdprService requires a store adapter');
    }
    this.store = options.store;
    this.erasureSlaDays = options.erasureSlaDays ?? DEFAULT_ERASURE_SLA_DAYS;
    this.requestSlaDays = options.requestSlaDays ?? DEFAULT_REQUEST_SLA_DAYS;
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    this.retryBackoffMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS;
    this.now = options.now ?? (() => new Date());
  }

  // ---------------------------------------------------------------------------
  // Audit
  // ---------------------------------------------------------------------------

  private audit(
    action: string,
    details: {
      subjectId?: string;
      actorId?: string;
      resourceType?: string;
      resourceId?: string;
      details?: Record<string, unknown>;
    } = {},
  ): AuditEntry {
    const entry: AuditEntry = {
      id: uuidv4(),
      timestamp: this.now(),
      action,
      ...details,
    };
    this.auditLog.push(entry);
    this.emit('audit', entry);
    return entry;
  }

  getAuditLog(filter?: {
    subjectId?: string;
    action?: string;
    since?: Date;
  }): AuditEntry[] {
    return this.auditLog.filter((entry) => {
      if (filter?.subjectId && entry.subjectId !== filter.subjectId) return false;
      if (filter?.action && entry.action !== filter.action) return false;
      if (filter?.since && entry.timestamp < filter.since) return false;
      return true;
    });
  }

  // ---------------------------------------------------------------------------
  // Consent management
  // ---------------------------------------------------------------------------

  captureConsent(input: {
    subjectId: string;
    purpose: ConsentPurpose;
    version?: string;
    ipAddress?: string;
    userAgent?: string;
    expiresAt?: Date;
    metadata?: Record<string, unknown>;
  }): ConsentRecord {
    if (!input.subjectId) throw new Error('subjectId is required');
    if (!input.purpose) throw new Error('purpose is required');

    const record: ConsentRecord = {
      id: uuidv4(),
      subjectId: input.subjectId,
      purpose: input.purpose,
      status: 'granted',
      grantedAt: this.now(),
      expiresAt: input.expiresAt,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
      version: input.version ?? '1.0',
      metadata: input.metadata,
    };
    this.consents.set(record.id, record);
    this.audit('consent.granted', {
      subjectId: record.subjectId,
      resourceType: 'consent',
      resourceId: record.id,
      details: { purpose: record.purpose, version: record.version },
    });
    this.emit('consent:granted', record);
    return record;
  }

  withdrawConsent(consentId: string, reason?: string): ConsentRecord {
    const record = this.consents.get(consentId);
    if (!record) throw new Error(`Consent not found: ${consentId}`);
    if (record.status === 'withdrawn') return record;

    record.status = 'withdrawn';
    record.withdrawnAt = this.now();
    if (reason) {
      record.metadata = { ...(record.metadata ?? {}), withdrawalReason: reason };
    }
    this.audit('consent.withdrawn', {
      subjectId: record.subjectId,
      resourceType: 'consent',
      resourceId: record.id,
      details: { purpose: record.purpose, reason },
    });
    this.emit('consent:withdrawn', record);
    return record;
  }

  withdrawAllConsents(subjectId: string, reason?: string): ConsentRecord[] {
    const withdrawn: ConsentRecord[] = [];
    for (const record of this.consents.values()) {
      if (record.subjectId === subjectId && record.status === 'granted') {
        withdrawn.push(this.withdrawConsent(record.id, reason));
      }
    }
    return withdrawn;
  }

  getConsents(subjectId: string): ConsentRecord[] {
    const result: ConsentRecord[] = [];
    const now = this.now();
    for (const record of this.consents.values()) {
      if (record.subjectId !== subjectId) continue;
      if (
        record.status === 'granted' &&
        record.expiresAt &&
        record.expiresAt <= now
      ) {
        record.status = 'expired';
      }
      result.push(record);
    }
    return result;
  }

  hasConsent(subjectId: string, purpose: ConsentPurpose): boolean {
    const now = this.now();
    for (const record of this.consents.values()) {
      if (
        record.subjectId === subjectId &&
        record.purpose === purpose &&
        record.status === 'granted' &&
        (!record.expiresAt || record.expiresAt > now)
      ) {
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Data subject requests
  // ---------------------------------------------------------------------------

  createRequest(input: {
    subjectId: string;
    type: DataSubjectRequestType;
    format?: 'json' | 'csv';
    rectification?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  }): DataSubjectRequest {
    if (!input.subjectId) throw new Error('subjectId is required');
    if (!input.type) throw new Error('type is required');

    const requestedAt = this.now();
    const slaDays =
      input.type === 'erasure' ? this.erasureSlaDays : this.requestSlaDays;
    const dueAt = new Date(
      requestedAt.getTime() + slaDays * 24 * 60 * 60 * 1000,
    );

    const request: DataSubjectRequest = {
      id: uuidv4(),
      subjectId: input.subjectId,
      type: input.type,
      status: 'pending',
      requestedAt,
      dueAt,
      attempts: 0,
      maxAttempts: this.maxAttempts,
      format: input.format,
      rectification: input.rectification,
      metadata: input.metadata,
    };
    this.requests.set(request.id, request);
    this.audit('dsr.created', {
      subjectId: request.subjectId,
      resourceType: 'data_subject_request',
      resourceId: request.id,
      details: { type: request.type, dueAt: request.dueAt.toISOString() },
    });
    this.emit('dsr:created', request);
    return request;
  }

  getRequest(requestId: string): DataSubjectRequest | undefined {
    return this.requests.get(requestId);
  }

  listRequests(subjectId?: string): DataSubjectRequest[] {
    const all = Array.from(this.requests.values());
    return subjectId ? all.filter((r) => r.subjectId === subjectId) : all;
  }

  /** Requests that are past their SLA due date and not completed. */
  getOverdueRequests(): DataSubjectRequest[] {
    const now = this.now();
    return Array.from(this.requests.values()).filter(
      (r) =>
        (r.status === 'pending' || r.status === 'in_progress') &&
        r.dueAt < now,
    );
  }

  /**
   * Process a data subject request. Handles access, export, erasure,
   * rectification and portability. Export and erasure are retried with
   * exponential backoff.
   */
  async processRequest(requestId: string): Promise<DataSubjectRequest> {
    const request = this.requests.get(requestId);
    if (!request) throw new Error(`Request not found: ${requestId}`);

    if (request.status === 'completed') return request;

    request.status = 'in_progress';
    this.audit('dsr.processing_started', {
      subjectId: request.subjectId,
      resourceType: 'data_subject_request',
      resourceId: request.id,
      details: { type: request.type },
    });

    try {
      switch (request.type) {
        case 'access':
        case 'export':
        case 'portability':
          await this.processExport(request);
          break;
        case 'erasure':
          await this.processErasure(request);
          break;
        case 'rectification':
          await this.processRectification(request);
          break;
        default:
          throw new Error(`Unsupported request type: ${request.type}`);
      }

      request.status = 'completed';
      request.completedAt = this.now();
      request.lastError = undefined;

      this.audit('dsr.completed', {
        subjectId: request.subjectId,
        resourceType: 'data_subject_request',
        resourceId: request.id,
        details: {
          type: request.type,
          attempts: request.attempts,
          withinSla: request.completedAt <= request.dueAt,
        },
      });
      this.emit('dsr:completed', request);
    } catch (err) {
      request.status = 'failed';
      request.lastError = err instanceof Error ? err.message : String(err);
      this.audit('dsr.failed', {
        subjectId: request.subjectId,
        resourceType: 'data_subject_request',
        resourceId: request.id,
        details: { type: request.type, error: request.lastError },
      });
      this.emit('dsr:failed', request);
    }

    return request;
  }

  private async withRetry<T>(
    request: DataSubjectRequest,
    operation: () => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;
    while (request.attempts < request.maxAttempts) {
      request.attempts += 1;
      try {
        return await operation();
      } catch (err) {
        lastError = err;
        request.lastError = err instanceof Error ? err.message : String(err);
        this.audit('dsr.attempt_failed', {
          subjectId: request.subjectId,
          resourceType: 'data_subject_request',
          resourceId: request.id,
          details: {
            attempt: request.attempts,
            maxAttempts: request.maxAttempts,
            error: request.lastError,
          },
        });
        if (request.attempts < request.maxAttempts) {
          const backoff =
            this.retryBackoffMs * Math.pow(2, request.attempts - 1);
          await sleep(backoff);
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error(String(lastError ?? 'Operation failed'));
  }

  private async processExport(request: DataSubjectRequest): Promise<void> {
    this.exportAttempts += 1;
    try {
      const data = await this.withRetry(request, () =>
        this.store.collectSubjectData(request.subjectId),
      );
      const format = request.format ?? 'json';
      const result = this.serializeExport(
        request.id,
        request.subjectId,
        data,
        format,
      );
      request.payload = result;
      this.exportSuccesses += 1;
      this.audit('dsr.export_generated', {
        subjectId: request.subjectId,
        resourceType: 'data_subject_request',
        resourceId: request.id,
        details: {
          format,
          recordCount: result.recordCount,
          attempts: request.attempts,
        },
      });
    } catch (err) {
      // exportAttempts already incremented; failure counted implicitly
      throw err;
    }
  }

  private serializeExport(
    requestId: string,
    subjectId: string,
    data: Record<string, unknown>,
    format: 'json' | 'csv',
  ): ExportResult {
    const generatedAt = this.now();
    if (format === 'csv') {
      const rows = flattenToRows(data);
      return {
        requestId,
        subjectId,
        format,
        data: toCsv(rows),
        recordCount: rows.length,
        generatedAt,
      };
    }
    const recordCount = Object.keys(data).length;
    return {
      requestId,
      subjectId,
      format,
      data: JSON.stringify(data, null, 2),
      recordCount,
      generatedAt,
    };
  }

  private async processErasure(request: DataSubjectRequest): Promise<void> {
    await this.withRetry(request, () =>
      this.store.anonymizeSubject(request.subjectId),
    );
    // Withdraw all consents as part of erasure
    this.withdrawAllConsents(request.subjectId, 'data erasure');
    this.audit('dsr.erasure_completed', {
      subjectId: request.subjectId,
      resourceType: 'data_subject_request',
      resourceId: request.id,
      details: { attempts: request.attempts },
    });
  }

  private async processRectification(
    request: DataSubjectRequest,
  ): Promise<void> {
    if (!request.rectification || Object.keys(request.rectification).length === 0) {
      throw new Error('Rectification request requires updates');
    }
    await this.withRetry(request, () =>
      this.store.rectifySubjectData(
        request.subjectId,
        request.rectification as Record<string, unknown>,
      ),
    );
    this.audit('dsr.rectification_applied', {
      subjectId: request.subjectId,
      resourceType: 'data_subject_request',
      resourceId: request.id,
      details: { fields: Object.keys(request.rectification) },
    });
  }

  /** Export success rate (0..1). Used to track the 99%+ export SLA. */
  getExportSuccessRate(): number {
    if (this.exportAttempts === 0) return 1;
    return this.exportSuccesses / this.exportAttempts;
  }

  getExportStats(): { attempts: number; successes: number; rate: number } {
    return {
      attempts: this.exportAttempts,
      successes: this.exportSuccesses,
      rate: this.getExportSuccessRate(),
    };
  }

  // ---------------------------------------------------------------------------
  // Processing agreements (DPA)
  // ---------------------------------------------------------------------------

  createProcessingAgreement(input: {
    processorName: string;
    processorContact: string;
    controllerName: string;
    purposes: string[];
    dataCategories: string[];
    subProcessors?: string[];
    expiresAt?: Date;
    transferMechanisms?: string[];
  }): ProcessingAgreement {
    if (!input.processorName) throw new Error('processorName is required');
    if (!input.controllerName) throw new Error('controllerName is required');

    const agreement: ProcessingAgreement = {
      id: uuidv4(),
      processorName: input.processorName,
      processorContact: input.processorContact,
      controllerName: input.controllerName,
      purposes: input.purposes ?? [],
      dataCategories: input.dataCategories ?? [],
      subProcessors: input.subProcessors ?? [],
      signedAt: this.now(),
      expiresAt: input.expiresAt,
      transferMechanisms: input.transferMechanisms,
      status: 'active',
    };
    this.agreements.set(agreement.id, agreement);
    this.audit('dpa.created', {
      resourceType: 'processing_agreement',
      resourceId: agreement.id,
      details: {
        processorName: agreement.processorName,
        controllerName: agreement.controllerName,
      },
    });
    this.emit('dpa:created', agreement);
    return agreement;
  }

  getProcessingAgreement(id: string): ProcessingAgreement | undefined {
    return this.agreements.get(id);
  }

  listProcessingAgreements(): ProcessingAgreement[] {
    const now = this.now();
    for (const agreement of this.agreements.values()) {
      if (
        agreement.status === 'active' &&
        agreement.expiresAt &&
        agreement.expiresAt <= now
      ) {
        agreement.status = 'expired';
      }
    }
    return Array.from(this.agreements.values());
  }

  terminateProcessingAgreement(id: string, reason?: string): ProcessingAgreement {
    const agreement = this.agreements.get(id);
    if (!agreement) throw new Error(`Processing agreement not found: ${id}`);
    agreement.status = 'terminated';
    this.audit('dpa.terminated', {
      resourceType: 'processing_agreement',
      resourceId: agreement.id,
      details: { reason },
    });
    return agreement;
  }

  // ---------------------------------------------------------------------------
  // Data Protection Impact Assessments (DPIA)
  // ---------------------------------------------------------------------------

  createImpactAssessment(input: {
    title: string;
    description: string;
    processingActivity: string;
    risks: ImpactAssessment['risks'];
  }): ImpactAssessment {
    if (!input.title) throw new Error('title is required');
    const assessment: ImpactAssessment = {
      id: uuidv4(),
      title: input.title,
      description: input.description,
      processingActivity: input.processingActivity,
      risks: input.risks ?? [],
      dpoApproved: false,
      createdAt: this.now(),
      status: 'draft',
    };
    this.assessments.set(assessment.id, assessment);
    this.audit('dpia.created', {
      resourceType: 'impact_assessment',
      resourceId: assessment.id,
      details: { title: assessment.title },
    });
    return assessment;
  }

  submitImpactAssessmentForReview(id: string): ImpactAssessment {
    const assessment = this.assessments.get(id);
    if (!assessment) throw new Error(`Impact assessment not found: ${id}`);
    assessment.status = 'under_review';
    this.audit('dpia.submitted_for_review', {
      resourceType: 'impact_assessment',
      resourceId: assessment.id,
    });
    return assessment;
  }

  approveImpactAssessment(
    id: string,
    approvedBy: string,
    approved: boolean,
  ): ImpactAssessment {
    const assessment = this.assessments.get(id);
    if (!assessment) throw new Error(`Impact assessment not found: ${id}`);
    assessment.dpoApproved = approved;
    assessment.approvedBy = approvedBy;
    assessment.approvedAt = this.now();
    assessment.status = approved ? 'approved' : 'rejected';
    this.audit('dpia.decision', {
      resourceType: 'impact_assessment',
      resourceId: assessment.id,
      actorId: approvedBy,
      details: { approved },
    });
    return assessment;
  }

  getImpactAssessment(id: string): ImpactAssessment | undefined {
    return this.assessments.get(id);
  }

  listImpactAssessments(): ImpactAssessment[] {
    return Array.from(this.assessments.values());
  }

  // ---------------------------------------------------------------------------
  // Breach notification workflow
  // ---------------------------------------------------------------------------

  reportBreach(input: {
    title: string;
    description: string;
    occurredAt?: Date;
    affectedSubjects: string[];
    dataCategories: string[];
    severity: BreachNotification['severity'];
    containmentMeasures?: string[];
  }): BreachNotification {
    if (!input.title) throw new Error('title is required');
    const breach: BreachNotification = {
      id: uuidv4(),
      title: input.title,
      description: input.description,
      detectedAt: this.now(),
      occurredAt: input.occurredAt,
      affectedSubjects: input.affectedSubjects ?? [],
      dataCategories: input.dataCategories ?? [],
      severity: input.severity ?? 'medium',
      containmentMeasures: input.containmentMeasures ?? [],
      status: 'detected',
    };
    this.breaches.set(breach.id, breach);
    this.audit('breach.reported', {
      resourceType: 'breach',
      resourceId: breach.id,
      details: {
        severity: breach.severity,
        affectedCount: breach.affectedSubjects.length,
      },
    });
    this.emit('breach:reported', breach);
    return breach;
  }

  updateBreachStatus(
    id: string,
    status: BreachNotification['status'],
    details?: { containmentMeasures?: string[] },
  ): BreachNotification {
    const breach = this.breaches.get(id);
    if (!breach) throw new Error(`Breach not found: ${id}`);
    breach.status = status;
    if (details?.containmentMeasures) {
      breach.containmentMeasures.push(...details.containmentMeasures);
    }
    this.audit('breach.status_updated', {
      resourceType: 'breach',
      resourceId: breach.id,
      details: { status },
    });
    return breach;
  }

  /**
   * Notify the supervisory authority. GDPR requires notification within
   * 72 hours of awareness for qualifying breaches.
   */
  notifyAuthority(id: string, authorityReference: string): BreachNotification {
    const breach = this.breaches.get(id);
    if (!breach) throw new Error(`Breach not found: ${id}`);
    breach.notifiedAuthorityAt = this.now();
    breach.authorityReference = authorityReference;
    breach.status = 'notified';
    const hoursSinceDetection =
      (breach.notifiedAuthorityAt.getTime() - breach.detectedAt.getTime()) /
      (1000 * 60 * 60);
    this.audit('breach.authority_notified', {
      resourceType: 'breach',
      resourceId: breach.id,
      details: {
        authorityReference,
        hoursSinceDetection,
        within72Hours: hoursSinceDetection <= 72,
      },
    });
    this.emit('breach:authority_notified', breach);
    return breach;
  }

  notifyAffectedSubjects(id: string): BreachNotification {
    const breach = this.breaches.get(id);
    if (!breach) throw new Error(`Breach not found: ${id}`);
    breach.notifiedSubjectsAt = this.now();
    this.audit('breach.subjects_notified', {
      resourceType: 'breach',
      resourceId: breach.id,
      details: { affectedCount: breach.affectedSubjects.length },
    });
    this.emit('breach:subjects_notified', breach);
    return breach;
  }

  getBreach(id: string): BreachNotification | undefined {
    return this.breaches.get(id);
  }

  listBreaches(): BreachNotification[] {
    return Array.from(this.breaches.values());
  }

  /** Breaches that require authority notification within 72 hours. */
  getBreachesRequiringNotification(): BreachNotification[] {
    const now = this.now();
    return Array.from(this.breaches.values()).filter((b) => {
      if (b.notifiedAuthorityAt) return false;
      if (b.severity === 'low') return false;
      const hoursSinceDetection =
        (now.getTime() - b.detectedAt.getTime()) / (1000 * 60 * 60);
      return hoursSinceDetection <= 72;
    });
  }

  // ---------------------------------------------------------------------------
  // Retention policies
  // ---------------------------------------------------------------------------

  createRetentionPolicy(input: {
    dataCategory: string;
    retentionDays: number;
    action: 'delete' | 'anonymize';
    legalBasis: string;
  }): RetentionPolicy {
    if (!input.dataCategory) throw new Error('dataCategory is required');
    if (!input.retentionDays || input.retentionDays <= 0) {
      throw new Error('retentionDays must be positive');
    }
    const policy: RetentionPolicy = {
      id: uuidv4(),
      dataCategory: input.dataCategory,
      retentionDays: input.retentionDays,
      action: input.action,
      legalBasis: input.legalBasis,
      createdAt: this.now(),
      active: true,
    };
    this.retentionPolicies.set(policy.id, policy);
    this.audit('retention_policy.created', {
      resourceType: 'retention_policy',
      resourceId: policy.id,
      details: {
        dataCategory: policy.dataCategory,
        retentionDays: policy.retentionDays,
        action: policy.action,
      },
    });
    return policy;
  }

  getRetentionPolicy(id: string): RetentionPolicy | undefined {
    return this.retentionPolicies.get(id);
  }

  listRetentionPolicies(): RetentionPolicy[] {
    return Array.from(this.retentionPolicies.values());
  }

  deactivateRetentionPolicy(id: string): RetentionPolicy {
    const policy = this.retentionPolicies.get(id);
    if (!policy) throw new Error(`Retention policy not found: ${id}`);
    policy.active = false;
    this.audit('retention_policy.deactivated', {
      resourceType: 'retention_policy',
      resourceId: policy.id,
    });
    return policy;
  }

  /**
   * Enforce all active retention policies. Returns a summary of actions taken.
   */
  async enforceRetentionPolicies(): Promise<{
    policiesProcessed: number;
    subjectsAffected: number;
    errors: Array<{ policyId: string; error: string }>;
  }> {
    const now = this.now();
    let subjectsAffected = 0;
    const errors: Array<{ policyId: string; error: string }> = [];
    let policiesProcessed = 0;

    for (const policy of this.retentionPolicies.values()) {
      if (!policy.active) continue;
      policiesProcessed += 1;
      const cutoff = new Date(
        now.getTime() - policy.retentionDays * 24 * 60 * 60 * 1000,
      );
      try {
        const expiredSubjects = await this.store.findExpiredSubjects(
          policy.dataCategory,
          cutoff,
        );
        for (const subjectId of expiredSubjects) {
          try {
            if (policy.action === 'delete') {
              await this.store.deleteSubject(subjectId);
            } else {
              await this.store.anonymizeSubject(subjectId);
            }
            subjectsAffected += 1;
            this.audit('retention.enforced', {
              subjectId,
              resourceType: 'retention_policy',
              resourceId: policy.id,
              details: {
                dataCategory: policy.dataCategory,
                action: policy.action,
                cutoff: cutoff.toISOString(),
              },
            });
          } catch (err) {
            errors.push({
              policyId: policy.id,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } catch (err) {
        errors.push({
          policyId: policy.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.audit('retention.enforcement_run', {
      details: { policiesProcessed, subjectsAffected, errorCount: errors.length },
    });

    return { policiesProcessed, subjectsAffected, errors };
  }
}

export default GdprService;