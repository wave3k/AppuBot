/**
 * A call that finds none of AppuBot's tools, in each agent's words (2026-12-12): the turn restarts the agent and
 * finishes with its tools; a tool of the agent's own that is missing, or AppuBot merely named, is no such thing.
 */
import { describe, expect, it } from 'vitest';
import { MISSING_BRIDGE } from './chat';

describe('missing AppuBot tools', () => {
  it('reads each agent’s words for it', () => {
    for (const said of [
      'No tool named "appubot_apps_search" is currently available. Please use a tool from the available tool list.',
      'Error: No such tool available: mcp__appubot__send_file',
      'unsupported call: appubot.send_file',
      'Unknown tool: mcp__appubot__remember',
      'MCP server "appubot" is not connected',
      'appubot_send_file is not available',
    ]) expect(MISSING_BRIDGE.test(said), said).toBe(true);
    for (const said of ['No tool named "bash" is currently available', 'I opened the appubot folder', 'Error: rate limited']) expect(MISSING_BRIDGE.test(said), said).toBe(false);
  });
});
