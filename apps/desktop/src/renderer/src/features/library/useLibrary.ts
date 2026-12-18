// The Library's files as the computer lists them (`files.library`), read again when a file is sent or attached: the
// page (LibraryView) and the side panel's tab (LibraryPanel) share it.
import { useEffect, useState } from 'react';
import type { LibraryItem } from '@appubot/protocol';
import { rpc } from '../../lib/gateway';
import { useStore } from '../../lib/store';

export function useLibrary(): { items: LibraryItem[] | null; failed: boolean; outdated: boolean; reload: () => void } {
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  // a computer on a version from before the Library (a VPS not updated yet) doesn't know `files.library`
  const [outdated, setOutdated] = useState(false);
  // a file sent or attached while the page is open (`file.created`) brings the list up to date
  const latest = useStore((s) => s.files[0]?.id);
  const conn = useStore((s) => s.conn);
  const load = () => {
    rpc('files.library', { limit: 2000, all: true }).then((list) => { setItems(list); setFailed(false); setOutdated(false); }, (e: unknown) => {
      const unknown = (e as { code?: string } | null)?.code === 'unknown_method' || /Unknown method/.test(String((e as Error)?.message ?? e));
      setOutdated(unknown);
      setFailed(!unknown);
      setItems((x) => x ?? []);
    });
  };
  useEffect(() => { if (conn === 'connected') load(); }, [latest, conn]); // eslint-disable-line react-hooks/exhaustive-deps
  return { items, failed, outdated, reload: load };
}
