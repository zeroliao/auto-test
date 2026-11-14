import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=email]"}},"value":"zero451@aliyun.com"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=password]"}},"value":"zero451"}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"登录","exact":true}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"role","role":"link","name":"使用记录"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"button:has-text('近24小时')"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"input[type=date] >> nth=0"}}}},{"type":"action","action":{"op":"press","target":{"element":{"by":"css","value":"input[type=date] >> nth=0"}},"key":"2"}},{"type":"action","action":{"op":"assert","assertion":{"kind":"value","target":{"element":{"by":"css","value":"input[type=date] >> nth=0"}},"equals":"2026-02-01"}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
