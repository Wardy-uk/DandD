import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from './config.ts';

const GOOD_TOKEN = 'k'.repeat(32);
const GOOD_PROD = {
  NODE_ENV: 'production',
  QUEST_PUBLIC_URL: 'https://pi-apps.tailecb90f.ts.net/quest',
  QUEST_ADMIN_TOKEN: GOOD_TOKEN,
};

test('development defaults: ports 3002/3012, ./data/quest.db, admin disabled without a token', () => {
  const c = loadConfig({});
  assert.equal(c.production, false);
  assert.equal(c.port, 3002);
  assert.equal(c.adminPort, 3012);
  assert.equal(c.dbPath, './data/quest.db');
  assert.equal(c.adminToken, '');
  assert.equal(c.adminHost, '');
  assert.match(c.version, /^\d+\.\d+\.\d+/);
});

test('production with everything set starts', () => {
  const c = loadConfig({ ...GOOD_PROD, PORT: '4000', QUEST_ADMIN_PORT: '4010', QUEST_DB_PATH: '/x/q.db' });
  assert.equal(c.production, true);
  assert.equal(c.port, 4000);
  assert.equal(c.adminPort, 4010);
  assert.equal(c.dbPath, '/x/q.db');
  assert.equal(c.publicUrl, GOOD_PROD.QUEST_PUBLIC_URL);
  assert.equal(c.adminToken, GOOD_TOKEN);
  assert.equal(loadConfig({ ...GOOD_PROD, QUEST_ADMIN_HOST: '100.83.97.46' }).adminHost, '100.83.97.46');
  assert.throws(() => loadConfig({ ...GOOD_PROD, QUEST_ADMIN_HOST: '1.2.3.4; rm' }), /QUEST_ADMIN_HOST/);
});

test('production refuses to start without the public URL or admin token, naming them', () => {
  assert.doesNotThrow(() => loadConfig(GOOD_PROD));
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), (err: unknown) => {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /QUEST_PUBLIC_URL is required/);
    assert.match(err.message, /QUEST_ADMIN_TOKEN is required/);
    return true;
  });
});

test('production refuses a weak admin token (31 chars) but not 32, and never echoes it', () => {
  const weak = 'secret-value-'.padEnd(31, 'z');
  assert.throws(() => loadConfig({ ...GOOD_PROD, QUEST_ADMIN_TOKEN: weak }), (err: unknown) => {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /at least 32 characters/);
    assert.ok(!err.message.includes(weak));
    return true;
  });
  assert.equal(loadConfig({ ...GOOD_PROD, QUEST_ADMIN_TOKEN: 'z'.repeat(32) }).adminToken.length, 32);
});

test('bad values are refused: trailing slash, non-URL, junk ports, equal ports', () => {
  assert.throws(() => loadConfig({ ...GOOD_PROD, QUEST_PUBLIC_URL: 'https://x.test/quest/' }), /must not end with a slash/);
  assert.throws(() => loadConfig({ ...GOOD_PROD, QUEST_PUBLIC_URL: 'not a url' }), /absolute http\(s\) URL/);
  assert.throws(() => loadConfig({ ...GOOD_PROD, QUEST_PUBLIC_URL: 'ftp://x.test/quest' }), /absolute http\(s\) URL/);
  assert.throws(() => loadConfig({ PORT: '3002x' }), /PORT must be a port number/);
  assert.throws(() => loadConfig({ PORT: '70000' }), /PORT must be a port number/);
  assert.throws(() => loadConfig({ PORT: '3012' }), /must differ/);
  assert.equal(loadConfig({ PORT: '3003' }).port, 3003);
});

test('unrelated v1 keys in the environment are ignored', () => {
  const c = loadConfig({ ...GOOD_PROD, JWT_SECRET: 'x', ANTHROPIC_API_KEY: 'y', FRONTEND_URL: 'z', DND_VAULT_PATH: 'w' });
  assert.equal(c.production, true);
  assert.ok(!JSON.stringify(c).includes('ANTHROPIC'));
});

test('phase 4a: the planner tier defaults to Opus 5.5 at low effort; the env may set it; junk is refused by name', () => {
  const c = loadConfig({});
  assert.equal(c.ai.plannerModel, 'claude-opus-5-5');
  assert.equal(c.ai.plannerEffort, 'low');
  const set = loadConfig({ QUEST_AI_PLANNER_MODEL: 'claude-sonnet-5-5', QUEST_AI_PLANNER_EFFORT: 'medium' });
  assert.equal(set.ai.plannerModel, 'claude-sonnet-5-5');
  assert.equal(set.ai.plannerEffort, 'medium');
  assert.throws(() => loadConfig({ QUEST_AI_PLANNER_MODEL: 'gpt-5' }), /QUEST_AI_PLANNER_MODEL must be one of/);
  assert.throws(() => loadConfig({ QUEST_AI_PLANNER_EFFORT: 'max' }), /QUEST_AI_PLANNER_EFFORT must be one of/);
});
