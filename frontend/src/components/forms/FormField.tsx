/**
 * FormField — Accessible form field wrapper with error handling
 * - ARIA labels, descriptions, and error messages
 * - Automatic label associations
 * - Error state styling
 * - Accessibility compliant
 */

'use client';

import React, { forwardRef, ReactNode, HTMLAttributes } from 'react';
import { FieldError } from 'react-hook-form';

export interface FormFieldProps extends HTMLAttributes<HTMLDivElement> {
  label?: string;
  description?: string;
  error?: FieldError | string;
  required?: boolean;
  disabled?: boolean;
  hint?: string;
  children: ReactNode;
  id?: string;
  htmlFor?: string;
}

export const FormField = forwardRef<HTMLDivElement, FormFieldProps>(
  (
    {
      label,
      description,
      error,
      required,
      disabled,
      hint,
      children,
      id,
      htmlFor,
      className = '',
      ...props
    },
    ref
  ) => {
    const fieldId = id || htmlFor;
    const errorId = error ? `${fieldId}-error` : undefined;
    const descriptionId = description ? `${fieldId}-description` : undefined;
    const hintId = hint ? `${fieldId}-hint` : undefined;

    // Combine aria-describedby
    const ariaDescribedBy = [errorId, descriptionId, hintId]
      .filter(Boolean)
      .join(' ') || undefined;

    return (
      <div
        ref={ref}
        className={`form-field ${className}`}
        {...props}
      >
        {label && (
          <label
            htmlFor={fieldId}
            className={`form-label ${required ? 'required' : ''} ${disabled ? 'disabled' : ''}`}
          >
            {label}
            {required && <span className="required-indicator" aria-label="required">*</span>}
          </label>
        )}

        {description && (
          <p id={descriptionId} className="form-description">
            {description}
          </p>
        )}

        <div
          className={`form-control ${error ? 'has-error' : ''} ${disabled ? 'disabled' : ''}`}
          aria-invalid={!!error}
          aria-describedby={ariaDescribedBy}
        >
          {React.cloneElement(children as React.ReactElement, {
            id: fieldId,
            disabled,
            'aria-invalid': !!error,
            'aria-describedby': ariaDescribedBy,
          })}
        </div>

        {error && (
          <div
            id={errorId}
            role="alert"
            className="form-error"
            aria-live="polite"
          >
            {typeof error === 'string' ? error : error.message}
          </div>
        )}

        {hint && !error && (
          <p id={hintId} className="form-hint">
            {hint}
          </p>
        )}
      </div>
    );
  }
);

FormField.displayName = 'FormField';
