/**
 * useConditionalFields — Conditional field visibility and validation
 * - Rule-based field visibility
 * - Conditional validation rules
 * - Dependency tracking
 * - Performance: O(1) rule evaluation
 */

import { useCallback, useMemo } from 'react';
import { FieldValues } from 'react-hook-form';

export type FieldVisibilityRule<T extends FieldValues> = (data: Partial<T>) => boolean;
export type FieldValidationRule<T extends FieldValues> = (data: Partial<T>) => boolean;

export interface ConditionalFieldConfig<T extends FieldValues> {
  visibility?: FieldVisibilityRule<T>;
  required?: FieldValidationRule<T>;
  disabled?: FieldVisibilityRule<T>;
  dependsOn?: Array<keyof T>;
}

export interface ConditionalFieldsState<T extends FieldValues> {
  visible: Set<keyof T>;
  required: Set<keyof T>;
  disabled: Set<keyof T>;
}

/**
 * Hook to manage conditional field visibility and validation
 */
export function useConditionalFields<T extends FieldValues>(
  config: Partial<Record<keyof T, ConditionalFieldConfig<T>>>,
  formData: Partial<T>
) {
  // Evaluate all conditions
  const state = useMemo(() => {
    const visible = new Set<keyof T>();
    const required = new Set<keyof T>();
    const disabled = new Set<keyof T>();

    Object.entries(config).forEach(([fieldName, fieldConfig]) => {
      const key = fieldName as keyof T;
      const cfg = fieldConfig as ConditionalFieldConfig<T>;

      // Check visibility
      if (!cfg.visibility || cfg.visibility(formData)) {
        visible.add(key);
      }

      // Check required condition
      if (cfg.required && cfg.required(formData)) {
        required.add(key);
      }

      // Check disabled condition
      if (cfg.disabled && cfg.disabled(formData)) {
        disabled.add(key);
      }
    });

    return { visible, required, disabled };
  }, [config, formData]);

  // Check if field is visible
  const isFieldVisible = useCallback(
    (fieldName: keyof T): boolean => {
      return state.visible.has(fieldName);
    },
    [state.visible]
  );

  // Check if field is required
  const isFieldRequired = useCallback(
    (fieldName: keyof T): boolean => {
      return state.required.has(fieldName);
    },
    [state.required]
  );

  // Check if field is disabled
  const isFieldDisabled = useCallback(
    (fieldName: keyof T): boolean => {
      return state.disabled.has(fieldName);
    },
    [state.disabled]
  );

  // Get dependencies for a field
  const getFieldDependencies = useCallback(
    (fieldName: keyof T): Set<keyof T> => {
      const cfg = config[fieldName] as ConditionalFieldConfig<T>;
      return new Set(cfg?.dependsOn || []);
    },
    [config]
  );

  // Get all visible required fields
  const getVisibleRequiredFields = useCallback((): Array<keyof T> => {
    return Array.from(state.visible).filter((field) => state.required.has(field));
  }, [state.visible, state.required]);

  // Get all visible disabled fields
  const getVisibleDisabledFields = useCallback((): Array<keyof T> => {
    return Array.from(state.visible).filter((field) => state.disabled.has(field));
  }, [state.visible, state.disabled]);

  // Filter visible fields
  const getVisibleFields = useCallback((): Array<keyof T> => {
    return Array.from(state.visible);
  }, [state.visible]);

  return {
    // State
    visibleFields: state.visible,
    requiredFields: state.required,
    disabledFields: state.disabled,
    
    // Query methods
    isFieldVisible,
    isFieldRequired,
    isFieldDisabled,
    getFieldDependencies,
    getVisibleRequiredFields,
    getVisibleDisabledFields,
    getVisibleFields,
  };
}

/**
 * Common conditional rules
 */
export const ConditionalRules = {
  // Field value equals
  equals: <T extends FieldValues>(fieldName: keyof T, value: any) =>
    (data: Partial<T>) => data[fieldName] === value,

  // Field value not equals
  notEquals: <T extends FieldValues>(fieldName: keyof T, value: any) =>
    (data: Partial<T>) => data[fieldName] !== value,

  // Field is truthy
  isTruthy: <T extends FieldValues>(fieldName: keyof T) =>
    (data: Partial<T>) => !!data[fieldName],

  // Field is falsy
  isFalsy: <T extends FieldValues>(fieldName: keyof T) =>
    (data: Partial<T>) => !data[fieldName],

  // Multiple conditions (AND)
  and: <T extends FieldValues>(...rules: Array<FieldVisibilityRule<T>>) =>
    (data: Partial<T>) => rules.every((rule) => rule(data)),

  // Multiple conditions (OR)
  or: <T extends FieldValues>(...rules: Array<FieldVisibilityRule<T>>) =>
    (data: Partial<T>) => rules.some((rule) => rule(data)),

  // Field in array
  in: <T extends FieldValues>(fieldName: keyof T, values: any[]) =>
    (data: Partial<T>) => values.includes(data[fieldName]),

  // Field not in array
  notIn: <T extends FieldValues>(fieldName: keyof T, values: any[]) =>
    (data: Partial<T>) => !values.includes(data[fieldName]),

  // Custom predicate
  custom: <T extends FieldValues>(predicate: (data: Partial<T>) => boolean) =>
    predicate,
};
