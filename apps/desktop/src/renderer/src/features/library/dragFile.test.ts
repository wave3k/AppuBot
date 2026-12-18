import { describe, expect, it } from 'vitest';
import { LIBRARY_DRAG, isDroppable, readDraggedFile } from './dragFile';

const dt = (data: Record<string, string>, types = Object.keys(data)) => ({ types, getData: (k: string) => data[k] ?? '' }) as unknown as DataTransfer;

describe('a file dragged into the chat', () => {
  it('is read back from the drag', () => {
    const f = readDraggedFile(dt({ [LIBRARY_DRAG]: JSON.stringify({ id: 'f_1', name: 'a.png', mimeType: 'image/png', size: 12, url: '/files/f_1' }) }));
    expect(f).toEqual({ id: 'f_1', name: 'a.png', mimeType: 'image/png', size: 12, url: '/files/f_1' });
  });
  it('is none when the drag carries no file of AppuBot, or a broken one', () => {
    expect(readDraggedFile(dt({}))).toBeNull();
    expect(readDraggedFile(dt({ [LIBRARY_DRAG]: 'not json' }))).toBeNull();
    expect(readDraggedFile(dt({ [LIBRARY_DRAG]: JSON.stringify({ name: 'x' }) }))).toBeNull();
    expect(readDraggedFile(null)).toBeNull();
  });
  it('is taken by the chat only when it carries files', () => {
    expect(isDroppable(dt({}, ['Files']))).toBe(true);
    expect(isDroppable(dt({}, [LIBRARY_DRAG]))).toBe(true);
    expect(isDroppable(dt({}, ['text/plain']))).toBe(false);
    expect(isDroppable(null)).toBe(false);
  });
});
