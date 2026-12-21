/**
 * Backward Compatibility Enforcer
 * Ensures migrations maintain backward compatibility with existing clients
 */

import { Pool } from 'pg';
import {
  SchemaVersion,
  CompatibilityRule,
  CompatibilityMatrix,
  CompatibilityMode,
  ClientCompatibility,
  SchemaChange,
  SchemaChangeType,
} from './types';

export interface CompatibilityReport {
  compatible: boolean;
  compatibilityMode: CompatibilityMode;
  breakingChanges: string[];
  warnings: string[];
  requiredClientVersions?: {
    minimum?: string;
    maximum?: string;
  };
  affectedEndpoints?: string[];
  deprecatedFeatures?: string[];
  newFeatures?: string[];
  migrationPath?: {
    canUpgrade: boolean;
    canDowngrade: boolean;
    stepsRequired: string[];
  };
}

/**
 * Enforces backward compatibility rules across schema versions
 */
export class CompatibilityEnforcer {
  private pool: Pool;
  private logger: any;
  private rules: Map<string, CompatibilityRule> = new Map();

  constructor(pool: Pool, logger?: any) {
    this.pool = pool;
    this.logger = logger || console;
    this.initializeDefaultRules();
  }

  /**
   * Initialize default compatibility rules
   */
  private initializeDefaultRules(): void {
    // Rule: Cannot remove required columns
    this.registerRule({
      id: 'rule_no_required_column_removal',
      type: 'SCHEMA',
      description: 'Required columns cannot be removed without deprecation period',
      fromVersions: ['*'],
      toVersions: ['*'],
      validationFunction: 'validateNoRequiredColumnRemoval',
      errorMessage: 'Required columns cannot be removed in this version',
      enforced: true,
    });

    // Rule: Cannot modify column types without backward compatibility
    this.registerRule({
      id: 'rule_safe_column_type_changes',
      type: 'SCHEMA',
      description: 'Column type changes must be backward compatible',
      fromVersions: ['*'],
      toVersions: ['*'],
      validationFunction: 'validateSafeColumnTypeChanges',
      errorMessage: 'Column type change is not backward compatible',
      enforced: true,
    });

    // Rule: API endpoints must support versioning
    this.registerRule({
      id: 'rule_api_versioning',
      type: 'API',
      description: 'All endpoints must support API version headers',
      fromVersions: ['*'],
      toVersions: ['*'],
      validationFunction: 'validateApiVersioning',
      errorMessage: 'Endpoint does not support API versioning',
      enforced: true,
    });

    // Rule: Breaking data format changes require deprecation period
    this.registerRule({
      id: 'rule_data_format_deprecation',
      type: 'DATA',
      description: 'Data format changes must include deprecation period',
      fromVersions: ['*'],
      toVersions: ['*'],
      validationFunction: 'validateDataFormatDeprecation',
      errorMessage: 'Data format change lacks deprecation period',
      enforced: true,
    });
  }

  /**
   * Check compatibility between two schema versions
   */
  async checkCompatibility(
    fromVersion: SchemaVersion,
    toVersion: SchemaVersion,
  ): Promise<CompatibilityReport> {
    const report: CompatibilityReport = {
      compatible: true,
      compatibilityMode: CompatibilityMode.FULL,
      breakingChanges: [],
      warnings: [],
      migrationPath: {
        canUpgrade: true,
        canDowngrade: false,
        stepsRequired: [],
      },
    };

    // Analyze schema changes
    const changes = toVersion.changes || [];
    for (const change of changes) {
      const result = await this.analyzeSchemaChange(change, fromVersion, toVersion);

      if (result.isBreaking) {
        report.breakingChanges.push(result.message);
        report.compatible = false;
        report.compatibilityMode = CompatibilityMode.NONE;
      }

      if (result.warning) {
        report.warnings.push(result.warning);
      }

      if (result.requiresClientUpdate) {
        if (!report.requiredClientVersions) {
          report.requiredClientVersions = {};
        }
        report.requiredClientVersions.minimum = result.minClientVersion;
      }
    }

    // Check compatibility rules
    const ruleResults = await this.checkCompatibilityRules(fromVersion, toVersion);
    report.compatible = report.compatible && ruleResults.allPassed;
    report.breakingChanges.push(...ruleResults.violations);
    report.warnings.push(...ruleResults.warnings);

    // Determine compatibility mode
    if (report.compatible) {
      if (toVersion.compatibilityMode === CompatibilityMode.FULL) {
        report.compatibilityMode = CompatibilityMode.FULL;
      } else if (toVersion.compatibilityMode === CompatibilityMode.BACKWARD) {
        report.compatibilityMode = CompatibilityMode.BACKWARD;
      } else if (toVersion.compatibilityMode === CompatibilityMode.FORWARD) {
        report.compatibilityMode = CompatibilityMode.FORWARD;
      }
    }

    // Set migration path capability
    report.migrationPath!.canUpgrade = report.compatible;
    report.migrationPath!.canDowngrade = this.canDowngrade(fromVersion, toVersion);

    return report;
  }

  /**
   * Analyze individual schema change for compatibility
   */
  private async analyzeSchemaChange(
    change: SchemaChange,
    fromVersion: SchemaVersion,
    toVersion: SchemaVersion,
  ): Promise<{
    isBreaking: boolean;
    message?: string;
    warning?: string;
    requiresClientUpdate: boolean;
    minClientVersion?: string;
  }> {
    const result = {
      isBreaking: change.isBreakingChange,
      requiresClientUpdate: false,
      minClientVersion: undefined as string | undefined,
    };

    switch (change.type) {
      case SchemaChangeType.DROP_COLUMN:
        result.message = `Dropping column ${change.table}.${change.column} is a breaking change`;
        result.isBreaking = true;
        break;

      case SchemaChangeType.DROP_TABLE:
        result.message = `Dropping table ${change.table} is a breaking change`;
        result.isBreaking = true;
        break;

      case SchemaChangeType.MODIFY_COLUMN:
        // Type changes from numeric to text, etc. are breaking
        const isTypeBreaking = this.isTypeChangeBreaking(change.oldValue as string, change.newValue as string);
        if (isTypeBreaking) {
          result.message = `Modifying column type from ${change.oldValue} to ${change.newValue} is breaking`;
          result.isBreaking = true;
        }
        break;

      case SchemaChangeType.ADD_COLUMN:
        // Adding required column without default is breaking
        if ((change.newValue as any)?.notNull && !(change.newValue as any)?.default) {
          result.message = `Adding required column without default is breaking`;
          result.isBreaking = true;
        }
        break;

      case SchemaChangeType.RENAME:
        result.message = `Renaming ${change.table}.${change.column} requires client update`;
        result.isBreaking = true;
        result.requiresClientUpdate = true;
        break;

      case SchemaChangeType.INDEX_CHANGE:
        // Index changes are generally non-breaking
        result.isBreaking = false;
        result.warning = `Index change on ${change.table} may affect query performance`;
        break;

      case SchemaChangeType.DATA_TRANSFORMATION:
        result.message = `Data transformation may cause issues if not properly tested`;
        result.warning = `Ensure data transformation is validated`;
        break;
    }

    return result;
  }

  /**
   * Check if type change is backward compatible
   */
  private isTypeChangeBreaking(oldType: string, newType: string): boolean {
    // Backward compatible changes
    const compatibleChanges: Record<string, string[]> = {
      text: ['varchar', 'char'], // text can receive varchar
      varchar: ['text'], // varchar can receive text
      integer: ['bigint'], // integer can be promoted to bigint
      numeric: ['float8', 'float4'], // numeric can hold floats
      timestamp: ['timestamptz'], // timestamp can hold timestamptz
    };

    if (compatibleChanges[oldType]?.includes(newType)) {
      return false;
    }

    return true;
  }

  /**
   * Check all compatibility rules
   */
  private async checkCompatibilityRules(
    fromVersion: SchemaVersion,
    toVersion: SchemaVersion,
  ): Promise<{
    allPassed: boolean;
    violations: string[];
    warnings: string[];
  }> {
    const results = {
      allPassed: true,
      violations: [] as string[],
      warnings: [] as string[],
    };

    for (const [, rule] of this.rules) {
      if (!rule.enforced) continue;

      // Check if rule applies to these versions
      const applies =
        (rule.fromVersions.includes('*') || rule.fromVersions.includes(fromVersion.version)) &&
        (rule.toVersions.includes('*') || rule.toVersions.includes(toVersion.version));

      if (!applies) continue;

      // Validate rule
      const passed = await this.validateRule(rule, fromVersion, toVersion);
      if (!passed) {
        results.violations.push(rule.errorMessage);
        results.allPassed = false;
      }
    }

    return results;
  }

  /**
   * Validate individual rule
   */
  private async validateRule(
    rule: CompatibilityRule,
    fromVersion: SchemaVersion,
    toVersion: SchemaVersion,
  ): Promise<boolean> {
    // Execute rule-specific validation
    switch (rule.validationFunction) {
      case 'validateNoRequiredColumnRemoval':
        return this.validateNoRequiredColumnRemoval(fromVersion, toVersion);

      case 'validateSafeColumnTypeChanges':
        return this.validateSafeColumnTypeChanges(fromVersion, toVersion);

      case 'validateApiVersioning':
        return this.validateApiVersioning(toVersion);

      case 'validateDataFormatDeprecation':
        return this.validateDataFormatDeprecation(fromVersion, toVersion);

      default:
        return true;
    }
  }

  /**
   * Validate that required columns are not removed
   */
  private validateNoRequiredColumnRemoval(fromVersion: SchemaVersion, toVersion: SchemaVersion): boolean {
    const removedColumns = fromVersion.changes
      ?.filter((c) => c.type === SchemaChangeType.DROP_COLUMN)
      .map((c) => ({ table: c.table, column: c.column })) || [];

    const droppedInNew = toVersion.changes
      ?.filter((c) => c.type === SchemaChangeType.DROP_COLUMN)
      .map((c) => ({ table: c.table, column: c.column })) || [];

    // If new version drops columns that were required in old version, it's breaking
    return droppedInNew.length === 0;
  }

  /**
   * Validate safe column type changes
   */
  private validateSafeColumnTypeChanges(fromVersion: SchemaVersion, toVersion: SchemaVersion): boolean {
    const typeChanges = toVersion.changes?.filter((c) => c.type === SchemaChangeType.MODIFY_COLUMN) || [];

    for (const change of typeChanges) {
      if (!this.isSafeTypeChange(change.oldValue as string, change.newValue as string)) {
        return false;
      }
    }

    return true;
  }

  /**
   * Check if type change is safe
   */
  private isSafeTypeChange(oldType: string, newType: string): boolean {
    const safeUpgrades: Record<string, string[]> = {
      text: ['varchar'],
      integer: ['bigint'],
      float4: ['float8'],
      timestamp: ['timestamptz'],
    };

    return safeUpgrades[oldType]?.includes(newType) ?? false;
  }

  /**
   * Validate API versioning support
   */
  private validateApiVersioning(version: SchemaVersion): boolean {
    // Check if version includes API version information
    return version.metadata?.apiVersion !== undefined || version.metadata?.supportsVersioning === true;
  }

  /**
   * Validate data format deprecation
   */
  private validateDataFormatDeprecation(fromVersion: SchemaVersion, toVersion: SchemaVersion): boolean {
    // Check if data format changes include deprecation information
    const dataChanges = toVersion.changes?.filter((c) => c.type === SchemaChangeType.DATA_TRANSFORMATION) || [];

    for (const change of dataChanges) {
      if (!toVersion.featureFlags?.['deprecation_period_active']) {
        return false;
      }
    }

    return true;
  }

  /**
   * Check if downgrade is possible
   */
  private canDowngrade(fromVersion: SchemaVersion, toVersion: SchemaVersion): boolean {
    // Check if all breaking changes are reversible
    const changes = toVersion.changes || [];

    for (const change of changes) {
      switch (change.type) {
        case SchemaChangeType.DROP_COLUMN:
        case SchemaChangeType.DROP_TABLE:
          // Cannot downgrade if data is lost
          return false;
        case SchemaChangeType.DATA_TRANSFORMATION:
          // Cannot downgrade if data format changed
          return false;
      }
    }

    return true;
  }

  /**
   * Register compatibility rule
   */
  registerRule(rule: CompatibilityRule): void {
    this.rules.set(rule.id, rule);
    this.logger.info(`Registered compatibility rule: ${rule.id}`);
  }

  /**
   * Check client compatibility
   */
  async checkClientCompatibility(clientVersion: string, serverVersion: SchemaVersion): Promise<boolean> {
    // Parse version numbers
    const clientParts = clientVersion.split('.').map(Number);
    const serverParts = serverVersion.version.split('.').map(Number);

    // Clients must be within acceptable version range
    const minDiff = 2; // Can be 2 major versions behind
    const maxDiff = 1; // Can be 1 major version ahead

    const versionDiff = serverParts[0] - clientParts[0];

    return versionDiff >= -maxDiff && versionDiff <= minDiff;
  }

  /**
   * Generate compatibility report for documentation
   */
  async generateCompatibilityReport(
    fromVersion: SchemaVersion,
    toVersion: SchemaVersion,
  ): Promise<string> {
    const report = await this.checkCompatibility(fromVersion, toVersion);

    let markdown = `# Compatibility Report: ${fromVersion.version} → ${toVersion.version}\n\n`;

    markdown += `## Summary\n`;
    markdown += `- **Status**: ${report.compatible ? '✅ Compatible' : '❌ Breaking Changes'}\n`;
    markdown += `- **Mode**: ${report.compatibilityMode}\n`;
    markdown += `- **Upgrade Supported**: ${report.migrationPath?.canUpgrade ? 'Yes' : 'No'}\n`;
    markdown += `- **Downgrade Supported**: ${report.migrationPath?.canDowngrade ? 'Yes' : 'No'}\n\n`;

    if (report.breakingChanges.length > 0) {
      markdown += `## Breaking Changes\n`;
      report.breakingChanges.forEach((change) => {
        markdown += `- ${change}\n`;
      });
      markdown += '\n';
    }

    if (report.warnings.length > 0) {
      markdown += `## Warnings\n`;
      report.warnings.forEach((warning) => {
        markdown += `- ${warning}\n`;
      });
      markdown += '\n';
    }

    if (report.requiredClientVersions) {
      markdown += `## Client Requirements\n`;
      if (report.requiredClientVersions.minimum) {
        markdown += `- Minimum version: ${report.requiredClientVersions.minimum}\n`;
      }
      if (report.requiredClientVersions.maximum) {
        markdown += `- Maximum version: ${report.requiredClientVersions.maximum}\n`;
      }
      markdown += '\n';
    }

    if (report.deprecatedFeatures?.length) {
      markdown += `## Deprecated Features\n`;
      report.deprecatedFeatures.forEach((feature) => {
        markdown += `- ${feature}\n`;
      });
      markdown += '\n';
    }

    if (report.newFeatures?.length) {
      markdown += `## New Features\n`;
      report.newFeatures.forEach((feature) => {
        markdown += `- ${feature}\n`;
      });
      markdown += '\n';
    }

    return markdown;
  }
}
