import type { CaseContext, ReplayProgramEntry } from 'autotest/runtime';
import { executeReplayProgram } from 'autotest/runtime';
const program = [{"type":"script","ref":{"ref":"scripts/fixed/prepare-customer.ts","args":{"baseURL":"http://127.0.0.1:4174","name":"Matrix customer","email":"matrix@example.test"},"saveAs":"customer"}}] as const satisfies readonly ReplayProgramEntry[];
export default async function replay(ctx: CaseContext) {
  await executeReplayProgram(ctx, program);
  return null;
}
