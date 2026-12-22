/**
 * Example: Complete form implementation with all patterns
 * - Multi-step wizard
 * - Conditional fields
 * - Dynamic arrays
 * - File uploads
 * - Async validation
 * - Dirty tracking
 * - Auto-save
 */

'use client';

import React, { useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { WizardForm } from './WizardForm';
import { FormField } from './FormField';
import { FileUploadField } from './FileUploadField';
import { DynamicArrayField } from './DynamicArrayField';
import { useFormWizard } from '../../hooks/useFormWizard';
import { useDirtyTracking, usePreventNavigation } from '../../hooks/useDirtyTracking';
import { useAutoSave } from '../../hooks/useAutoSave';
import { useConditionalFields, ConditionalRules } from '../../hooks/useConditionalFields';
import { useAsyncValidation } from '../../hooks/useAsyncValidation';

// Define form schema
const userSchema = z.object({
  // Step 1: Basic Info
  firstName: z.string().min(2),
  lastName: z.string().min(2),
  email: z.string().email(),

  // Step 2: Conditional fields
  accountType: z.enum(['personal', 'business']),
  businessName: z.string().optional(),

  // Step 3: Dynamic array
  experience: z.array(
    z.object({
      company: z.string(),
      position: z.string(),
      years: z.number().min(0).max(60),
    })
  ),

  // Step 4: File upload
  resume: z.instanceof(File).optional(),
  portfolio: z.array(z.instanceof(File)),
});

type FormData = z.infer<typeof userSchema>;

export function CompleteFormExample() {
  const [submitData, setSubmitData] = useState<Partial<FormData> | null>(null);

  const form = useForm<FormData>({
    resolver: zodResolver(userSchema),
    defaultValues: {
      experience: [],
      portfolio: [],
    },
  });

  const { watch, control, handleSubmit, trigger } = form;
  const formData = watch();

  // Track dirty fields
  const { isDirty, getDirtyFieldNames } = useDirtyTracking(watch, form.formState.defaultValues);
  usePreventNavigation(isDirty);

  // Auto-save to localStorage
  const { status: autoSaveStatus } = useAutoSave(formData, {
    key: 'form-draft',
    debounceMs: 2000,
    storage: 'localStorage',
  });

  // Conditional fields
  const { isFieldVisible, isFieldRequired } = useConditionalFields(
    {
      businessName: {
        visibility: ConditionalRules.equals('accountType', 'business'),
        required: ConditionalRules.equals('accountType', 'business'),
        dependsOn: ['accountType'],
      },
    },
    formData
  );

  // Async validation
  const { validateDebounced } = useAsyncValidation();

  // Email validation
  const validateEmail = async (email: string) => {
    try {
      // Simulate API call
      const response = await fetch(`/api/validate-email?email=${email}`);
      return response.ok;
    } catch {
      return false;
    }
  };

  // Define wizard steps
  const wizardConfig = {
    steps: [
      {
        id: 'basic-info',
        title: 'Basic Information',
        description: 'Enter your name and email',
        fields: ['firstName', 'lastName', 'email'],
      },
      {
        id: 'account-type',
        title: 'Account Type',
        description: 'Select account type and provide business name if applicable',
        fields: ['accountType', 'businessName'],
      },
      {
        id: 'experience',
        title: 'Work Experience',
        description: 'Add your work experience',
        fields: ['experience'],
      },
      {
        id: 'documents',
        title: 'Documents',
        description: 'Upload your resume and portfolio',
        fields: ['resume', 'portfolio'],
      },
    ],
  };

  // Handle form completion
  const onComplete = async (data: FormData) => {
    setSubmitData(data);
    console.log('Form completed:', data);
  };

  return (
    <div className="form-container">
      <WizardForm<FormData>
        form={form}
        config={wizardConfig}
        onComplete={onComplete}
      >
        {/* Step 1: Basic Info */}
        {form.formState.isSubmitting === false && (
          <>
            <Controller
              name="firstName"
              control={control}
              render={({ field, fieldState: { error } }) => (
                <FormField
                  label="First Name"
                  error={error}
                  required
                >
                  <input
                    {...field}
                    type="text"
                    placeholder="Enter first name"
                  />
                </FormField>
              )}
            />

            <Controller
              name="lastName"
              control={control}
              render={({ field, fieldState: { error } }) => (
                <FormField
                  label="Last Name"
                  error={error}
                  required
                >
                  <input
                    {...field}
                    type="text"
                    placeholder="Enter last name"
                  />
                </FormField>
              )}
            />

            <Controller
              name="email"
              control={control}
              rules={{
                validate: async (value) => {
                  const result = await validateDebounced(
                    'email',
                    value,
                    validateEmail
                  );
                  return result.valid || result.error;
                },
              }}
              render={({ field, fieldState: { error } }) => (
                <FormField
                  label="Email"
                  error={error}
                  required
                  hint="We'll verify this email"
                >
                  <input
                    {...field}
                    type="email"
                    placeholder="Enter email"
                  />
                </FormField>
              )}
            />
          </>
        )}

        {/* Step 2: Account Type */}
        {form.formState.isSubmitting === false && (
          <>
            <Controller
              name="accountType"
              control={control}
              render={({ field, fieldState: { error } }) => (
                <FormField
                  label="Account Type"
                  error={error}
                  required
                >
                  <select {...field}>
                    <option value="">Select account type</option>
                    <option value="personal">Personal</option>
                    <option value="business">Business</option>
                  </select>
                </FormField>
              )}
            />

            {isFieldVisible('businessName') && (
              <Controller
                name="businessName"
                control={control}
                rules={{
                  required: isFieldRequired('businessName'),
                }}
                render={({ field, fieldState: { error } }) => (
                  <FormField
                    label="Business Name"
                    error={error}
                    required={isFieldRequired('businessName')}
                  >
                    <input
                      {...field}
                      type="text"
                      placeholder="Enter business name"
                    />
                  </FormField>
                )}
              />
            )}
          </>
        )}

        {/* Step 3: Experience */}
        {form.formState.isSubmitting === false && (
          <DynamicArrayField
            name="experience"
            control={control}
            label="Work Experience"
            minItems={0}
            maxItems={10}
            renderItem={({ name, control }) => (
              <>
                <Controller
                  name={`${name}.company` as any}
                  control={control}
                  render={({ field, fieldState: { error } }) => (
                    <FormField label="Company" error={error} required>
                      <input {...field} type="text" placeholder="Company" />
                    </FormField>
                  )}
                />
                <Controller
                  name={`${name}.position` as any}
                  control={control}
                  render={({ field, fieldState: { error } }) => (
                    <FormField label="Position" error={error} required>
                      <input {...field} type="text" placeholder="Position" />
                    </FormField>
                  )}
                />
                <Controller
                  name={`${name}.years` as any}
                  control={control}
                  render={({ field, fieldState: { error } }) => (
                    <FormField label="Years" error={error} required>
                      <input
                        {...field}
                        type="number"
                        placeholder="Years"
                        min="0"
                        max="60"
                      />
                    </FormField>
                  )}
                />
              </>
            )}
          />
        )}

        {/* Step 4: Documents */}
        {form.formState.isSubmitting === false && (
          <>
            <FileUploadField
              name="resume"
              control={control}
              label="Resume"
              accept=".pdf,.doc,.docx"
              maxSize={5 * 1024 * 1024} // 5MB
            />

            <FileUploadField
              name="portfolio"
              control={control}
              label="Portfolio Files"
              accept=".pdf,.jpg,.png,.zip"
              multiple
              maxSize={10 * 1024 * 1024} // 10MB
              maxFiles={5}
            />
          </>
        )}
      </WizardForm>

      {/* Auto-save status */}
      {autoSaveStatus !== 'idle' && (
        <div className="auto-save-status">
          {autoSaveStatus === 'saving' && '💾 Saving...'}
          {autoSaveStatus === 'saved' && '✓ Saved'}
          {autoSaveStatus === 'error' && '✕ Save failed'}
        </div>
      )}

      {/* Dirty fields indicator */}
      {isDirty && (
        <div className="dirty-indicator">
          You have unsaved changes: {getDirtyFieldNames().join(', ')}
        </div>
      )}

      {/* Submit result */}
      {submitData && (
        <div className="submit-result">
          <h3>Form submitted!</h3>
          <pre>{JSON.stringify(submitData, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}
