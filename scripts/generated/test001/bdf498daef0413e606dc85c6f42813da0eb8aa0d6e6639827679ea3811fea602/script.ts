import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=email]"}},"value":"zero451@aliyun.com"}},{"type":"ai","instruction":"Repeat the recorded type operation for page fc183c3d-1784-46b1-9a31-f08a832c0af8.\nRecorded operation diagnostic: type on page fc183c3d-1784-46b1-9a31-f08a832c0af8: secret input has no safe variable reference","reason":"secret input has no safe variable reference"},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"button[type=submit]"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"Usage","exact":true}}}},{"type":"action","action":{"op":"assert","assertion":{"kind":"url","matches":".*/usage.*"}}},{"type":"action","action":{"op":"assert","assertion":{"kind":"text","text":"Usage Records","state":"visible"}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
