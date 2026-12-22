/**
 * Tests for useDirtyTracking hook
 */

import { renderHook, act } from '@testing-library/react';
import { useDirtyTracking } from '../useDirtyTracking';

describe('useDirtyTracking', () => {
  const createMockWatch = (values: Record<string, any>) => {
    return () => values;
  };

  it('tracks field modifications', () => {
    const values = { email: 'test@example.com', name: 'John' };
    const mockWatch = createMockWatch(values);

    const { result } = renderHook(() =>
      useDirtyTracking(mockWatch, { email: 'old@example.com', name: 'John' })
    );

    expect(result.current.isDirty).toBe(true);
    expect(result.current.dirtyFields.has('email')).toBe(true);
  });

  it('recognizes unchanged fields', () => {
    const values = { email: 'test@example.com', name: 'John' };
    const mockWatch = createMockWatch(values);

    const { result } = renderHook(() =>
      useDirtyTracking(mockWatch, values)
    );

    expect(result.current.isDirty).toBe(false);
    expect(result.current.dirtyFields.size).toBe(0);
  });

  it('gets dirty field details', () => {
    const values = { email: 'new@example.com' };
    const mockWatch = createMockWatch(values);

    const { result } = renderHook(() =>
      useDirtyTracking(mockWatch, { email: 'old@example.com' })
    );

    const dirtyField = result.current.getDirtyField('email');
    expect(dirtyField?.value).toBe('new@example.com');
    expect(dirtyField?.initialValue).toBe('old@example.com');
    expect(dirtyField?.isDirty).toBe(true);
    expect(dirtyField?.touched).toBe(true);
  });

  it('returns dirty values only', () => {
    const values = { email: 'new@example.com', name: 'John' };
    const mockWatch = createMockWatch(values);

    const { result } = renderHook(() =>
      useDirtyTracking(mockWatch, { email: 'old@example.com', name: 'John' })
    );

    const dirtyValues = result.current.getDirtyValues();
    expect(dirtyValues).toEqual({ email: 'new@example.com' });
    expect(dirtyValues.name).toBeUndefined();
  });

  it('resets dirty tracking to current values', () => {
    const values = { email: 'new@example.com' };
    const mockWatch = createMockWatch(values);

    const { result } = renderHook(() =>
      useDirtyTracking(mockWatch, { email: 'old@example.com' })
    );

    expect(result.current.isDirty).toBe(true);

    act(() => {
      result.current.resetDirty();
    });

    expect(result.current.isDirty).toBe(false);
  });

  it('returns dirty field names', () => {
    const values = { email: 'new@example.com', phone: '555-1234', name: 'John' };
    const mockWatch = createMockWatch(values);

    const { result } = renderHook(() =>
      useDirtyTracking(mockWatch, {
        email: 'old@example.com',
        phone: '555-1234',
        name: 'John',
      })
    );

    const dirtyNames = result.current.getDirtyFieldNames();
    expect(dirtyNames).toContain('email');
    expect(dirtyNames).not.toContain('phone');
    expect(dirtyNames).not.toContain('name');
  });
});
