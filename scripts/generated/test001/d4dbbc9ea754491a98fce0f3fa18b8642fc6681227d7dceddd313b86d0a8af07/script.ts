import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=\"email\"]"}},"value":"zero451@aliyun.com"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=\"password\"]"}},"value":"zero451"}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"button[type=\"submit\"]"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"role","role":"link","name":"API 密钥"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"创建密钥"}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
