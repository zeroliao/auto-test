import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"script","ref":{"ref":"scripts/fixed/login.ts","args":{"baseURL":"http://127.0.0.1:4174","username":"demo","password":"demo-password"}}},{"type":"action","action":{"op":"navigate","url":"http://127.0.0.1:4174/login?namespace=0208b38e-7707-4c21-bb43-dad00fb91500-ca551280-882a-41f0-9dff-8984785df54e"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"label","value":"Username","exact":true}},"value":"demo","blur":true}},{"type":"ai","instruction":"Repeat the recorded type operation for page c069db23-9594-4029-8e62-f33b5cfc323d.\nRecorded operation diagnostic: type on page c069db23-9594-4029-8e62-f33b5cfc323d: secret input has no safe variable reference","reason":"secret input has no safe variable reference"},{"type":"action","action":{"op":"press","target":{"element":{"by":"label","value":"Password","exact":true}},"key":"Enter"}},{"type":"action","action":{"op":"assert","assertion":{"kind":"text","text":"Welcome, demo","state":"visible"}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
