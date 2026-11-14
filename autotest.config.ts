export default {
  root: '.',
  baseURL: process.env.AUTOTEST_BASE_URL ?? 'http://127.0.0.1:4174',
  cases: ['cases/**/*.yaml'],
  groups: ['groups/**/*.yaml'],
  inputProfiles: {
    test002: { secrets: { password: { local: 'test002_password' } } },
  },
  maxGroups: 2, // Maximum groups executing concurrently while keeping browser resource use manageable.
  maxCases: 4, // Maximum cases executing concurrently across groups to provide useful parallelism.
  timeouts: {
    operation: 60_000, // Maximum wait for a browser action or navigation, allowing slow pages and remote environments to settle.
    case: 600_000, // Maximum wall-clock time for one case, allowing configured agent turns and cleanup to complete.
    model: 180_000, // Maximum time for each model request, accommodating slower hosted models and longer decisions.
    assertion: 30_000, // Maximum wait for deterministic page assertions on slower applications.
    handoff: 600_000, // Maximum wait for a human to complete a manual handoff.
    cleanup: 60_000, // Maximum time reserved for case and group cleanup, including remote teardown.
  },
  execution: {
    agent: {
      maxTurns: 60, // Maximum model decision turns for each natural-language or AI step.
      maxOutputTokens: 4096, // Maximum response length for each Agent decision, allowing complete tool plans and arguments.
    },
    model: {
      assertionOutputTokens: 1200, // Maximum response length for semantic assertion reasoning and evidence.
      diagnosisOutputTokens: 1600, // Maximum response length for repair diagnosis and failure analysis.
      retryAttempts: 10, // Total attempts for transient model request failures, including the first request.
      retryInitialDelayMs: 250, // Initial retry delay; later retries use exponential backoff.
    },
    observation: {
      maxElements: 500, // Maximum page controls included in each model observation before truncation.
      maxFrames: 100, // Maximum page frames included in each model observation before truncation.
    },
  },
  models: {
    siliconflow: { adapter: 'compatible', baseURL: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V4.1-Flash', vision: true, tools: true },
  },
  defaultModel: 'siliconflow',
  modelRoutes: { text: 'siliconflow', vision: 'siliconflow' },
};
