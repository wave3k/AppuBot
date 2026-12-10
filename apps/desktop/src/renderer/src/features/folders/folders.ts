/**
 * Roster folders: bots and groups filed under a name in the sidebar (`Bot.folder`, `Group.folder`), so a folder is
 * the same on every device. Their names are also kept in `Settings.rosterFolders`: a folder emptied of its last
 * member stays in the roster (empty, ready to fill again) and only `removeFolder` — the folder's own menu —
 * deletes it. Which ones are folded away is this window's own (localStorage).
 */
import type { Bot, Group } from '@appubot/protocol';
import { updateBot } from '../../lib/actions';
import { updateSettings } from '../../lib/choices';
import { getState } from '../../lib/store';
import { updateGroup } from '../groups/groups';

/** every folder: the kept names plus every folder something is in, in name order */
export function folderNames(bots: readonly Bot[], groups: readonly Group[], saved: readonly string[] = []): string[] {
  // the kept names in their own order (dragged up or down: `moveFolder`), then any other a bot or group is in, by name
  const kept = [...new Set(saved)];
  const others = new Set<string>();
  for (const b of bots) if (b.folder && !kept.includes(b.folder)) others.add(b.folder);
  for (const g of groups) if (g.folder && !kept.includes(g.folder)) others.add(g.folder);
  return [...kept, ...[...others].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }))];
}

/** A folder dragged onto another's place in the roster (2026-12-10, after upstream #243): the order is kept in Settings. */
export async function moveFolder(name: string, before: string): Promise<void> {
  if (name === before) return;
  const s = getState();
  const list = folderNames(s.bots, s.groups, keptFolderNames()).filter((f) => f !== name);
  const at = list.indexOf(before);
  list.splice(at < 0 ? list.length : at, 0, name);
  await persistFolderNames(list);
}

/** the kept folder names (Settings' `rosterFolders`), as they stand right now */
export function keptFolderNames(): string[] {
  return getState().settings?.rosterFolders ?? [];
}

/** Keeps `names` as the roster's folders (a no-op when they already are). */
async function persistFolderNames(names: readonly string[]): Promise<void> {
  const cur = keptFolderNames();
  if (cur.length === names.length && cur.every((n, i) => n === names[i])) return;
  await updateSettings({ rosterFolders: [...names] });
}

/** Files a bot in a folder ('' takes it out). A folder it lands in joins the kept names, so it outlives its members. */
export async function setBotFolder(bot: Bot, folder: string): Promise<void> {
  if ((bot.folder ?? '') === folder) return;
  await updateBot(bot, { folder });
  if (folder && !keptFolderNames().includes(folder)) await persistFolderNames([...keptFolderNames(), folder]);
}

/** Files a group in a folder ('' takes it out). */
export async function setGroupFolder(group: Group, folder: string): Promise<void> {
  if ((group.folder ?? '') === folder) return;
  await updateGroup(group.id, { folder });
  if (folder && !keptFolderNames().includes(folder)) await persistFolderNames([...keptFolderNames(), folder]);
}

/**
 * Saves a folder from its dialog: `name` holds exactly the picked bots and groups. Editing one (`prev`), what was in
 * it and isn't picked any more comes out, and a new name moves everything in it. The name joins the kept folders —
 * unpicking everything leaves the folder empty in the roster, it does not delete it (its menu's Remove does).
 */
export async function saveFolder(prev: string | undefined, name: string, botIds: ReadonlySet<string>, groupIds: ReadonlySet<string>): Promise<void> {
  const { bots, groups } = getState();
  const want = (id: string, now: string, picked: ReadonlySet<string>): string => (picked.has(id) ? name : prev !== undefined && now === prev ? '' : now);
  await Promise.all([
    ...bots.map((b) => setBotFolder(b, want(b.id, b.folder ?? '', botIds))),
    ...groups.map((g) => setGroupFolder(g, want(g.id, g.folder ?? '', groupIds))),
  ]);
  await persistFolderNames([...new Set([...keptFolderNames().filter((n) => n !== prev), name])]);
}

/** Deletes a folder by hand: its bots and groups go back to the roster, and its kept name goes with it. */
export async function removeFolder(name: string): Promise<void> {
  const { bots, groups } = getState();
  await Promise.all([
    ...bots.filter((b) => b.folder === name).map((b) => setBotFolder(b, '')),
    ...groups.filter((g) => g.folder === name).map((g) => setGroupFolder(g, '')),
  ]);
  await persistFolderNames(keptFolderNames().filter((n) => n !== name));
}

const CLOSED_KEY = 'appubot.closedFolders';

/** the folders folded away in this window, kept across restarts */
export function loadClosedFolders(): ReadonlySet<string> {
  try {
    const v = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveClosedFolders(closed: ReadonlySet<string>): void {
  try { localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed])); } catch { /* full or off: folding just isn't kept */ }
}
