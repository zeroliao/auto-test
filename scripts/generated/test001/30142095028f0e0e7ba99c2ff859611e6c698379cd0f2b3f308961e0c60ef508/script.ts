import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=email]"}},"value":"zero451@aliyun.com"}},{"type":"ai","instruction":"Repeat the recorded type operation for page d3cb2564-dcea-4a89-87a7-305147856287.\nRecorded operation diagnostic: type on page d3cb2564-dcea-4a89-87a7-305147856287: secret input has no safe variable reference","reason":"secret input has no safe variable reference"},{"type":"action","action":{"op":"click","target":{"element":{"by":"role","role":"button","name":"登录"}}}},{"type":"action","action":{"op":"wait","target":{"frames":[],"element":{"by":"text","value":"使用记录"}},"state":"visible"}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"使用记录"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"role","role":"link","name":"使用记录"}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
