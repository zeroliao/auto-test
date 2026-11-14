import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=email]"}},"value":"zero451@aliyun.com"}},{"type":"ai","instruction":"Repeat the recorded type operation for page 1c42f1cc-9e36-4ba2-8212-5be77ece502e.\nRecorded operation diagnostic: type on page 1c42f1cc-9e36-4ba2-8212-5be77ece502e: secret input has no safe variable reference","reason":"secret input has no safe variable reference"},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"登录","exact":true}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"使用记录","exact":true}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"近24小时"}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
