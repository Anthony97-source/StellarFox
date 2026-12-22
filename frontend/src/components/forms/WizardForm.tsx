/**
 * WizardForm — Multi-step wizard form component
 * - Step-by-step form progression
 * - Conditional step visibility
 * - Per-step validation
 * - Progress indicator
 * - Accessibility compliant
 */

'use client';

import React, { ReactNode, useEffect } from 'react';
import { FormProvider, UseFormReturn, FieldValues } from 'react-hook-form';
import { useFormWizard, FormWizardConfig } from '../../hooks/useFormWizard';

export interface WizardFormProps<T extends FieldValues> {
  form: UseFormReturn<T>;
  config: FormWizardConfig<T>;
  children: ReactNode;
  onComplete?: (data: T) => void | Promise<void>;
  onStepChange?: (stepId: string) => void;
}

export const WizardForm = React.forwardRef<
  HTMLFormElement,
  WizardFormProps<any>
>(
  (
    { form, config, children, onComplete, onStepChange, ...props },
    ref
  ) => {
    const { watch, handleSubmit, trigger } = form;
    const formData = watch();

    const wizard = useFormWizard(
      config,
      formData,
      async (stepIndex) => {
        const step = config.steps[stepIndex];
        if (!step) return false;

        // Validate fields in this step
        const isValid = await trigger(step.fields as any);
        return isValid;
      }
    );

    // Notify on step change
    useEffect(() => {
      onStepChange?.(wizard.currentStep?.id || '');
    }, [wizard.currentStepIndex, wizard.currentStep, onStepChange]);

    // Handle form submission
    const handleFormSubmit = handleSubmit(async (data) => {
      if (wizard.isLastStep) {
        await onComplete?.(data);
      } else {
        await wizard.goToNextStep();
      }
    });

    return (
      <FormProvider {...form}>
        <form ref={ref} onSubmit={handleFormSubmit} {...props}>
          {/* Progress indicator */}
          <div className="wizard-progress" role="progressbar" aria-valuenow={wizard.progress.current} aria-valuemin={1} aria-valuemax={wizard.progress.total}>
            <div className="progress-bar">
              <div
                className="progress-fill"
                style={{ width: `${wizard.progress.percentage}%` }}
              />
            </div>
            <p className="progress-text">
              Step {wizard.progress.current} of {wizard.progress.total}
            </p>
          </div>

          {/* Step indicator */}
          <div className="wizard-steps" role="tablist">
            {wizard.visibleSteps.map((step, index) => (
              <button
                key={step.id}
                type="button"
                onClick={() => wizard.jumpToStep(step.id)}
                disabled={!wizard.visitedSteps.has(index) && index > wizard.currentStepIndex}
                className={`step-indicator ${index === wizard.currentStepIndex ? 'active' : ''} ${wizard.visitedSteps.has(index) ? 'visited' : ''}`}
                role="tab"
                aria-selected={index === wizard.currentStepIndex}
                aria-label={step.title}
              >
                <span className="step-number">{index + 1}</span>
                <span className="step-title">{step.title}</span>
              </button>
            ))}
          </div>

          {/* Current step content */}
          <div className="wizard-content">
            {wizard.currentStep && (
              <div
                className="step-content"
                role="region"
                aria-label={wizard.currentStep.title}
              >
                <h2 className="step-title">{wizard.currentStep.title}</h2>
                {wizard.currentStep.description && (
                  <p className="step-description">
                    {wizard.currentStep.description}
                  </p>
                )}

                {/* Render step content */}
                {children}
              </div>
            )}
          </div>

          {/* Navigation buttons */}
          <div className="wizard-actions">
            <button
              type="button"
              onClick={() => wizard.goToPreviousStep()}
              disabled={wizard.isFirstStep}
              className="btn-previous"
              aria-label="Go to previous step"
            >
              Back
            </button>

            <button
              type="submit"
              className="btn-next"
              aria-label={wizard.isLastStep ? 'Complete form' : 'Go to next step'}
            >
              {wizard.isLastStep ? 'Complete' : 'Next'}
            </button>
          </div>
        </form>
      </FormProvider>
    );
  }
);

WizardForm.displayName = 'WizardForm';
