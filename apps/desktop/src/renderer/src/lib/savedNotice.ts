import { native } from './native';
import { t } from './i18n';
import { pushToast } from './store';

/**
 * A file was saved: a notice with its name and where it went, and a button to show it there. Nothing opens by itself
 * (the file manager used to come up on every download). `path` is absent when the browser engine saved it (it asked
 * where, and doesn't say).
 */
export function notifySaved(name: string, path?: string): void {
  pushToast({
    level: 'success',
    title: t('files.saved', { name }),
    ...(path ? { body: path, actions: [{ label: t('chat.media.reveal'), onClick: () => void native().showInFolder(path) }] } : {}),
  });
}
