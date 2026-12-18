import type { FileAttachment } from '@appubot/protocol';
import { downloadRemoteFile, remoteComputer } from '../features/cloud/remoteFiles';
import { errorMessage, fileUrl } from './gateway';
import { t } from './i18n';
import { native } from './native';
import { notifySaved } from './savedNotice';
import { pushToast } from './store';

/** What a mime type is usually called as an extension, for a picture saved under a name without one. */
const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp' };

/** `name` with the extension its bytes call for, when it has none. */
export function nameWithExtension(name: string, mimeType: string): string {
  const base = name.trim() || 'image';
  if (/\.[a-z0-9]{1,5}$/i.test(base)) return base;
  const ext = EXT[mimeType.split(';')[0]!.trim().toLowerCase()];
  return ext ? `${base}.${ext}` : base;
}

/**
 * Puts `blob` in the Downloads folder (main writes it, and nothing opens) and says where it went; where main can't
 * (an older one), the browser engine asks where to put it.
 */
export async function saveBlob(blob: Blob, name: string): Promise<void> {
  const save = native().saveDownload;
  if (typeof save === 'function') {
    const path = await save(name, new Uint8Array(await blob.arrayBuffer()));
    notifySaved(name, path);
    return;
  }
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  notifySaved(name);
}

/** Saves what `src` (a gateway, blob or data URL) holds under `name`; says so when it can't. */
export async function saveFromUrl(src: string, name: string): Promise<void> {
  try {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`${res.status}`);
    const blob = await res.blob();
    await saveBlob(blob, nameWithExtension(name, blob.type));
  } catch (e) {
    pushToast({ level: 'error', title: t('cloud.files.downloadFailedName', { name }), body: errorMessage(e) });
  }
}

/** Download a file of the Library or a chat: from this computer's gateway, or brought over from the remote computer it lives on. */
export async function downloadFile(file: Pick<FileAttachment, 'id' | 'name' | 'url' | 'mimeType' | 'size'>): Promise<void> {
  if (remoteComputer()) { await downloadRemoteFile(file); return; }
  await saveFromUrl(fileUrl(file), file.name);
}
