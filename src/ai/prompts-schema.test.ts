// 12 Dec 2026: phase 5b went live with every DM call failing (HTTP 400). The
// API compiles strict tool schemas together and allows at most 16 parameters
// with a union type (anyOf, or a type array such as a nullable) across ALL
// strict tools; record_fact and note_knowledge took the DM tools to 27. The
// fake AI in the tests never compiles schemas, so this pins the limit here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DM_TOOLS } from './prompts.ts';

export const STRICT_UNION_LIMIT = 16;

/** Parameters (at any depth) whose schema is a union: anyOf, oneOf or a type array. */
function unions(schema: unknown): number {
  if (!schema || typeof schema !== 'object') return 0;
  const s = schema as Record<string, unknown>;
  let n = 0;
  const props = (s.properties ?? {}) as Record<string, unknown>;
  for (const p of Object.values(props)) {
    const q = (p ?? {}) as Record<string, unknown>;
    if (Array.isArray(q.anyOf) || Array.isArray(q.oneOf) || Array.isArray(q.type)) n++;
    n += unions(q);
    for (const branch of [...((q.anyOf as unknown[]) ?? []), ...((q.oneOf as unknown[]) ?? [])]) n += unions(branch);
    if (q.items) n += unions(q.items);
  }
  return n;
}

test('the strict DM tools stay within the API limit on union-typed parameters', () => {
  const strict = DM_TOOLS.filter((t) => (t as { strict?: boolean }).strict === true);
  const total = strict.reduce((sum, t) => sum + unions((t as { input_schema: unknown }).input_schema), 0);
  assert.ok(total <= STRICT_UNION_LIMIT, `strict DM tools have ${total} union-typed parameters; the API allows ${STRICT_UNION_LIMIT}`);
});
