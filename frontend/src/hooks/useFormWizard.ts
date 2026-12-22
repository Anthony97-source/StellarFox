/**
 * useFormWizard — Multi-step form wizard hook
 * - Step-by-step form progression
 * - Conditional step visibility
 * - Per-step validation
 * - State persistence across steps
 * - Type-safe step configuration
 */

import { useState, useCallback, useMemo } from 'react';
import { FieldValues, UseFormReturn } from 'react-hook-form';

export interface FormWizardStep<T extends FieldValues = FieldValues> {
  id: string;
  title: string;
  description?: string;
  fields: Array<keyof T>;
  isVisible?: (data: Partial<T>) => boolean;
  isOptional?: boolean;
}

export interface FormWizardConfig<T extends FieldValues = FieldValues> {
  steps: FormWizardStep<T>[];
  onStepChange?: (stepId: string, data: Partial<T>) => void;
}

export interface FormWizardState {
  currentStepIndex: number;
  visitedSteps: Set<number>;
  isComplete: boolean;
}

/**
 * Hook for managing multi-step form wizards
 */
export function useFormWizard<T extends FieldValues>(
  config: FormWizardConfig<T>,
  formData: Partial<T>,
  onValidation: (stepIndex: number) => Promise<boolean>
) {
  const [wizardState, setWizardState] = useState<FormWizardState>({
    currentStepIndex: 0,
    visitedSteps: new Set([0]),
    isComplete: false,
  });

  // Filter visible steps
  const visibleSteps = useMemo(
    () =>
      config.steps.filter((step) => !step.isVisible || step.isVisible(formData)),
    [config.steps, formData]
  );

  const currentStep = visibleSteps[wizardState.currentStepIndex];
  const currentStepRaw = config.steps.findIndex((s) => s.id === currentStep?.id);

  // Navigate to next step
  const goToNextStep = useCallback(async () => {
    if (!currentStep) return false;

    const isValid = await onValidation(currentStepRaw);
    if (!isValid) return false;

    const nextIndex = wizardState.currentStepIndex + 1;
    if (nextIndex >= visibleSteps.length) {
      // Complete wizard
      setWizardState((prev) => ({
        ...prev,
        isComplete: true,
      }));
      return true;
    }

    setWizardState((prev) => ({
      ...prev,
      currentStepIndex: nextIndex,
      visitedSteps: new Set([...prev.visitedSteps, nextIndex]),
    }));

    config.onStepChange?.(visibleSteps[nextIndex].id, formData);
    return true;
  }, [currentStep, currentStepRaw, wizardState.currentStepIndex, visibleSteps, formData, config, onValidation]);

  // Navigate to previous step
  const goToPreviousStep = useCallback(() => {
    const prevIndex = wizardState.currentStepIndex - 1;
    if (prevIndex < 0) return false;

    setWizardState((prev) => ({
      ...prev,
      currentStepIndex: prevIndex,
    }));

    config.onStepChange?.(visibleSteps[prevIndex].id, formData);
    return true;
  }, [wizardState.currentStepIndex, visibleSteps, formData, config]);

  // Jump to specific step (if already visited or optional steps before it)
  const jumpToStep = useCallback(
    (targetId: string) => {
      const targetIndex = visibleSteps.findIndex((s) => s.id === targetId);
      if (targetIndex === -1) return false;

      // Allow jumping to visited steps or forward through optional steps
      const allPreviousVisited = visibleSteps
        .slice(0, targetIndex)
        .every(
          (_, idx) =>
            wizardState.visitedSteps.has(idx) ||
            visibleSteps[idx].isOptional
        );

      if (!allPreviousVisited && targetIndex > wizardState.currentStepIndex)
        return false;

      setWizardState((prev) => ({
        ...prev,
        currentStepIndex: targetIndex,
        visitedSteps: new Set([...prev.visitedSteps, targetIndex]),
      }));

      config.onStepChange?.(targetId, formData);
      return true;
    },
    [visibleSteps, wizardState.visitedSteps, formData, config]
  );

  // Reset wizard to first step
  const reset = useCallback(() => {
    setWizardState({
      currentStepIndex: 0,
      visitedSteps: new Set([0]),
      isComplete: false,
    });
  }, []);

  const progress = useMemo(() => {
    return {
      current: wizardState.currentStepIndex + 1,
      total: visibleSteps.length,
      percentage: ((wizardState.currentStepIndex + 1) / visibleSteps.length) * 100,
    };
  }, [wizardState.currentStepIndex, visibleSteps.length]);

  return {
    // State
    currentStep,
    currentStepIndex: wizardState.currentStepIndex,
    visibleSteps,
    isComplete: wizardState.isComplete,
    visitedSteps: wizardState.visitedSteps,
    
    // Navigation
    goToNextStep,
    goToPreviousStep,
    jumpToStep,
    reset,
    
    // Utils
    progress,
    canGoBack: wizardState.currentStepIndex > 0,
    canGoForward: wizardState.currentStepIndex < visibleSteps.length - 1,
    isFirstStep: wizardState.currentStepIndex === 0,
    isLastStep: wizardState.currentStepIndex === visibleSteps.length - 1,
  };
}
