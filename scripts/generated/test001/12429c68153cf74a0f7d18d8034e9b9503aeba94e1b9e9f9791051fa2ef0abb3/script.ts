import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"action","action":{"op":"navigate","url":"https://api.xtokenmirror.com/login"}},{"type":"action","action":{"op":"type","target":{"element":{"by":"css","value":"input[type=email]"}},"value":"zero451@aliyun.com"}},{"type":"ai","instruction":"Repeat the recorded type operation for page 2e828b50-8d51-4888-ad85-c81d71a7ca75.\nRecorded operation diagnostic: type on page 2e828b50-8d51-4888-ad85-c81d71a7ca75: secret input has no safe variable reference","reason":"secret input has no safe variable reference"},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"form button[type=submit]:not([style*='display: none'])"}}}},{"type":"action","action":{"op":"wait","target":{"element":{"by":"text","value":"API 密钥"}},"state":"visible"}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"aside a[href*='key'], nav a[href*='key']"}}}},{"type":"action","action":{"op":"click","target":{"element":{"by":"css","value":"button:has-text('创建密钥')"}}}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
