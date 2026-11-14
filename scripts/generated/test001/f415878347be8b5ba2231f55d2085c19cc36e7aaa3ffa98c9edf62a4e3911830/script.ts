import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type='email']"}},"value":"zero451@aliyun.com","clear":true}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type='password']"}},"value":"zero451","clear":true}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"button[type='submit']"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"a[href*='token'], a[href*='tokens'], a[href*='key']"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"创建密钥"}}}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"[role='dialog'] input[type='text']"}},"value":"test007","clear":true}},{"type":"action","action":{"op":"click","target":{"element":{"by":"text","value":"OpenAI"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"[role='dialog'] button[aria-label='分组']"}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
