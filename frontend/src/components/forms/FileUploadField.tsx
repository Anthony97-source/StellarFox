/**
 * FileUploadField — Accessible file upload component
 * - Drag and drop support
 * - File validation
 * - Progress tracking
 * - Accessibility compliant
 * - ARIA live regions for feedback
 */

'use client';

import React, { useCallback, useRef, useState } from 'react';
import { useController, Control, FieldValues, FieldPath } from 'react-hook-form';
import { FormField, FormFieldProps } from './FormField';

export interface FileUploadFieldProps<T extends FieldValues, P extends FieldPath<T>>
  extends Omit<FormFieldProps, 'children'> {
  name: P;
  control: Control<T>;
  accept?: string;
  multiple?: boolean;
  maxSize?: number; // bytes
  maxFiles?: number;
  onFilesSelected?: (files: File[]) => void;
  onUpload?: (files: File[]) => Promise<void>;
}

export const FileUploadField = React.forwardRef<
  HTMLDivElement,
  FileUploadFieldProps<any, any>
>(
  (
    {
      name,
      control,
      accept,
      multiple = false,
      maxSize,
      maxFiles,
      onFilesSelected,
      onUpload,
      error: errorProp,
      ...props
    },
    ref
  ) => {
    const { field, fieldState: { error } } = useController({
      name,
      control,
    });

    const inputRef = useRef<HTMLInputElement>(null);
    const [isDragover, setIsDragover] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
    const [validationErrors, setValidationErrors] = useState<string[]>([]);

    // Validate files
    const validateFiles = useCallback(
      (files: FileList | File[]): { valid: File[]; errors: string[] } => {
        const fileArray = Array.from(files);
        const errors: string[] = [];
        const valid: File[] = [];

        if (maxFiles && fileArray.length > maxFiles) {
          errors.push(`Maximum ${maxFiles} files allowed`);
          return { valid: [], errors };
        }

        fileArray.forEach((file) => {
          if (maxSize && file.size > maxSize) {
            errors.push(`${file.name} exceeds ${formatFileSize(maxSize)}`);
          } else {
            valid.push(file);
          }
        });

        return { valid, errors };
      },
      [maxSize, maxFiles]
    );

    // Handle file selection
    const handleFileSelect = useCallback(
      async (files: FileList | File[]) => {
        const { valid, errors } = validateFiles(files);

        if (errors.length > 0) {
          setValidationErrors(errors);
          return;
        }

        setValidationErrors([]);
        onFilesSelected?.(valid);

        if (onUpload) {
          setUploading(true);
          try {
            await onUpload(valid);
            setUploadedFiles((prev) => [...prev, ...valid]);
            field.onChange(valid);
          } catch (err) {
            setValidationErrors([
              err instanceof Error ? err.message : 'Upload failed',
            ]);
          } finally {
            setUploading(false);
          }
        } else {
          field.onChange(valid);
        }
      },
      [validateFiles, onFilesSelected, onUpload, field]
    );

    // Handle input change
    const handleInputChange = useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => {
        if (e.target.files) {
          handleFileSelect(e.target.files);
        }
      },
      [handleFileSelect]
    );

    // Handle drag and drop
    const handleDragover = useCallback((e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragover(true);
    }, []);

    const handleDragleave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragover(false);
    }, []);

    const handleDrop = useCallback(
      (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        setIsDragover(false);

        if (e.dataTransfer.files) {
          handleFileSelect(e.dataTransfer.files);
        }
      },
      [handleFileSelect]
    );

    // Remove file
    const removeFile = useCallback((index: number) => {
      setUploadedFiles((prev) => prev.filter((_, i) => i !== index));
      field.onChange(uploadedFiles.filter((_, i) => i !== index));
    }, [uploadedFiles, field]);

    return (
      <FormField
        ref={ref}
        {...props}
        error={errorProp || error}
      >
        <div className="file-upload-container">
          <div
            className={`file-upload-zone ${isDragover ? 'dragover' : ''}`}
            onDragover={handleDragover}
            onDragleave={handleDragleave}
            onDrop={handleDrop}
            role="button"
            tabIndex={0}
            aria-label="File upload area"
            aria-describedby={`${name}-instructions`}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                inputRef.current?.click();
              }
            }}
          >
            <input
              ref={inputRef}
              type="file"
              {...field}
              accept={accept}
              multiple={multiple}
              onChange={handleInputChange}
              disabled={uploading}
              aria-hidden="true"
              className="file-input"
            />

            <div className="file-upload-content">
              <svg
                className="file-upload-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>

              <p id={`${name}-instructions`} className="file-upload-text">
                Drag and drop files here, or click to select
              </p>

              {accept && (
                <p className="file-upload-formats">
                  Accepted formats: {accept}
                </p>
              )}

              {maxSize && (
                <p className="file-upload-size">
                  Maximum file size: {formatFileSize(maxSize)}
                </p>
              )}
            </div>
          </div>

          {/* Uploaded files list */}
          {uploadedFiles.length > 0 && (
            <div className="file-list" role="list" aria-label="Uploaded files">
              {uploadedFiles.map((file, index) => (
                <div
                  key={`${file.name}-${index}`}
                  className="file-item"
                  role="listitem"
                >
                  <span className="file-name">{file.name}</span>
                  <span className="file-size">({formatFileSize(file.size)})</span>
                  <button
                    type="button"
                    onClick={() => removeFile(index)}
                    className="file-remove"
                    aria-label={`Remove ${file.name}`}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Validation errors */}
          {validationErrors.length > 0 && (
            <div
              role="alert"
              className="file-errors"
              aria-live="polite"
            >
              {validationErrors.map((err, idx) => (
                <p key={idx} className="file-error">
                  {err}
                </p>
              ))}
            </div>
          )}

          {/* Upload status */}
          {uploading && (
            <div className="file-uploading" aria-live="polite">
              <span className="spinner" />
              Uploading files...
            </div>
          )}
        </div>
      </FormField>
    );
  }
);

FileUploadField.displayName = 'FileUploadField';

/**
 * Format bytes to human-readable file size
 */
function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';

  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));

  return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
}
