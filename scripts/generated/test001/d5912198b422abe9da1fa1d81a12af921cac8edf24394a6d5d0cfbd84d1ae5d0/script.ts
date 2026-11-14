import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=email]"}},"value":"zero451@aliyun.com"}},{"type":"ai","instruction":"Repeat the recorded type operation for page 5fb5dfad-1064-49c0-b4af-d21a62d2fa72.\nRecorded operation diagnostic: type on page 5fb5dfad-1064-49c0-b4af-d21a62d2fa72: secret input has no safe variable reference","reason":"secret input has no safe variable reference"},{"type":"action","action":{"op":"click","target":{"element":{"by":"role","role":"button","name":"登录"}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
