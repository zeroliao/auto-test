import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"script","ref":{"ref":"scripts/fixed/prepare-customer.ts","args":{"baseURL":"http://127.0.0.1:4174","name":"Matrix customer","email":"matrix@example.test"},"saveAs":"customer"}},{"type":"action","action":{"op":"navigate","url":"http://127.0.0.1:4174/customers?namespace=06962d8d-2834-4cbb-80ef-504b51d33196-50323bfa-320f-4e32-a065-843dea094b74"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"label","value":"Name","exact":true}},"value":"Matrix customer"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"label","value":"Email","exact":true}},"value":"matrix@example.test"}},{"type":"action","action":{"op":"click","target":{"element":{"by":"role","role":"button","name":"Create customer","exact":true}}}},{"type":"action","action":{"op":"assert","assertion":{"kind":"text","text":"Customer created","state":"visible","target":{"element":{"by":"css","value":"#status"}}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
