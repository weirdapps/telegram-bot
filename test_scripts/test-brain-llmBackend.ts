import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { llmEnv, onSeat, seatTokenFile } from '../bridge/src/brain/llmBackend.js';
import {
  BrainProfileError,
  buildBrainOptions,
  loadBrainProfile,
} from '../bridge/src/brain/profile.js';

const SEAT_VALUE = 'invented-seat-value-0123456789';

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'brain-llm-'));
  file = join(dir, 'seat');
  await fs.writeFile(file, `${SEAT_VALUE}\n`, { mode: 0o600 });
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

/** What the unit exports today, plus every other way to route a call somewhere else. */
const ROUTED: Record<string, string> = {
  CLAUDE_CODE_USE_VERTEX: '1',
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_FOUNDRY: '1',
  CLAUDE_CODE_USE_MANTLE: '1',
  CLAUDE_CODE_USE_GATEWAY: '1',
  CLAUDE_CODE_USE_ANTHROPIC_AWS: '1',
  CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: '1',
  CLOUD_ML_REGION: 'eu',
  VERTEX_REGION_CLAUDE_4_6_OPUS: 'europe-west1',
  GOOGLE_APPLICATION_CREDENTIALS: '/k.json',
  ANTHROPIC_VERTEX_PROJECT_ID: 'p',
  ANTHROPIC_VERTEX_BASE_URL: 'https://vertex.invalid',
  ANTHROPIC_BASE_URL: 'https://proxy.invalid',
  ANTHROPIC_AUTH_TOKEN: 'other-bearer',
  ANTHROPIC_API_KEY: 'other-key',
  ANTHROPIC_CUSTOM_HEADERS: 'x-route: elsewhere',
  ANTHROPIC_MODEL: 'claude-opus-5-5[1m]',
  ANTHROPIC_SMALL_FAST_MODEL: 'vertex-small',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: 'vertex-haiku',
  CLAUDE_CODE_SUBAGENT_MODEL: 'vertex-sub',
  CLAUDE_CODE_OAUTH_TOKEN: 'stale-login',
};

function seatEnv(over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return { BRAIN_LLM_BACKEND: 'seat', BRAIN_SEAT_TOKEN_FILE: file, ...over };
}

describe('onSeat', () => {
  it.each([undefined, '', 'vertex', 'api', 'seats'])('is false for %j', (value) => {
    expect(onSeat({ BRAIN_LLM_BACKEND: value })).toBe(false);
  });

  it.each(['seat', ' Seat '])('is true for %j', (value) => {
    expect(onSeat({ BRAIN_LLM_BACKEND: value })).toBe(true);
  });
});

describe('llmEnv on Vertex', () => {
  it.each([undefined, '', 'vertex', 'typo'])(
    'returns the very env it was given, untouched, for %j',
    (value) => {
      // The token file is absent: the default backend must not even look for it.
      const env = {
        ...ROUTED,
        BRAIN_LLM_BACKEND: value,
        BRAIN_SEAT_TOKEN_FILE: join(dir, 'absent'),
      };
      const before = { ...env };
      expect(llmEnv(env)).toBe(env);
      expect(env).toStrictEqual(before);
    },
  );
});

describe('llmEnv on the seat', () => {
  it('takes out every routing variable, puts the token and the model in, and keeps the rest', () => {
    const env = seatEnv({ ...ROUTED, PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/c' });
    const before = { ...env };
    expect(llmEnv(env)).toStrictEqual({
      BRAIN_LLM_BACKEND: 'seat',
      BRAIN_SEAT_TOKEN_FILE: file,
      PATH: '/bin',
      HOME: '/h',
      CLAUDE_CONFIG_DIR: '/c',
      CLAUDE_CODE_OAUTH_TOKEN: SEAT_VALUE,
      ANTHROPIC_MODEL: 'claude-sonnet-5-5',
    });
    expect(env).toStrictEqual(before);
  });

  it('keeps variables that only look like routing', () => {
    const out = llmEnv(
      seatEnv({
        VERTEX_REGION_EMBED: 'eu',
        GOOGLE_CLOUD_PROJECT: 'p',
        CLAUDE_CODE_USE_CCR_V2: '0',
      }),
    );
    expect(out).toMatchObject({
      VERTEX_REGION_EMBED: 'eu',
      GOOGLE_CLOUD_PROJECT: 'p',
      CLAUDE_CODE_USE_CCR_V2: '0',
    });
  });

  it('takes the model from BRAIN_SEAT_MODEL', () => {
    expect(llmEnv(seatEnv({ BRAIN_SEAT_MODEL: ' other-model ' })).ANTHROPIC_MODEL).toBe(
      'other-model',
    );
    expect(llmEnv(seatEnv({ BRAIN_SEAT_MODEL: ' ' })).ANTHROPIC_MODEL).toBe('claude-sonnet-5-5');
  });

  it('looks in ~/.config/anthropic/team-seat-token by default and expands a leading ~/', () => {
    expect(seatTokenFile({})).toBe(join(homedir(), '.config/anthropic/team-seat-token'));
    expect(seatTokenFile({ BRAIN_SEAT_TOKEN_FILE: '~/x/seat' })).toBe(join(homedir(), 'x/seat'));
    expect(seatTokenFile({ BRAIN_SEAT_TOKEN_FILE: '/abs/seat' })).toBe('/abs/seat');
  });

  it.each<[string, () => Promise<void>]>([
    ['missing', () => fs.rm(file)],
    ['empty', () => fs.writeFile(file, ' \n')],
    ['unreadable', () => fs.rm(file).then(() => fs.mkdir(file))],
    ['more than one line', () => fs.writeFile(file, `${SEAT_VALUE}\nsecond-line\n`)],
  ])(
    'refuses a token file that is %s, naming the file and never its content',
    async (_l, spoil) => {
      await spoil();
      let caught: unknown;
      try {
        llmEnv(seatEnv(ROUTED));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BrainProfileError);
      expect((caught as BrainProfileError).variable).toBe('BRAIN_SEAT_TOKEN_FILE');
      expect((caught as BrainProfileError).message).toContain(file);
      expect((caught as BrainProfileError).message).not.toContain(SEAT_VALUE);
    },
  );

  it('gives a brain turn the seat env and model, with the token in the child env alone', async () => {
    await fs.writeFile(join(dir, 'mcp'), 'm'.repeat(64));
    await fs.writeFile(join(dir, 'persona.md'), 'A test persona.');
    const env = llmEnv(
      seatEnv({
        ...ROUTED,
        CLAUDE_CONFIG_DIR: dir,
        TELEGRAM_BRIDGE_STATE_PATH: join(dir, 's.json'),
        TELEGRAM_BRIDGE_SYSTEM_PROMPT_FILE: join(dir, 'persona.md'),
        BRIDGE_BRAIN_MCP_URL: 'http://127.0.0.1:8765/mcp',
        BRAIN_MCP_TOKEN_FILE: join(dir, 'mcp'),
        BRIDGE_NEWS_MCP_COMMAND: '/opt/news/run_mcp.sh',
      }),
    );
    const profile = loadBrainProfile(env);
    expect(profile.model).toBe('claude-sonnet-5-5');
    const { env: child, ...rest } = buildBrainOptions(profile, {}, new AbortController(), env);
    expect(child?.CLAUDE_CODE_OAUTH_TOKEN).toBe(SEAT_VALUE);
    expect(child?.ANTHROPIC_MODEL).toBe('claude-sonnet-5-5');
    for (const name of Object.keys(ROUTED)) {
      if (name === 'CLAUDE_CODE_OAUTH_TOKEN' || name === 'ANTHROPIC_MODEL') continue;
      expect(child).not.toHaveProperty(name);
    }
    // Options other than env reach the CLI's command line, which is world-readable.
    expect(JSON.stringify(rest)).not.toContain(SEAT_VALUE);
    expect(JSON.stringify(profile)).not.toContain(SEAT_VALUE);
  });
});
