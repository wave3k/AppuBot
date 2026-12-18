// Dragging a file of the Library (or the panel's tabs) into the chat: the tile carries the file's own details (it is
// already on the computer, so it goes as a file by id, not as bytes), the chat's column takes it, and the composer
// attaches it. Files from the person's own folders drop the same way (they carry real files).
import type { DragEvent as ReactDragEvent } from 'react';
import type { StoredFile } from '../../lib/outbox';

/** the drag's own type: a JSON `StoredFile` */
export const LIBRARY_DRAG = 'application/x-appubot-file';
/** the chat column tells its composer what was dropped on it */
export const DROP_EVENT = 'appubot:chat-drop';
export interface DropRequest { threadId: string; files: File[]; dragged: StoredFile | null }

/** Starts a drag of `file` (a tile's `onDragStart`). */
export function startFileDrag(e: ReactDragEvent, file: { id: string; name: string; mimeType: string; size: number; url?: string }): void {
  const stored: StoredFile = { id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, ...(file.url ? { url: file.url } : {}) };
  e.dataTransfer.setData(LIBRARY_DRAG, JSON.stringify(stored));
  // plain text too, for a drop anywhere that only takes text (the name, never a link into the app)
  e.dataTransfer.setData('text/plain', file.name);
  e.dataTransfer.effectAllowed = 'copy';
}

/** What a drag carries that the chat takes: the person's files or one of AppuBot's. */
export const isDroppable = (dt: DataTransfer | null): boolean => !!dt && [...dt.types].some((x) => x === 'Files' || x === LIBRARY_DRAG);

/** The file of the Library a drop carries, if it carries one (a malformed one is none). */
export function readDraggedFile(dt: DataTransfer | null): StoredFile | null {
  const raw = dt?.getData(LIBRARY_DRAG);
  if (!raw) return null;
  try {
    const f = JSON.parse(raw) as Partial<StoredFile>;
    if (typeof f.id !== 'string' || typeof f.name !== 'string' || !f.id) return null;
    return { id: f.id, name: f.name, mimeType: typeof f.mimeType === 'string' ? f.mimeType : 'application/octet-stream', size: Number(f.size) || 0, ...(typeof f.url === 'string' ? { url: f.url } : {}) };
  } catch {
    return null;
  }
}
