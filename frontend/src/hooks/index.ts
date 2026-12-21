/**
 * Form hooks library exports
 */

// Wizard
export { useFormWizard } from './useFormWizard';
export type { FormWizardStep, FormWizardConfig, FormWizardState } from './useFormWizard';

// Dirty tracking
export { useDirtyTracking, usePreventNavigation } from './useDirtyTracking';
export type { DirtyField } from './useDirtyTracking';

// Auto-save
export { useAutoSave, useRecoverAutoSave, useClearAutoSave } from './useAutoSave';
export type { AutoSaveConfig, AutoSaveState } from './useAutoSave';

// Async validation
export { useAsyncValidation } from './useAsyncValidation';
export type { AsyncValidationResult, AsyncValidationConfig } from './useAsyncValidation';

// Conditional fields
export { useConditionalFields, ConditionalRules } from './useConditionalFields';
export type {
  FieldVisibilityRule,
  FieldValidationRule,
  ConditionalFieldConfig,
  ConditionalFieldsState,
} from './useConditionalFields';

// Dynamic array
export { useDynamicArray } from './useDynamicArray';
export type { ArrayItemMetadata } from './useDynamicArray';

// Form validation (existing)
export { useFormValidation, useFieldValidation, useRealtimeValidation, useCustomValidation } from './useFormValidation';
export type { UseFormValidationOptions } from './useFormValidation';
