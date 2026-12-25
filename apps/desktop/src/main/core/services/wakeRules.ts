/**
 * What may be done with nobody there to agree: a proactive wake reads and prepares, it never sends, buys, deletes or
 * changes anything (chat-core `renderProactivePrompt` says so to the bot; this is what holds it). Also what a watch may
 * run. Names are compared word by word, so `listIssues` and `GMAIL_FETCH_EMAILS` read alike.
 */
const words = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[-.\s/:]+/g, '_');

const READS = /(^|_)(FETCH|LIST|GET|SEARCH|FIND|READ|QUERY|RETRIEVE|LOOKUP|VIEW)(_|$)/i;
const CHANGES = /(^|_)(SEND|DELETE|CREATE|UPDATE|REMOVE|POST|PATCH|MOVE|ARCHIVE|TRASH|REPLY|FORWARD|INSERT|ADD|SET|MODIFY|EXECUTE|RUN|PUT|UPLOAD|STAR|MARK|APPROVE|PAY|CANCEL|INVITE|SHARE|REPLACE|CLEAR|WRITE|APPEND|ACCEPT|REJECT|DECLINE|MERGE|CLOSE|RENAME|COPY|DUPLICATE|EDIT|CHANGE|PUBLISH|SUBMIT|CONFIRM|ASSIGN|UNASSIGN|ENABLE|DISABLE|ACTIVATE|DEACTIVATE|START|STOP|TRIGGER|DEPLOY|DISMISS|RESTORE|REVOKE|GRANT|TRANSFER|EMPTY|PURGE|WIPE|RESET|TOGGLE|SUBSCRIBE|UNSUBSCRIBE|FOLLOW|UNFOLLOW|JOIN|LEAVE|BOOK|BUY|PURCHASE|CHARGE|REFUND|IMPORT|SYNC|REGISTER|GRAPHQL|SQL)(_|$)/i;

/** an app tool that only reads: FETCH, LIST, GET, SEARCH… and no word that changes anything */
export const isReadTool = (name: string): boolean => { const w = words(name); return READS.test(w) && !CHANGES.test(w); };

/** an app tool that only prepares a draft, for the person to send */
const isDraftTool = (name: string): boolean => { const w = words(name); return /(^|_)CREATE(_|$)/i.test(w) && /(^|_)DRAFT(_|$)/i.test(w) && !/(^|_)(SEND|PUBLISH|POST|DELETE|SCHEDULE)(_|$)/i.test(w); };

/** a browser step that only looks */
const BROWSER_LOOKS = new Set(['open', 'go', 'snapshot', 'hover', 'scroll', 'wait', 'tabs', 'screenshot', 'downloads']);

const WAKE_ALLOWED = new Set<string>([
  'agent.proactive.quiet', 'agent.proactive.schedule', 'agent.loop.note', 'agent.loop.close', 'agent.watch.add', 'agent.watch.stop',
  'agent.apps.search', 'agent.apps.schemas', 'agent.connectors.tools',
  'agent.bots.list', 'agent.bots.get', 'agent.bots.history', 'agent.groups.list', 'agent.routines.list', 'agent.tasks.list', 'agent.tasks.output',
  'agent.planning', 'agent.library', 'agent.market', 'agent.overview', 'agent.dashboard.list', 'agent.dashboard.set',
  'agent.mac.list', 'agent.mac.find', 'agent.mac.fetch', 'agent.transcribe',
]);

const field = (o: unknown, key: string): unknown => (o && typeof o === 'object' ? (o as Record<string, unknown>)[key] : undefined);

/** Whether a bot's call may run during a proactive wake (beyond what any hidden turn may do). `params` is unparsed. */
export function mayOnWake(method: string, params: unknown): boolean {
  if (WAKE_ALLOWED.has(method)) return true;
  if (method === 'agent.apps.execute') {
    const tools = field(params, 'tools');
    return Array.isArray(tools) && tools.length > 0 && tools.every((t) => { const slug = field(t, 'tool_slug'); return typeof slug === 'string' && (isReadTool(slug) || isDraftTool(slug)); });
  }
  if (method === 'agent.connectors.call') { const name = field(params, 'name'); return typeof name === 'string' && isReadTool(name); }
  if (method === 'browser.act') { const step = field(field(params, 'action'), 'do'); return typeof step === 'string' && BROWSER_LOOKS.has(step); }
  return false;
}
