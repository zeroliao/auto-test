import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"script","ref":{"ref":"scripts/fixed/login.ts","args":{"baseURL":"http://127.0.0.1:4174","username":"demo","password":"demo-password"}}},{"type":"action","action":{"op":"navigate","url":"http://127.0.0.1:4174/login?namespace=8a477183-6690-4d4d-89ed-066f1ed63e4f-463c6088-5de3-4864-ae3e-8fd1fc14a117"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"label","value":"Username","exact":true}},"value":"demo","blur":true}},{"type":"ai","instruction":"Repeat the recorded type operation for page 1bf1a387-a06c-46a1-ada8-53692b303d73.\nRecorded operation diagnostic: type on page 1bf1a387-a06c-46a1-ada8-53692b303d73: secret input has no safe variable reference","reason":"secret input has no safe variable reference"},{"type":"action","action":{"op":"press","target":{"element":{"by":"label","value":"Password","exact":true}},"key":"Enter"}},{"type":"action","action":{"op":"assert","assertion":{"kind":"text","text":"Welcome, demo","state":"visible"}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
