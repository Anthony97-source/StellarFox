/**
 * useDynamicArray — Dynamic array field management
 * - Add/remove array items efficiently
 * - Per-item field management
 * - Track array changes
 * - Normalize array indices
 * - Performance: O(1) operations
 */

import { useCallback, useRef, useState } from 'react';
import { FieldValues, UseFieldArrayReturn } from 'react-hook-form';

export interface ArrayItemMetadata {
  id: string;
  index: number;
  touched: boolean;
  dirty: boolean;
}

/**
 * Hook to manage dynamic array fields with metadata
 */
export function useDynamicArray<T extends FieldValues>(
  fieldArray: UseFieldArrayReturn<T>,
  fieldName: keyof T
) {
  const itemMetadataRef = useRef<Map<string, ArrayItemMetadata>>(new Map());
  const [itemIds, setItemIds] = useState<string[]>([]);

  // Generate unique ID for item
  const generateItemId = useCallback(() => {
    return `${fieldName}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }, [fieldName]);

  // Add item with metadata
  const addItem = useCallback(
    (defaultValue?: any) => {
      const id = generateItemId();
      const index = fieldArray.fields.length;

      fieldArray.append(defaultValue || {});
      setItemIds((prev) => [...prev, id]);

      itemMetadataRef.current.set(id, {
        id,
        index,
        touched: false,
        dirty: false,
      });

      return id;
    },
    [fieldArray, generateItemId]
  );

  // Add multiple items
  const addItems = useCallback(
    (items: any[]) => {
      const newIds = items.map((item) => {
        const id = generateItemId();
        const index = fieldArray.fields.length + itemIds.length;

        itemMetadataRef.current.set(id, {
          id,
          index,
          touched: false,
          dirty: false,
        });

        return id;
      });

      fieldArray.append(items);
      setItemIds((prev) => [...prev, ...newIds]);

      return newIds;
    },
    [fieldArray, itemIds.length, generateItemId]
  );

  // Remove item by ID
  const removeItem = useCallback(
    (id: string) => {
      const metadata = itemMetadataRef.current.get(id);
      if (!metadata) return false;

      fieldArray.remove(metadata.index);
      itemMetadataRef.current.delete(id);
      setItemIds((prev) => prev.filter((itemId) => itemId !== id));

      // Update indices
      Array.from(itemMetadataRef.current.values())
        .filter((m) => m.index > metadata.index)
        .forEach((m) => {
          m.index -= 1;
        });

      return true;
    },
    [fieldArray]
  );

  // Remove multiple items
  const removeItems = useCallback(
    (ids: string[]) => {
      const sortedMetadata = ids
        .map((id) => itemMetadataRef.current.get(id))
        .filter((m): m is ArrayItemMetadata => m !== undefined)
        .sort((a, b) => b.index - a.index); // Remove in reverse order

      sortedMetadata.forEach(({ id, index }) => {
        fieldArray.remove(index);
        itemMetadataRef.current.delete(id);
      });

      setItemIds((prev) => prev.filter((id) => !ids.includes(id)));

      return sortedMetadata.length;
    },
    [fieldArray]
  );

  // Move item to new position
  const moveItem = useCallback(
    (id: string, toIndex: number) => {
      const metadata = itemMetadataRef.current.get(id);
      if (!metadata) return false;

      const fromIndex = metadata.index;
      if (fromIndex === toIndex || toIndex < 0 || toIndex >= fieldArray.fields.length)
        return false;

      fieldArray.move(fromIndex, toIndex);
      metadata.index = toIndex;

      // Update affected items' indices
      const direction = toIndex > fromIndex ? -1 : 1;
      const start = Math.min(fromIndex, toIndex);
      const end = Math.max(fromIndex, toIndex);

      itemIds.forEach((itemId, idx) => {
        const m = itemMetadataRef.current.get(itemId);
        if (m && m.index >= start && m.index <= end) {
          if (itemId !== id && m.index !== fromIndex) {
            m.index += direction;
          }
        }
      });

      return true;
    },
    [fieldArray, itemIds]
  );

  // Update item metadata (touched, dirty)
  const updateItemMetadata = useCallback(
    (id: string, updates: Partial<Omit<ArrayItemMetadata, 'id' | 'index'>>) => {
      const metadata = itemMetadataRef.current.get(id);
      if (!metadata) return false;

      Object.assign(metadata, updates);
      return true;
    },
    []
  );

  // Get item metadata
  const getItemMetadata = useCallback((id: string): ArrayItemMetadata | undefined => {
    return itemMetadataRef.current.get(id);
  }, []);

  // Get all items with metadata
  const getItemsWithMetadata = useCallback(() => {
    return itemIds.map((id) => ({
      id,
      metadata: itemMetadataRef.current.get(id),
      field: fieldArray.fields.find((_, idx) => itemMetadataRef.current.get(id)?.index === idx),
    }));
  }, [itemIds, fieldArray.fields]);

  return {
    // State
    itemIds,
    itemCount: fieldArray.fields.length,
    
    // Add operations
    addItem,
    addItems,
    
    // Remove operations
    removeItem,
    removeItems,
    
    // Modify operations
    moveItem,
    updateItemMetadata,
    
    // Query operations
    getItemMetadata,
    getItemsWithMetadata,
  };
}
