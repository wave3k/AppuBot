import { z } from 'zod';
import { Id, Timestamp } from './entities';

/**
 * Reaching the bots from outside the app (Settings › API), served by the computer's own gateway under `API_PATH`:
 *
 *  - **A bot's key** (`api.createKey`): any script on this computer sends that bot a message and gets the reply, as one
 *    answer or streamed (`text/event-stream`). One key per bot; none until the person makes one, and `api.revokeKey`
 *    ends it. The key is shown once; the computer keeps its hash.
 *  - **MCP** (`api.set {mcp}`): an MCP client (Claude Desktop, Cursor, Codex) starts the app's own binary as a stdio MCP
 *    server (`mcpConfig`), which reads an every-bot key from a file in the app's data folder (0600) that exists only
 *    while this is on. It lists bots, sends work, waits for replies, reads chats, stops a turn and switches a model:
 *    it never answers an approval or deletes anything.
 *
 * Keys count only from this computer, unless `tailscale` is on: then from the person's devices on Tailscale too.
 * The computer's own window only (`checkRole`).
 */

/** where the gateway serves it */
export const API_PATH = '/api/v1';
/** what a bot's key starts with, and the MCP mode's */
export const BOT_KEY_PREFIX = 'abk_';
export const MCP_KEY_PREFIX = 'abm_';
/** the longest a request waits for a reply, in seconds, and the wait when it names none */
export const API_WAIT_MAX_S = 3600;
export const API_WAIT_DEFAULT_S = 600;
/** the longest message it takes */
export const API_TEXT_MAX = 100_000;

/** A bot's key as Settings lists it: its last characters, never the key */
export const ApiKeySchema = z.object({ botId: Id, hint: z.string(), createdAt: Timestamp, lastUsedAt: Timestamp.optional() });
export type ApiKey = z.infer<typeof ApiKeySchema>;

export const ApiStatusSchema = z.object({
  keys: z.array(ApiKeySchema),
  /** the MCP mode's key is there to read */
  mcp: z.boolean(),
  /** keys count from Tailscale too, not this computer alone */
  tailscale: z.boolean(),
  /** where scripts on this computer reach it (`http://127.0.0.1:<port>/api/v1`) */
  url: z.string(),
  /** while `tailscale` is on: where the person's other devices reach it over Tailscale (a self-hosted server's way in) */
  tailscaleUrl: z.string().optional(),
  /** what an MCP client is given to start the server, as JSON (`mcpServers`) */
  mcpConfig: z.string().optional(),
});
export type ApiStatus = z.infer<typeof ApiStatusSchema>;

/** A new key, shown once, and the page as it is now */
export const ApiKeyGrantSchema = z.object({ key: z.string(), status: ApiStatusSchema });
export type ApiKeyGrant = z.infer<typeof ApiKeyGrantSchema>;
