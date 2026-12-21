/**
 * Tests for useFormWizard hook
 */

import { renderHook, act } from '@testing-library/react';
import { useFormWizard } from '../useFormWizard';

describe('useFormWizard', () => {
  const mockConfig = {
    steps: [
      {
        id: 'step-1',
        title: 'Step 1',
        fields: ['field1'],
      },
      {
        id: 'step-2',
        title: 'Step 2',
        fields: ['field2'],
      },
      {
        id: 'step-3',
        title: 'Step 3',
        fields: ['field3'],
      },
    ],
  };

  const mockValidation = jest.fn().mockResolvedValue(true);

  it('initializes with first step active', () => {
    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    expect(result.current.currentStepIndex).toBe(0);
    expect(result.current.isFirstStep).toBe(true);
    expect(result.current.isLastStep).toBe(false);
  });

  it('progresses to next step on validation', async () => {
    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    expect(result.current.currentStepIndex).toBe(0);

    await act(async () => {
      await result.current.goToNextStep();
    });

    expect(result.current.currentStepIndex).toBe(1);
    expect(mockValidation).toHaveBeenCalledWith(0);
  });

  it('prevents next step on validation failure', async () => {
    mockValidation.mockResolvedValueOnce(false);

    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    await act(async () => {
      const success = await result.current.goToNextStep();
      expect(success).toBe(false);
    });

    expect(result.current.currentStepIndex).toBe(0);
  });

  it('goes to previous step', async () => {
    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    // Move to step 2
    await act(async () => {
      await result.current.goToNextStep();
    });

    expect(result.current.currentStepIndex).toBe(1);

    // Go back to step 1
    act(() => {
      result.current.goToPreviousStep();
    });

    expect(result.current.currentStepIndex).toBe(0);
  });

  it('calculates progress correctly', () => {
    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    expect(result.current.progress.current).toBe(1);
    expect(result.current.progress.total).toBe(3);
    expect(result.current.progress.percentage).toBe(0); // (1/3) * 100 ≈ 33

    act(() => {
      result.current.goToNextStep();
    });

    expect(result.current.progress.current).toBe(2);
    expect(result.current.progress.percentage).toBeCloseTo(66.67);
  });

  it('marks wizard complete on last step', async () => {
    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    // Move to last step
    await act(async () => {
      await result.current.goToNextStep();
      await result.current.goToNextStep();
    });

    expect(result.current.isLastStep).toBe(true);
    expect(result.current.isComplete).toBe(false);

    // Complete wizard
    await act(async () => {
      await result.current.goToNextStep();
    });

    expect(result.current.isComplete).toBe(true);
  });

  it('filters invisible steps', () => {
    const configWithConditional = {
      steps: [
        { id: 'step-1', title: 'Step 1', fields: ['field1'] },
        {
          id: 'step-2',
          title: 'Step 2',
          fields: ['field2'],
          isVisible: () => false, // Hidden
        },
        { id: 'step-3', title: 'Step 3', fields: ['field3'] },
      ],
    };

    const { result } = renderHook(() =>
      useFormWizard(configWithConditional, {}, mockValidation)
    );

    expect(result.current.visibleSteps.length).toBe(2);
    expect(result.current.visibleSteps[0].id).toBe('step-1');
    expect(result.current.visibleSteps[1].id).toBe('step-3');
  });

  it('allows jumping to visited steps', async () => {
    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    // Visit step 2
    await act(async () => {
      await result.current.goToNextStep();
    });

    expect(result.current.currentStepIndex).toBe(1);

    // Jump back to step 1
    act(() => {
      result.current.jumpToStep('step-1');
    });

    expect(result.current.currentStepIndex).toBe(0);
  });

  it('resets wizard to initial state', async () => {
    const { result } = renderHook(() =>
      useFormWizard(mockConfig, {}, mockValidation)
    );

    await act(async () => {
      await result.current.goToNextStep();
      await result.current.goToNextStep();
    });

    expect(result.current.currentStepIndex).toBe(2);

    act(() => {
      result.current.reset();
    });

    expect(result.current.currentStepIndex).toBe(0);
    expect(result.current.isComplete).toBe(false);
  });
});
