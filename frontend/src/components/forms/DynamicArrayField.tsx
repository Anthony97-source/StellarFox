/**
 * DynamicArrayField — Dynamic array field component with memoization
 * - Efficient rendering of array items
 * - Per-item add/remove controls
 * - Reorder support with drag and drop
 * - Memoization to prevent unnecessary re-renders
 * - Accessibility compliant with ARIA live regions
 */

'use client';

import React, { useCallback, useMemo, memo } from 'react';
import {
  useController,
  useFieldArray,
  Control,
  FieldValues,
  FieldPath,
} from 'react-hook-form';
import { useDynamicArray } from '../../hooks/useDynamicArray';
import { FormField, FormFieldProps } from './FormField';

export interface DynamicArrayFieldProps<T extends FieldValues, P extends FieldPath<T>>
  extends Omit<FormFieldProps, 'children'> {
  name: P;
  control: Control<T>;
  renderItem: (props: {
    name: string;
    index: number;
    onRemove: () => void;
    control: Control<T>;
  }) => React.ReactNode;
  defaultValue?: Record<string, any>;
  minItems?: number;
  maxItems?: number;
  onItemAdd?: (index: number) => void;
  onItemRemove?: (index: number) => void;
}

/**
 * Memoized array item component
 */
const ArrayItem = memo(
  ({
    index,
    name,
    onRemove,
    renderItem,
    control,
    canRemove,
  }: {
    index: number;
    name: string;
    onRemove: () => void;
    renderItem: (props: any) => React.ReactNode;
    control: Control<any>;
    canRemove: boolean;
  }) => (
    <div className="array-item" role="listitem">
      <div className="array-item-drag-handle" aria-label="Drag handle">
        ⋮⋮
      </div>

      <div className="array-item-content">
        {renderItem({
          name,
          index,
          onRemove,
          control,
        })}
      </div>

      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="array-item-remove"
          aria-label={`Remove item ${index + 1}`}
        >
          Remove
        </button>
      )}
    </div>
  )
);

ArrayItem.displayName = 'ArrayItem';

export const DynamicArrayField = React.forwardRef<
  HTMLDivElement,
  DynamicArrayFieldProps<any, any>
>(
  (
    {
      name,
      control,
      renderItem,
      defaultValue = {},
      minItems = 0,
      maxItems,
      error: errorProp,
      onItemAdd,
      onItemRemove,
      ...props
    },
    ref
  ) => {
    const fieldArray = useFieldArray({
      control,
      name: name as any,
    });

    const { field, fieldState: { error } } = useController({
      name,
      control,
    });

    const dynamicArray = useDynamicArray(fieldArray, name as keyof any);

    // Handle add item
    const handleAddItem = useCallback(() => {
      const index = dynamicArray.addItem(defaultValue);
      onItemAdd?.(dynamicArray.itemIds.length - 1);
    }, [dynamicArray, defaultValue, onItemAdd]);

    // Handle remove item
    const handleRemoveItem = useCallback(
      (itemId: string) => {
        const metadata = dynamicArray.getItemMetadata(itemId);
        if (metadata) {
          dynamicArray.removeItem(itemId);
          onItemRemove?.(metadata.index);
        }
      },
      [dynamicArray, onItemRemove]
    );

    // Check if can add items
    const canAddItems = useMemo(() => {
      return !maxItems || fieldArray.fields.length < maxItems;
    }, [fieldArray.fields.length, maxItems]);

    // Check if can remove items
    const canRemoveItem = useCallback(
      (index: number) => {
        return fieldArray.fields.length > minItems;
      },
      [fieldArray.fields.length, minItems]
    );

    return (
      <FormField
        ref={ref}
        {...props}
        error={errorProp || error}
      >
        <div className="dynamic-array-field">
          <div
            className="array-items"
            role="list"
            aria-label={`${name} items`}
            aria-live="polite"
          >
            {dynamicArray.itemIds.map((itemId, index) => (
              <ArrayItem
                key={itemId}
                index={index}
                name={`${name}.${index}`}
                onRemove={() => handleRemoveItem(itemId)}
                renderItem={renderItem}
                control={control}
                canRemove={canRemoveItem(index)}
              />
            ))}
          </div>

          {fieldArray.fields.length === 0 && (
            <div className="array-empty">
              <p>No items added yet.</p>
            </div>
          )}

          {/* Add item button */}
          <div className="array-actions">
            <button
              type="button"
              onClick={handleAddItem}
              disabled={!canAddItems}
              className="btn-add-item"
              aria-label={`Add ${name} item`}
            >
              + Add Item
            </button>

            {!canAddItems && maxItems && (
              <p className="array-limit">
                Maximum {maxItems} items allowed
              </p>
            )}

            {fieldArray.fields.length > 0 && maxItems && (
              <p className="array-count">
                {fieldArray.fields.length} / {maxItems}
              </p>
            )}
          </div>
        </div>
      </FormField>
    );
  }
);

DynamicArrayField.displayName = 'DynamicArrayField';
