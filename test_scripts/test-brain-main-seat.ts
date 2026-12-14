// startBrain from end to end with a fake channel and a fake SDK: what reaches the SDK and
// what reaches the log, on each backend.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChannelMessage } from '../bridge/src/channels/channel.js';
import type { Logger } from '../src/logger/logger.js';
import { answer, scriptedQuery } from './brainFakes.js';

const fake = vi.hoisted(() => ({
  query: undefined as unknown,
  onText: undefined as ((m: ChannelMessage) => void) | undefined,
  sent: [] as string[],
}));

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (args: unknown) => (fake.query as (a: unknown) => unknown)(args),
  getSessionInfo: async () => undefined,
  deleteSession: async () => undefined,
}));

vi.mock('../bridge/src/channels/botApiChannel.js', () => ({
  BotApiChannel: class {
    onText(h: (m: ChannelMessage) => void): void {
      fake.onText = h;
    }
    onVoice(): void {}
    onOtherMessage(): void {}
    onCallback(): void {}
    onStop(): void {}
    async start(): Promise<void> {}
    async setCommands(): Promise<void> {}
    async sendDraft(): Promise<void> {}
    async sendRich(_chat: string, _html: string, plain: string): Promise<number> {
      return fake.sent.push(plain);
    }
    async sendPlain(_chat: string, text: string): Promise<number> {
      return fake.sent.push(text);
    }
  },
}));

const { startBrain } = await import('../bridge/src/brain/brainMain.js');

const SEAT_VALUE = 'invented-seat-value-0123456789';
let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'brain-seat-'));
  await fs.writeFile(join(dir, 'persona.md'), 'A test persona.');
  await fs.writeFile(join(dir, 'mcp'), 'm'.repeat(64));
  await fs.writeFile(join(dir, 'seat'), `${SEAT_VALUE}\n`);
  fake.sent = [];
  // startBrain's signal handlers would outlive the test.
  vi.spyOn(process, 'on').mockReturnValue(process);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

/** Starts the bot, asks one question, and returns the SDK options and every log line. */
async function askOnce(over: Record<string, string>) {
  const lines: string[] = [];
  const write = (obj: unknown, text: unknown): void => {
    lines.push(JSON.stringify([obj, text]));
  };
  const logger = { info: write, warn: write, error: write } as unknown as Logger;
  const q = scriptedQuery(answer('Here it is.', 'id-1'));
  fake.query = q.fn;
  await startBrain({
    logger,
    voiceCfg: {
      projectId: 'p',
      keyFilename: '/nonexistent/key.json',
      voiceConfig: { 'el-GR': 'v', 'en-US': 'v' },
      maxAudioSeconds: 60,
      rejectInboundAboveSeconds: 300,
      keepAudioFiles: false,
    },
    env: {
      CLAUDE_CONFIG_DIR: join(dir, 'claude'),
      TELEGRAM_BRIDGE_STATE_PATH: join(dir, 'state', 'subjects.json'),
      TELEGRAM_BRIDGE_SYSTEM_PROMPT_FILE: join(dir, 'persona.md'),
      BRIDGE_BRAIN_MCP_URL: 'http://127.0.0.1:8765/mcp',
      BRAIN_MCP_TOKEN_FILE: join(dir, 'mcp'),
      BRIDGE_NEWS_MCP_COMMAND: '/opt/news/run_mcp.sh',
      TELEGRAM_BOT_TOKEN: '123:test',
      TELEGRAM_BRIDGE_ALLOWED_SENDER_IDS: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLOUD_ML_REGION: 'eu',
      ANTHROPIC_MODEL: 'vertex-model',
      ...over,
    },
  });
  fake.onText?.({ channel: 't', chatId: '1', senderId: '1', chatType: 'private', text: 'q' });
  await vi.waitFor(() => expect(lines.some((l) => l.includes('"answered"'))).toBe(true));
  return { options: q.calls[0]?.options, lines };
}

describe('startBrain on each backend', () => {
  it('on Vertex, hands the SDK the routing it was given and logs no backend', async () => {
    const { options, lines } = await askOnce({});
    expect(options?.env).toMatchObject({
      CLAUDE_CODE_USE_VERTEX: '1',
      CLOUD_ML_REGION: 'eu',
      ANTHROPIC_MODEL: 'vertex-model',
    });
    expect(options?.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN');
    expect(lines.join('\n')).not.toContain('backend');
  });

  it('on the seat, hands the SDK the token without Vertex, names the backend and never logs the token', async () => {
    const { options, lines } = await askOnce({
      BRAIN_LLM_BACKEND: 'seat',
      BRAIN_SEAT_TOKEN_FILE: join(dir, 'seat'),
    });
    expect(options?.env).toMatchObject({
      CLAUDE_CODE_OAUTH_TOKEN: SEAT_VALUE,
      ANTHROPIC_MODEL: 'claude-sonnet-5-5',
    });
    expect(options?.env).not.toHaveProperty('CLAUDE_CODE_USE_VERTEX');
    expect(options?.env).not.toHaveProperty('CLOUD_ML_REGION');
    const listening = lines.find((l) => l.includes('brain bot listening'));
    expect(listening).toContain('"backend":"seat"');
    expect(listening).toContain('"model":"claude-sonnet-5-5"');
    expect([...lines, ...fake.sent].join('\n')).not.toContain(SEAT_VALUE);
  });
});
