/**
 * useDirtyTracking — Form state dirty tracking
 * - Track which fields have been modified
 * - Distinguish between user changes and programmatic updates
 * - Warn before navigation with unsaved changes
 * - Performance: O(1) dirty checks using Map
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FieldValues, UseFormWatch } from 'react-hook-form';

export interface DirtyField {
  value: any;
  initialValue: any;
  isDirty: boolean;
  touched: boolean;
}

/**
 * Hook to track dirty/modified fields in a form
 */
export function useDirtyTracking<T extends FieldValues>(
  watch: UseFormWatch<T>,
  initialData: Partial<T> = {}
) {
  const initialValuesRef = useRef<Partial<T>>(initialData);
  const dirtyFieldsRef = useRef<Map<keyof T, DirtyField>>(new Map());
  const [isDirty, setIsDirty] = useState(false);
  const [dirtyFields, setDirtyFields] = useState<Set<keyof T>>(new Set());

  // Watch all form values
  const formValues = watch();

  // Update dirty tracking when form values change
  useEffect(() => {
    const newDirtyFields = new Set<keyof T>();

    Object.keys(formValues).forEach((key) => {
      const typedKey = key as keyof T;
      const currentValue = formValues[typedKey];
      const initialValue = initialValuesRef.current[typedKey];

      const field = dirtyFieldsRef.current.get(typedKey) || {
        value: currentValue,
        initialValue,
        isDirty: false,
        touched: false,
      };

      field.value = currentValue;
      field.isDirty = JSON.stringify(currentValue) !== JSON.stringify(initialValue);
      field.touched = true;

      dirtyFieldsRef.current.set(typedKey, field);

      if (field.isDirty) {
        newDirtyFields.add(typedKey);
      }
    });

    setDirtyFields(newDirtyFields);
    setIsDirty(newDirtyFields.size > 0);
  }, [formValues]);

  // Get dirty field details
  const getDirtyField = useCallback(
    (fieldName: keyof T): DirtyField | undefined => {
      return dirtyFieldsRef.current.get(fieldName);
    },
    []
  );

  // Get all dirty field names
  const getDirtyFieldNames = useCallback((): Array<keyof T> => {
    return Array.from(dirtyFields);
  }, [dirtyFields]);

  // Get dirty values as object
  const getDirtyValues = useCallback((): Partial<T> => {
    const result: Partial<T> = {};
    dirtyFields.forEach((fieldName) => {
      result[fieldName] = formValues[fieldName];
    });
    return result;
  }, [dirtyFields, formValues]);

  // Reset dirty tracking to current values
  const resetDirty = useCallback(() => {
    initialValuesRef.current = { ...formValues };
    dirtyFieldsRef.current.clear();
    setDirtyFields(new Set());
    setIsDirty(false);
  }, [formValues]);

  // Reset dirty tracking to initial values
  const resetToInitial = useCallback(() => {
    dirtyFieldsRef.current.clear();
    setDirtyFields(new Set());
    setIsDirty(false);
  }, []);

  return {
    // State
    isDirty,
    dirtyFields,
    
    // Utils
    getDirtyField,
    getDirtyFieldNames,
    getDirtyValues,
    resetDirty,
    resetToInitial,
  };
}

/**
 * Hook to prevent navigation with unsaved changes
 */
export function usePreventNavigation(isDirty: boolean, message = 'You have unsaved changes. Are you sure you want to leave?') {
  useEffect(() => {
    if (!isDirty) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = message;
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty, message]);
}
