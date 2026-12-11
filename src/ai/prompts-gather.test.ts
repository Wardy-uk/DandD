// The DM must not narrate things changing hands (11 Dec 2026): wood gathered
// and handed to a smith in the story, with nothing happening in the game.
// These pin the prompt lines and the tool schemas that make it real.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DM_SYSTEM_FULL, DM_TOOLS } from './prompts.ts';

const EM_DASH = '—';

function tool(name: string) {
  const t = DM_TOOLS.find((x) => x.name === name);
  assert.ok(t, `tool ${name}`);
  return t as unknown as { name: string; description: string; strict?: boolean; input_schema: { required: string[]; properties: Record<string, { enum?: string[] }>; additionalProperties: boolean } };
}

describe('the prompt: nothing changes hands without a tool', () => {
  test('the rule, the tools it names, and truthful refusals', () => {
    assert.match(DM_SYSTEM_FULL, /NOTHING CHANGES HANDS WITHOUT A TOOL/);
    assert.match(DM_SYSTEM_FULL, /Never narrate the adventurer picking up, finding, gathering, receiving or handing over an item, a material, gold or XP, or finishing a job or an arc step, unless a tool result in this turn says it happened\./);
    assert.match(DM_SYSTEM_FULL, /For gathering, use the gather tool\./);
    assert.match(DM_SYSTEM_FULL, /For handing in a job, use talk_effect turn_in_job\./);
    assert.match(DM_SYSTEM_FULL, /For an arc step, use arc_beat\./);
    assert.match(DM_SYSTEM_FULL, /If the tool refuses, the thing did not happen: narrate the refusal truthfully in the world's terms/);
    assert.match(DM_SYSTEM_FULL, /never pretend one is done/);
  });

  test('gather and turn_in_job are described in the tool list', () => {
    assert.match(DM_SYSTEM_FULL, /^- gather: /m);
    assert.match(DM_SYSTEM_FULL, /turn_in_job \(the adventurer hands a job they have taken to someone beside them or within earshot/);
  });

  test('no em dash anywhere in the system prompt or the tool descriptions', () => {
    assert.ok(!DM_SYSTEM_FULL.includes(EM_DASH));
    for (const t of DM_TOOLS) assert.ok(!JSON.stringify(t).includes(EM_DASH), t.name);
  });
});

describe('the tool schemas', () => {
  test('gather: strict, takes nothing (the engine decides from where the adventurer stands)', () => {
    const g = tool('gather');
    assert.equal(g.strict, true);
    assert.deepEqual(g.input_schema.required, []);
    assert.deepEqual(g.input_schema.properties, {});
    assert.equal(g.input_schema.additionalProperties, false);
  });

  test('talk_effect: turn_in_job is a kind, and taken_job_id is a required, nullable integer', () => {
    const t = tool('talk_effect');
    assert.ok(t.input_schema.properties.kind.enum?.includes('turn_in_job'));
    assert.ok(t.input_schema.properties.kind.enum?.includes('give_job'), 'positive control: the existing kinds stay');
    assert.ok(t.input_schema.required.includes('taken_job_id'));
    assert.ok('taken_job_id' in t.input_schema.properties);
    assert.deepEqual(t.input_schema.properties.taken_job_id, tool('talk_effect').input_schema.properties.npc_id, 'the same nullable integer shape as npc_id');
    assert.match(t.description, /turn_in_job needs npc_id .* and taken_job_id/);
  });
});
