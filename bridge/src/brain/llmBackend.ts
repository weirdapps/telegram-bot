// bridge/src/brain/llmBackend.ts
//
// Which service answers the brain's model calls. BRAIN_LLM_BACKEND=seat moves them to a
// Claude subscription, with a token made by `claude setup-token`; unset, or any other
// value, leaves them on Vertex exactly as they were.
//
// The switch rebuilds the environment instead of adding to it: a host set up for Vertex
// exports CLAUDE_CODE_USE_VERTEX, and while a provider variable, an API key or another
// base URL is present it outranks the subscription token and the call silently goes there.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { BrainProfileError, readNeeded } from './profile.js';

const DEFAULT_TOKEN_FILE = '~/.config/anthropic/team-seat-token';
const DEFAULT_MODEL = 'claude-sonnet-5-5';

const ROUTING_VARS: ReadonlySet<string> = new Set([
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_GATEWAY',
  'CLAUDE_CODE_USE_ANTHROPIC_AWS',
  'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
  'CLAUDE_CODE_SUBAGENT_MODEL',
  'CLOUD_ML_REGION',
  'GOOGLE_APPLICATION_CREDENTIALS',
]);
// Every ANTHROPIC_ variable is a key, an address, a header or a model id chosen for the
// other service; CLAUDE_CODE_OAUTH_ covers the other ways to hand the CLI a login.
const ROUTING_PREFIXES = ['ANTHROPIC_', 'CLAUDE_CODE_OAUTH_', 'VERTEX_REGION_CLAUDE_'];

export function onSeat(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BRAIN_LLM_BACKEND?.trim().toLowerCase() === 'seat';
}

export function seatTokenFile(env: NodeJS.ProcessEnv): string {
  const path = env.BRAIN_SEAT_TOKEN_FILE?.trim() || DEFAULT_TOKEN_FILE;
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
}

/**
 * The environment the brain runs its turns with: `env` itself on Vertex; on the seat, a copy
 * without the routing, plus the token and the seat's model. Throws when the token file cannot
 * be used: falling back to Vertex would hide it.
 */
export function llmEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!onSeat(env)) return env;
  const file = seatTokenFile(env);
  const token = readNeeded(file, 'BRAIN_SEAT_TOKEN_FILE', 'the seat token');
  // Caught here because an HTTP error about a malformed header could quote the value.
  if (/\s/.test(token)) {
    throw new BrainProfileError(
      `the seat token at ${file} must be a single line without spaces`,
      'BRAIN_SEAT_TOKEN_FILE',
    );
  }
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (ROUTING_VARS.has(name) || ROUTING_PREFIXES.some((p) => name.startsWith(p))) continue;
    out[name] = value;
  }
  out.CLAUDE_CODE_OAUTH_TOKEN = token;
  out.ANTHROPIC_MODEL = env.BRAIN_SEAT_MODEL?.trim() || DEFAULT_MODEL;
  return out;
}
