import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"script","ref":{"ref":"scripts/fixed/prepare-customer.ts","args":{"baseURL":"http://127.0.0.1:4174","name":"Matrix customer","email":"matrix@example.test"},"saveAs":"customer"}},{"type":"action","action":{"op":"navigate","url":"http://127.0.0.1:4174/customers?namespace=8a477183-6690-4d4d-89ed-066f1ed63e4f-87abe7f0-ba02-4f5c-8c23-70215510e564"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"label","value":"Name","exact":true}},"value":"Matrix customer"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"label","value":"Email","exact":true}},"value":"matrix@example.test"}},{"type":"action","action":{"op":"click","target":{"element":{"by":"role","role":"button","name":"Create customer","exact":true}}}},{"type":"action","action":{"op":"assert","assertion":{"kind":"text","text":"Customer created","state":"visible","target":{"element":{"by":"css","value":"#status"}}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
