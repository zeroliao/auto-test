// 8d14ce9ebda5863f98648e3ff33e091f80204b87
import { expect } from '@playwright/test';
import { assertUniqueVisible, resolveLocator } from '../browser/locators.js';
import { resolveRawLocator } from '../browser/frames.js';
import { runAgent as runControlledAgent } from '../models/agent.js';
import { assertSemantic as runSemanticAssertion } from '../models/semantic.js';
function evidence(expected, observed) {
  return {
    expected,
    observed
  };
}
async function deterministicAssertion(assertion, ctx, timeoutMs) {
  if (assertion.kind === 'semantic') throw new Error('Semantic assertion must use its configured provider');
  let observed = null;
  let matched = false;
  if (assertion.kind === 'url') {
    const pattern = new RegExp(assertion.matches);
    await expect.poll(() => ctx.page.url(), {
      timeout: timeoutMs
    }).toMatch(pattern);
    observed = ctx.page.url();
    matched = true;
    return {
      status: 'passed',
      evidence: evidence(assertion.matches, observed)
    };
  }
  if (assertion.kind === 'text') {
    var _await$locator$textCo;
    const locator = assertion.target ? resolveRawLocator(ctx.page, assertion.target) : ctx.page.getByText(assertion.text);
    await assertUniqueTarget(locator);
    await expect(locator).toHaveText(assertion.text, {
      timeout: timeoutMs
    });
    if (assertion.state === 'visible') await expect(locator).toBeVisible({
      timeout: timeoutMs
    });else await expect(locator).toBeHidden({
      timeout: timeoutMs
    });
    observed = (_await$locator$textCo = await locator.textContent()) !== null && _await$locator$textCo !== void 0 ? _await$locator$textCo : null;
    return {
      status: 'passed',
      evidence: evidence({
        text: assertion.text,
        state: assertion.state
      }, observed)
    };
  }
  const locator = assertion.kind === 'count' || assertion.kind === 'state' && assertion.state === 'hidden' ? resolveRawLocator(ctx.page, assertion.target) : resolveLocator(ctx.page, assertion.target);
  if (assertion.kind === 'state' && assertion.state === 'hidden') await assertUniqueTarget(locator);else if (assertion.kind !== 'count') await assertUniqueVisible(locator);
  if (assertion.kind === 'value') {
    const secret = await locator.evaluate(node => node instanceof HTMLInputElement && node.type === 'password');
    await expect(locator).toHaveValue(assertion.equals, {
      timeout: timeoutMs
    });
    observed = secret ? '[REDACTED]' : await locator.inputValue();
    return {
      status: 'passed',
      evidence: evidence(secret ? '[REDACTED]' : assertion.equals, observed)
    };
  }
  if (assertion.kind === 'count') {
    await expect.poll(() => locator.count(), {
      timeout: timeoutMs
    }).toBe(assertion.equals);
    observed = await locator.count();
    return {
      status: 'passed',
      evidence: evidence(assertion.equals, observed)
    };
  }
  switch (assertion.state) {
    case 'visible':
      await expect(locator).toBeVisible({
        timeout: timeoutMs
      });
      observed = true;
      break;
    case 'hidden':
      await expect(locator).toBeHidden({
        timeout: timeoutMs
      });
      observed = false;
      break;
    case 'enabled':
      await expect(locator).toBeEnabled({
        timeout: timeoutMs
      });
      observed = true;
      break;
    case 'disabled':
      await expect(locator).toBeDisabled({
        timeout: timeoutMs
      });
      observed = false;
      break;
    case 'checked':
      await expect(locator).toBeChecked({
        timeout: timeoutMs
      });
      observed = true;
      break;
  }
  matched = true;
  return {
    status: matched ? 'passed' : 'failed',
    evidence: evidence(assertion.state, observed)
  };
}
async function assertUniqueTarget(locator) {
  const count = await locator.count();
  if (count !== 1) throw new Error(count ? `Target is ambiguous: ${count} matches` : 'Target has no match');
}
export async function runAssertion(assertion, ctx, deps = {}) {
  if (assertion.kind === 'semantic') {
    if (deps.assertSemantic) return deps.assertSemantic(assertion.expected, ctx, assertion.screenshot);
    if (deps.model) return runSemanticAssertion(assertion.expected, ctx, {
      model: deps.model,
      screenshot: assertion.screenshot,
      maxOutputTokens: deps.semanticOutputTokens,
      maxElements: deps.maxObservedElements,
      maxFrames: deps.maxObservedFrames
    });
    return {
      status: 'pending',
      evidence: {
        expected: assertion.expected,
        reason: 'Semantic assertion provider is not configured'
      }
    };
  }
  try {
    var _deps$timeoutMs;
    return await deterministicAssertion(assertion, ctx, (_deps$timeoutMs = deps.timeoutMs) !== null && _deps$timeoutMs !== void 0 ? _deps$timeoutMs : 30000);
  } catch (error) {
    if (ctx.signal.aborted) throw Object.assign(new Error('Case execution was cancelled'), {
      name: 'AbortError',
      cause: error
    });
    if (error instanceof Error && /ambiguous|no visible match|Unsupported ARIA role/.test(error.message)) throw error;
    let expected = assertion.kind === 'text' ? {
      text: assertion.text,
      state: assertion.state
    } : assertion.kind === 'url' ? assertion.matches : assertion.kind === 'value' || assertion.kind === 'count' ? assertion.equals : assertion.state;
    let observed = error instanceof Error ? error.message : 'Assertion did not match';
    try {
      if (assertion.kind === 'url') observed = ctx.page.url();else if (assertion.kind === 'text') {
        var _await$locator$first$;
        const locator = assertion.target ? resolveRawLocator(ctx.page, assertion.target) : ctx.page.getByText(assertion.text);
        observed = (_await$locator$first$ = await locator.first().textContent()) !== null && _await$locator$first$ !== void 0 ? _await$locator$first$ : null;
      } else {
        const locator = assertion.kind === 'count' || assertion.kind === 'state' && assertion.state === 'hidden' ? resolveRawLocator(ctx.page, assertion.target) : resolveLocator(ctx.page, assertion.target);
        if (assertion.kind === 'value') {
          const secret = await locator.evaluate(node => node instanceof HTMLInputElement && node.type === 'password');
          if (secret) expected = '[REDACTED]';
          observed = secret ? '[REDACTED]' : await locator.inputValue();
        } else if (assertion.kind === 'count') observed = await locator.count();else if (assertion.state === 'visible' || assertion.state === 'hidden') observed = await locator.isVisible();else if (assertion.state === 'enabled' || assertion.state === 'disabled') observed = await locator.isEnabled();else observed = await locator.isChecked();
      }
    } catch {/* Keep the assertion error when no safe observation is available. */}
    return {
      status: 'failed',
      evidence: evidence(expected, observed)
    };
  }
}
export async function runStep(step, ctx, deps = {}) {
  if (step.type === 'script') {
    if (!deps.runFixedScript) throw new Error(`Fixed script runner is not configured for ${step.ref}`);
    return deps.runFixedScript({
      ref: step.ref,
      args: step.args,
      saveAs: step.saveAs
    }, ctx, step.args);
  }
  if (step.type === 'ai') {
    if (deps.runAgent) return deps.runAgent(step.instruction, ctx);
    if (deps.model) {
      const result = await runControlledAgent(step.instruction, ctx, {
        model: deps.model,
        maxTurns: deps.maxAgentTurns,
        maxOutputTokens: deps.maxAgentOutputTokens,
        assertionOutputTokens: deps.assertionOutputTokens,
        maxObservedElements: deps.maxObservedElements,
        maxObservedFrames: deps.maxObservedFrames
      });
      return {
        assertions: result.assertions,
        plan: result.plan,
        usage: result.usage,
        modelCalls: result.modelCalls
      };
    }
    throw new Error('AI runner is not configured');
  }
  return await runAssertion(step, ctx, deps);
}
export async function runNaturalAgent(instruction, expected, ctx, deps = {}) {
  if (!(expected !== null && expected !== void 0 && expected.trim())) return {
    assertions: [{
      status: 'pending',
      evidence: {
        reason: 'A test expectation is required before execution',
        prompt: 'Please provide the expected result.'
      }
    }],
    plan: {
      instruction,
      expected: null,
      operations: []
    },
    usage: {
      inputTokens: 0,
      outputTokens: 0
    },
    modelCalls: 0
  };
  if (deps.model) return runControlledAgent(instruction, ctx, {
    model: deps.model,
    expected,
    maxTurns: deps.maxAgentTurns,
    maxOutputTokens: deps.maxAgentOutputTokens,
    assertionOutputTokens: deps.assertionOutputTokens,
    maxObservedElements: deps.maxObservedElements,
    maxObservedFrames: deps.maxObservedFrames
  });
  if (!deps.runAgent) throw new Error('AI runner is not configured');
  const result = await deps.runAgent(instruction, ctx, expected);
  if (result !== null && typeof result === 'object' && !Array.isArray(result) && Array.isArray(result.assertions)) {
    const assertions = result.assertions.filter(item => item !== null && typeof item === 'object' && !Array.isArray(item) && ['passed', 'failed', 'pending'].includes(String(item.status)) && 'evidence' in item);
    const usage = 'usage' in result && result.usage !== null && typeof result.usage === 'object' && !Array.isArray(result.usage) ? result.usage : {
      inputTokens: null,
      outputTokens: null
    };
    let modelCalls = 'modelCalls' in result && typeof result.modelCalls === 'number' ? result.modelCalls : 0;
    let final = deps.assertSemantic ? await deps.assertSemantic(expected, ctx) : deps.model ? await runSemanticAssertion(expected, ctx, {
      model: deps.model
    }) : {
      status: 'pending',
      evidence: {
        reason: 'Expected result verification is not configured'
      }
    };
    if (final.evidence !== null && typeof final.evidence === 'object' && !Array.isArray(final.evidence)) {
      if ('modelCalls' in final.evidence && typeof final.evidence.modelCalls === 'number') modelCalls += final.evidence.modelCalls;
      if ('usage' in final.evidence && final.evidence.usage !== null && typeof final.evidence.usage === 'object' && !Array.isArray(final.evidence.usage)) {
        var _usage$inputTokens, _reported$inputTokens, _usage$outputTokens, _reported$outputToken;
        const reported = final.evidence.usage;
        usage.inputTokens = usage.inputTokens === null || reported.inputTokens === null ? null : ((_usage$inputTokens = usage.inputTokens) !== null && _usage$inputTokens !== void 0 ? _usage$inputTokens : 0) + ((_reported$inputTokens = reported.inputTokens) !== null && _reported$inputTokens !== void 0 ? _reported$inputTokens : 0);
        usage.outputTokens = usage.outputTokens === null || reported.outputTokens === null ? null : ((_usage$outputTokens = usage.outputTokens) !== null && _usage$outputTokens !== void 0 ? _usage$outputTokens : 0) + ((_reported$outputToken = reported.outputTokens) !== null && _reported$outputToken !== void 0 ? _reported$outputToken : 0);
      }
    }
    assertions.push(final);
    return {
      assertions,
      plan: 'plan' in result ? result.plan : result,
      usage,
      modelCalls
    };
  }
  return {
    assertions: [],
    plan: result,
    usage: {
      inputTokens: null,
      outputTokens: null
    },
    modelCalls: 0
  };
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJleHBlY3QiLCJhc3NlcnRVbmlxdWVWaXNpYmxlIiwicmVzb2x2ZUxvY2F0b3IiLCJyZXNvbHZlUmF3TG9jYXRvciIsInJ1bkFnZW50IiwicnVuQ29udHJvbGxlZEFnZW50IiwiYXNzZXJ0U2VtYW50aWMiLCJydW5TZW1hbnRpY0Fzc2VydGlvbiIsImV2aWRlbmNlIiwiZXhwZWN0ZWQiLCJvYnNlcnZlZCIsImRldGVybWluaXN0aWNBc3NlcnRpb24iLCJhc3NlcnRpb24iLCJjdHgiLCJ0aW1lb3V0TXMiLCJraW5kIiwiRXJyb3IiLCJtYXRjaGVkIiwicGF0dGVybiIsIlJlZ0V4cCIsIm1hdGNoZXMiLCJwb2xsIiwicGFnZSIsInVybCIsInRpbWVvdXQiLCJ0b01hdGNoIiwic3RhdHVzIiwiX2F3YWl0JGxvY2F0b3IkdGV4dENvIiwibG9jYXRvciIsInRhcmdldCIsImdldEJ5VGV4dCIsInRleHQiLCJhc3NlcnRVbmlxdWVUYXJnZXQiLCJ0b0hhdmVUZXh0Iiwic3RhdGUiLCJ0b0JlVmlzaWJsZSIsInRvQmVIaWRkZW4iLCJ0ZXh0Q29udGVudCIsInNlY3JldCIsImV2YWx1YXRlIiwibm9kZSIsIkhUTUxJbnB1dEVsZW1lbnQiLCJ0eXBlIiwidG9IYXZlVmFsdWUiLCJlcXVhbHMiLCJpbnB1dFZhbHVlIiwiY291bnQiLCJ0b0JlIiwidG9CZUVuYWJsZWQiLCJ0b0JlRGlzYWJsZWQiLCJ0b0JlQ2hlY2tlZCIsInJ1bkFzc2VydGlvbiIsImRlcHMiLCJzY3JlZW5zaG90IiwibW9kZWwiLCJtYXhPdXRwdXRUb2tlbnMiLCJzZW1hbnRpY091dHB1dFRva2VucyIsIm1heEVsZW1lbnRzIiwibWF4T2JzZXJ2ZWRFbGVtZW50cyIsIm1heEZyYW1lcyIsIm1heE9ic2VydmVkRnJhbWVzIiwicmVhc29uIiwiX2RlcHMkdGltZW91dE1zIiwiZXJyb3IiLCJzaWduYWwiLCJhYm9ydGVkIiwiT2JqZWN0IiwiYXNzaWduIiwibmFtZSIsImNhdXNlIiwidGVzdCIsIm1lc3NhZ2UiLCJfYXdhaXQkbG9jYXRvciRmaXJzdCQiLCJmaXJzdCIsImlzVmlzaWJsZSIsImlzRW5hYmxlZCIsImlzQ2hlY2tlZCIsInJ1blN0ZXAiLCJzdGVwIiwicnVuRml4ZWRTY3JpcHQiLCJyZWYiLCJhcmdzIiwic2F2ZUFzIiwiaW5zdHJ1Y3Rpb24iLCJyZXN1bHQiLCJtYXhUdXJucyIsIm1heEFnZW50VHVybnMiLCJtYXhBZ2VudE91dHB1dFRva2VucyIsImFzc2VydGlvbk91dHB1dFRva2VucyIsImFzc2VydGlvbnMiLCJwbGFuIiwidXNhZ2UiLCJtb2RlbENhbGxzIiwicnVuTmF0dXJhbEFnZW50IiwidHJpbSIsInByb21wdCIsIm9wZXJhdGlvbnMiLCJpbnB1dFRva2VucyIsIm91dHB1dFRva2VucyIsIkFycmF5IiwiaXNBcnJheSIsImZpbHRlciIsIml0ZW0iLCJpbmNsdWRlcyIsIlN0cmluZyIsImZpbmFsIiwiX3VzYWdlJGlucHV0VG9rZW5zIiwiX3JlcG9ydGVkJGlucHV0VG9rZW5zIiwiX3VzYWdlJG91dHB1dFRva2VucyIsIl9yZXBvcnRlZCRvdXRwdXRUb2tlbiIsInJlcG9ydGVkIiwicHVzaCJdLCJzb3VyY2VzIjpbInN0ZXAtcnVubmVyLnRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGV4cGVjdCB9IGZyb20gJ0BwbGF5d3JpZ2h0L3Rlc3QnO1xuaW1wb3J0IHR5cGUgeyBBc3NlcnRpb24sIEpzb24sIFN0ZXAgfSBmcm9tICcuLi9kb21haW4vZGVmaW5pdGlvbnMuanMnO1xuaW1wb3J0IHR5cGUgeyBBc3NlcnRpb25SZXN1bHQsIENhc2VDb250ZXh0IH0gZnJvbSAnLi4vZG9tYWluL2V4ZWN1dGlvbi5qcyc7XG5pbXBvcnQgeyBhc3NlcnRVbmlxdWVWaXNpYmxlLCByZXNvbHZlTG9jYXRvciB9IGZyb20gJy4uL2Jyb3dzZXIvbG9jYXRvcnMuanMnO1xuaW1wb3J0IHsgcmVzb2x2ZVJhd0xvY2F0b3IgfSBmcm9tICcuLi9icm93c2VyL2ZyYW1lcy5qcyc7XG5pbXBvcnQgdHlwZSB7IFByb2plY3RTbmFwc2hvdCB9IGZyb20gJy4uL3NjcmlwdHMvc25hcHNob3QuanMnO1xuaW1wb3J0IHR5cGUgeyBNb2RlbEFkYXB0ZXIgfSBmcm9tICcuLi9kb21haW4vbW9kZWwuanMnO1xuaW1wb3J0IHsgcnVuQWdlbnQgYXMgcnVuQ29udHJvbGxlZEFnZW50IH0gZnJvbSAnLi4vbW9kZWxzL2FnZW50LmpzJztcbmltcG9ydCB7IGFzc2VydFNlbWFudGljIGFzIHJ1blNlbWFudGljQXNzZXJ0aW9uIH0gZnJvbSAnLi4vbW9kZWxzL3NlbWFudGljLmpzJztcblxuZXhwb3J0IGludGVyZmFjZSBTdGVwUnVubmVyRGVwZW5kZW5jaWVzIHtcbiAgc25hcHNob3Q/OiBQcm9qZWN0U25hcHNob3Q7XG4gIHJ1bkZpeGVkU2NyaXB0PzogKHJlZjogc3RyaW5nIHwgeyByZWY6IHN0cmluZzsgYXJncz86IFJlY29yZDxzdHJpbmcsIEpzb24+OyBzYXZlQXM/OiBzdHJpbmcgfSwgY3R4OiBDYXNlQ29udGV4dCwgYXJncz86IFJlY29yZDxzdHJpbmcsIEpzb24+KSA9PiBQcm9taXNlPEpzb24+O1xuICBydW5BZ2VudD86IChpbnN0cnVjdGlvbjogc3RyaW5nLCBjdHg6IENhc2VDb250ZXh0LCBleHBlY3RlZD86IHN0cmluZykgPT4gUHJvbWlzZTxKc29uPjtcbiAgYXNzZXJ0U2VtYW50aWM/OiAoZXhwZWN0ZWQ6IHN0cmluZywgY3R4OiBDYXNlQ29udGV4dCwgc2NyZWVuc2hvdD86IGJvb2xlYW4pID0+IFByb21pc2U8QXNzZXJ0aW9uUmVzdWx0PjtcbiAgbW9kZWw/OiBNb2RlbEFkYXB0ZXI7XG4gIG1heEFnZW50VHVybnM/OiBudW1iZXI7XG4gIG1heEFnZW50T3V0cHV0VG9rZW5zPzogbnVtYmVyO1xuICBhc3NlcnRpb25PdXRwdXRUb2tlbnM/OiBudW1iZXI7XG4gIHRpbWVvdXRNcz86IG51bWJlcjtcbiAgc2VtYW50aWNPdXRwdXRUb2tlbnM/OiBudW1iZXI7XG4gIG1heE9ic2VydmVkRWxlbWVudHM/OiBudW1iZXI7XG4gIG1heE9ic2VydmVkRnJhbWVzPzogbnVtYmVyO1xufVxuXG5mdW5jdGlvbiBldmlkZW5jZShleHBlY3RlZDogSnNvbiwgb2JzZXJ2ZWQ6IEpzb24pOiBKc29uIHsgcmV0dXJuIHsgZXhwZWN0ZWQsIG9ic2VydmVkIH07IH1cblxuYXN5bmMgZnVuY3Rpb24gZGV0ZXJtaW5pc3RpY0Fzc2VydGlvbihhc3NlcnRpb246IEFzc2VydGlvbiwgY3R4OiBDYXNlQ29udGV4dCwgdGltZW91dE1zOiBudW1iZXIpOiBQcm9taXNlPEFzc2VydGlvblJlc3VsdD4ge1xuICBpZiAoYXNzZXJ0aW9uLmtpbmQgPT09ICdzZW1hbnRpYycpIHRocm93IG5ldyBFcnJvcignU2VtYW50aWMgYXNzZXJ0aW9uIG11c3QgdXNlIGl0cyBjb25maWd1cmVkIHByb3ZpZGVyJyk7XG4gIGxldCBvYnNlcnZlZDogSnNvbiA9IG51bGw7XG4gIGxldCBtYXRjaGVkID0gZmFsc2U7XG4gIGlmIChhc3NlcnRpb24ua2luZCA9PT0gJ3VybCcpIHtcbiAgICBjb25zdCBwYXR0ZXJuID0gbmV3IFJlZ0V4cChhc3NlcnRpb24ubWF0Y2hlcyk7XG4gICAgYXdhaXQgZXhwZWN0LnBvbGwoKCkgPT4gY3R4LnBhZ2UudXJsKCksIHsgdGltZW91dDogdGltZW91dE1zIH0pLnRvTWF0Y2gocGF0dGVybik7XG4gICAgb2JzZXJ2ZWQgPSBjdHgucGFnZS51cmwoKTtcbiAgICBtYXRjaGVkID0gdHJ1ZTtcbiAgICByZXR1cm4geyBzdGF0dXM6ICdwYXNzZWQnLCBldmlkZW5jZTogZXZpZGVuY2UoYXNzZXJ0aW9uLm1hdGNoZXMsIG9ic2VydmVkKSB9O1xuICB9XG4gIGlmIChhc3NlcnRpb24ua2luZCA9PT0gJ3RleHQnKSB7XG4gICAgY29uc3QgbG9jYXRvciA9IGFzc2VydGlvbi50YXJnZXQgPyByZXNvbHZlUmF3TG9jYXRvcihjdHgucGFnZSwgYXNzZXJ0aW9uLnRhcmdldCkgOiBjdHgucGFnZS5nZXRCeVRleHQoYXNzZXJ0aW9uLnRleHQpO1xuICAgIGF3YWl0IGFzc2VydFVuaXF1ZVRhcmdldChsb2NhdG9yKTtcbiAgICBhd2FpdCBleHBlY3QobG9jYXRvcikudG9IYXZlVGV4dChhc3NlcnRpb24udGV4dCwgeyB0aW1lb3V0OiB0aW1lb3V0TXMgfSk7XG4gICAgaWYgKGFzc2VydGlvbi5zdGF0ZSA9PT0gJ3Zpc2libGUnKSBhd2FpdCBleHBlY3QobG9jYXRvcikudG9CZVZpc2libGUoeyB0aW1lb3V0OiB0aW1lb3V0TXMgfSk7XG4gICAgZWxzZSBhd2FpdCBleHBlY3QobG9jYXRvcikudG9CZUhpZGRlbih7IHRpbWVvdXQ6IHRpbWVvdXRNcyB9KTtcbiAgICBvYnNlcnZlZCA9IChhd2FpdCBsb2NhdG9yLnRleHRDb250ZW50KCkpID8/IG51bGw7XG4gICAgcmV0dXJuIHsgc3RhdHVzOiAncGFzc2VkJywgZXZpZGVuY2U6IGV2aWRlbmNlKHsgdGV4dDogYXNzZXJ0aW9uLnRleHQsIHN0YXRlOiBhc3NlcnRpb24uc3RhdGUgfSwgb2JzZXJ2ZWQpIH07XG4gIH1cbiAgY29uc3QgbG9jYXRvciA9IGFzc2VydGlvbi5raW5kID09PSAnY291bnQnIHx8IChhc3NlcnRpb24ua2luZCA9PT0gJ3N0YXRlJyAmJiBhc3NlcnRpb24uc3RhdGUgPT09ICdoaWRkZW4nKVxuICAgID8gcmVzb2x2ZVJhd0xvY2F0b3IoY3R4LnBhZ2UsIGFzc2VydGlvbi50YXJnZXQpIDogcmVzb2x2ZUxvY2F0b3IoY3R4LnBhZ2UsIGFzc2VydGlvbi50YXJnZXQpO1xuICBpZiAoYXNzZXJ0aW9uLmtpbmQgPT09ICdzdGF0ZScgJiYgYXNzZXJ0aW9uLnN0YXRlID09PSAnaGlkZGVuJykgYXdhaXQgYXNzZXJ0VW5pcXVlVGFyZ2V0KGxvY2F0b3IpO1xuICBlbHNlIGlmIChhc3NlcnRpb24ua2luZCAhPT0gJ2NvdW50JykgYXdhaXQgYXNzZXJ0VW5pcXVlVmlzaWJsZShsb2NhdG9yKTtcbiAgaWYgKGFzc2VydGlvbi5raW5kID09PSAndmFsdWUnKSB7XG4gICAgY29uc3Qgc2VjcmV0ID0gYXdhaXQgbG9jYXRvci5ldmFsdWF0ZSgobm9kZSkgPT4gbm9kZSBpbnN0YW5jZW9mIEhUTUxJbnB1dEVsZW1lbnQgJiYgbm9kZS50eXBlID09PSAncGFzc3dvcmQnKTtcbiAgICBhd2FpdCBleHBlY3QobG9jYXRvcikudG9IYXZlVmFsdWUoYXNzZXJ0aW9uLmVxdWFscywgeyB0aW1lb3V0OiB0aW1lb3V0TXMgfSk7XG4gICAgb2JzZXJ2ZWQgPSBzZWNyZXQgPyAnW1JFREFDVEVEXScgOiBhd2FpdCBsb2NhdG9yLmlucHV0VmFsdWUoKTtcbiAgICByZXR1cm4geyBzdGF0dXM6ICdwYXNzZWQnLCBldmlkZW5jZTogZXZpZGVuY2Uoc2VjcmV0ID8gJ1tSRURBQ1RFRF0nIDogYXNzZXJ0aW9uLmVxdWFscywgb2JzZXJ2ZWQpIH07XG4gIH1cbiAgaWYgKGFzc2VydGlvbi5raW5kID09PSAnY291bnQnKSB7XG4gICAgYXdhaXQgZXhwZWN0LnBvbGwoKCkgPT4gbG9jYXRvci5jb3VudCgpLCB7IHRpbWVvdXQ6IHRpbWVvdXRNcyB9KS50b0JlKGFzc2VydGlvbi5lcXVhbHMpO1xuICAgIG9ic2VydmVkID0gYXdhaXQgbG9jYXRvci5jb3VudCgpO1xuICAgIHJldHVybiB7IHN0YXR1czogJ3Bhc3NlZCcsIGV2aWRlbmNlOiBldmlkZW5jZShhc3NlcnRpb24uZXF1YWxzLCBvYnNlcnZlZCkgfTtcbiAgfVxuICBzd2l0Y2ggKGFzc2VydGlvbi5zdGF0ZSkge1xuICAgIGNhc2UgJ3Zpc2libGUnOiBhd2FpdCBleHBlY3QobG9jYXRvcikudG9CZVZpc2libGUoeyB0aW1lb3V0OiB0aW1lb3V0TXMgfSk7IG9ic2VydmVkID0gdHJ1ZTsgYnJlYWs7XG4gICAgY2FzZSAnaGlkZGVuJzogYXdhaXQgZXhwZWN0KGxvY2F0b3IpLnRvQmVIaWRkZW4oeyB0aW1lb3V0OiB0aW1lb3V0TXMgfSk7IG9ic2VydmVkID0gZmFsc2U7IGJyZWFrO1xuICAgIGNhc2UgJ2VuYWJsZWQnOiBhd2FpdCBleHBlY3QobG9jYXRvcikudG9CZUVuYWJsZWQoeyB0aW1lb3V0OiB0aW1lb3V0TXMgfSk7IG9ic2VydmVkID0gdHJ1ZTsgYnJlYWs7XG4gICAgY2FzZSAnZGlzYWJsZWQnOiBhd2FpdCBleHBlY3QobG9jYXRvcikudG9CZURpc2FibGVkKHsgdGltZW91dDogdGltZW91dE1zIH0pOyBvYnNlcnZlZCA9IGZhbHNlOyBicmVhaztcbiAgICBjYXNlICdjaGVja2VkJzogYXdhaXQgZXhwZWN0KGxvY2F0b3IpLnRvQmVDaGVja2VkKHsgdGltZW91dDogdGltZW91dE1zIH0pOyBvYnNlcnZlZCA9IHRydWU7IGJyZWFrO1xuICB9XG4gIG1hdGNoZWQgPSB0cnVlO1xuICByZXR1cm4geyBzdGF0dXM6IG1hdGNoZWQgPyAncGFzc2VkJyA6ICdmYWlsZWQnLCBldmlkZW5jZTogZXZpZGVuY2UoYXNzZXJ0aW9uLnN0YXRlLCBvYnNlcnZlZCkgfTtcbn1cblxuYXN5bmMgZnVuY3Rpb24gYXNzZXJ0VW5pcXVlVGFyZ2V0KGxvY2F0b3I6IGltcG9ydCgncGxheXdyaWdodCcpLkxvY2F0b3IpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgY291bnQgPSBhd2FpdCBsb2NhdG9yLmNvdW50KCk7XG4gIGlmIChjb3VudCAhPT0gMSkgdGhyb3cgbmV3IEVycm9yKGNvdW50ID8gYFRhcmdldCBpcyBhbWJpZ3VvdXM6ICR7Y291bnR9IG1hdGNoZXNgIDogJ1RhcmdldCBoYXMgbm8gbWF0Y2gnKTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bkFzc2VydGlvbihhc3NlcnRpb246IEFzc2VydGlvbiwgY3R4OiBDYXNlQ29udGV4dCwgZGVwczogU3RlcFJ1bm5lckRlcGVuZGVuY2llcyA9IHt9KTogUHJvbWlzZTxBc3NlcnRpb25SZXN1bHQ+IHtcbiAgaWYgKGFzc2VydGlvbi5raW5kID09PSAnc2VtYW50aWMnKSB7XG4gICAgaWYgKGRlcHMuYXNzZXJ0U2VtYW50aWMpIHJldHVybiBkZXBzLmFzc2VydFNlbWFudGljKGFzc2VydGlvbi5leHBlY3RlZCwgY3R4LCBhc3NlcnRpb24uc2NyZWVuc2hvdCk7XG4gICAgaWYgKGRlcHMubW9kZWwpIHJldHVybiBydW5TZW1hbnRpY0Fzc2VydGlvbihhc3NlcnRpb24uZXhwZWN0ZWQsIGN0eCwgeyBtb2RlbDogZGVwcy5tb2RlbCwgc2NyZWVuc2hvdDogYXNzZXJ0aW9uLnNjcmVlbnNob3QsIG1heE91dHB1dFRva2VuczogZGVwcy5zZW1hbnRpY091dHB1dFRva2VucywgbWF4RWxlbWVudHM6IGRlcHMubWF4T2JzZXJ2ZWRFbGVtZW50cywgbWF4RnJhbWVzOiBkZXBzLm1heE9ic2VydmVkRnJhbWVzIH0pO1xuICAgIHJldHVybiB7IHN0YXR1czogJ3BlbmRpbmcnLCBldmlkZW5jZTogeyBleHBlY3RlZDogYXNzZXJ0aW9uLmV4cGVjdGVkLCByZWFzb246ICdTZW1hbnRpYyBhc3NlcnRpb24gcHJvdmlkZXIgaXMgbm90IGNvbmZpZ3VyZWQnIH0gfTtcbiAgfVxuICB0cnkgeyByZXR1cm4gYXdhaXQgZGV0ZXJtaW5pc3RpY0Fzc2VydGlvbihhc3NlcnRpb24sIGN0eCwgZGVwcy50aW1lb3V0TXMgPz8gMzBfMDAwKTsgfVxuICBjYXRjaCAoZXJyb3IpIHtcbiAgICBpZiAoY3R4LnNpZ25hbC5hYm9ydGVkKSB0aHJvdyBPYmplY3QuYXNzaWduKG5ldyBFcnJvcignQ2FzZSBleGVjdXRpb24gd2FzIGNhbmNlbGxlZCcpLCB7IG5hbWU6ICdBYm9ydEVycm9yJywgY2F1c2U6IGVycm9yIH0pO1xuICAgIGlmIChlcnJvciBpbnN0YW5jZW9mIEVycm9yICYmIC9hbWJpZ3VvdXN8bm8gdmlzaWJsZSBtYXRjaHxVbnN1cHBvcnRlZCBBUklBIHJvbGUvLnRlc3QoZXJyb3IubWVzc2FnZSkpIHRocm93IGVycm9yO1xuICAgIGxldCBleHBlY3RlZDogSnNvbiA9IGFzc2VydGlvbi5raW5kID09PSAndGV4dCcgPyB7IHRleHQ6IGFzc2VydGlvbi50ZXh0LCBzdGF0ZTogYXNzZXJ0aW9uLnN0YXRlIH1cbiAgICAgIDogYXNzZXJ0aW9uLmtpbmQgPT09ICd1cmwnID8gYXNzZXJ0aW9uLm1hdGNoZXNcbiAgICAgIDogYXNzZXJ0aW9uLmtpbmQgPT09ICd2YWx1ZScgfHwgYXNzZXJ0aW9uLmtpbmQgPT09ICdjb3VudCcgPyBhc3NlcnRpb24uZXF1YWxzIDogYXNzZXJ0aW9uLnN0YXRlO1xuICAgIGxldCBvYnNlcnZlZDogSnNvbiA9IGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogJ0Fzc2VydGlvbiBkaWQgbm90IG1hdGNoJztcbiAgICB0cnkge1xuICAgICAgaWYgKGFzc2VydGlvbi5raW5kID09PSAndXJsJykgb2JzZXJ2ZWQgPSBjdHgucGFnZS51cmwoKTtcbiAgICAgIGVsc2UgaWYgKGFzc2VydGlvbi5raW5kID09PSAndGV4dCcpIHtcbiAgICAgICAgY29uc3QgbG9jYXRvciA9IGFzc2VydGlvbi50YXJnZXQgPyByZXNvbHZlUmF3TG9jYXRvcihjdHgucGFnZSwgYXNzZXJ0aW9uLnRhcmdldCkgOiBjdHgucGFnZS5nZXRCeVRleHQoYXNzZXJ0aW9uLnRleHQpO1xuICAgICAgICBvYnNlcnZlZCA9IChhd2FpdCBsb2NhdG9yLmZpcnN0KCkudGV4dENvbnRlbnQoKSkgPz8gbnVsbDtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGNvbnN0IGxvY2F0b3IgPSBhc3NlcnRpb24ua2luZCA9PT0gJ2NvdW50JyB8fCAoYXNzZXJ0aW9uLmtpbmQgPT09ICdzdGF0ZScgJiYgYXNzZXJ0aW9uLnN0YXRlID09PSAnaGlkZGVuJylcbiAgICAgICAgICA/IHJlc29sdmVSYXdMb2NhdG9yKGN0eC5wYWdlLCBhc3NlcnRpb24udGFyZ2V0KSA6IHJlc29sdmVMb2NhdG9yKGN0eC5wYWdlLCBhc3NlcnRpb24udGFyZ2V0KTtcbiAgICAgICAgaWYgKGFzc2VydGlvbi5raW5kID09PSAndmFsdWUnKSB7XG4gICAgICAgICAgY29uc3Qgc2VjcmV0ID0gYXdhaXQgbG9jYXRvci5ldmFsdWF0ZSgobm9kZSkgPT4gbm9kZSBpbnN0YW5jZW9mIEhUTUxJbnB1dEVsZW1lbnQgJiYgbm9kZS50eXBlID09PSAncGFzc3dvcmQnKTtcbiAgICAgICAgICBpZiAoc2VjcmV0KSBleHBlY3RlZCA9ICdbUkVEQUNURURdJztcbiAgICAgICAgICBvYnNlcnZlZCA9IHNlY3JldCA/ICdbUkVEQUNURURdJyA6IGF3YWl0IGxvY2F0b3IuaW5wdXRWYWx1ZSgpO1xuICAgICAgICB9IGVsc2UgaWYgKGFzc2VydGlvbi5raW5kID09PSAnY291bnQnKSBvYnNlcnZlZCA9IGF3YWl0IGxvY2F0b3IuY291bnQoKTtcbiAgICAgICAgZWxzZSBpZiAoYXNzZXJ0aW9uLnN0YXRlID09PSAndmlzaWJsZScgfHwgYXNzZXJ0aW9uLnN0YXRlID09PSAnaGlkZGVuJykgb2JzZXJ2ZWQgPSBhd2FpdCBsb2NhdG9yLmlzVmlzaWJsZSgpO1xuICAgICAgICBlbHNlIGlmIChhc3NlcnRpb24uc3RhdGUgPT09ICdlbmFibGVkJyB8fCBhc3NlcnRpb24uc3RhdGUgPT09ICdkaXNhYmxlZCcpIG9ic2VydmVkID0gYXdhaXQgbG9jYXRvci5pc0VuYWJsZWQoKTtcbiAgICAgICAgZWxzZSBvYnNlcnZlZCA9IGF3YWl0IGxvY2F0b3IuaXNDaGVja2VkKCk7XG4gICAgICB9XG4gICAgfSBjYXRjaCB7IC8qIEtlZXAgdGhlIGFzc2VydGlvbiBlcnJvciB3aGVuIG5vIHNhZmUgb2JzZXJ2YXRpb24gaXMgYXZhaWxhYmxlLiAqLyB9XG4gICAgcmV0dXJuIHsgc3RhdHVzOiAnZmFpbGVkJywgZXZpZGVuY2U6IGV2aWRlbmNlKGV4cGVjdGVkLCBvYnNlcnZlZCkgfTtcbiAgfVxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuU3RlcChzdGVwOiBTdGVwLCBjdHg6IENhc2VDb250ZXh0LCBkZXBzOiBTdGVwUnVubmVyRGVwZW5kZW5jaWVzID0ge30pOiBQcm9taXNlPEpzb24+IHtcbiAgaWYgKHN0ZXAudHlwZSA9PT0gJ3NjcmlwdCcpIHtcbiAgICBpZiAoIWRlcHMucnVuRml4ZWRTY3JpcHQpIHRocm93IG5ldyBFcnJvcihgRml4ZWQgc2NyaXB0IHJ1bm5lciBpcyBub3QgY29uZmlndXJlZCBmb3IgJHtzdGVwLnJlZn1gKTtcbiAgICByZXR1cm4gZGVwcy5ydW5GaXhlZFNjcmlwdCh7IHJlZjogc3RlcC5yZWYsIGFyZ3M6IHN0ZXAuYXJncywgc2F2ZUFzOiBzdGVwLnNhdmVBcyB9LCBjdHgsIHN0ZXAuYXJncyk7XG4gIH1cbiAgaWYgKHN0ZXAudHlwZSA9PT0gJ2FpJykge1xuICAgIGlmIChkZXBzLnJ1bkFnZW50KSByZXR1cm4gZGVwcy5ydW5BZ2VudChzdGVwLmluc3RydWN0aW9uLCBjdHgpO1xuICAgIGlmIChkZXBzLm1vZGVsKSB7XG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBydW5Db250cm9sbGVkQWdlbnQoc3RlcC5pbnN0cnVjdGlvbiwgY3R4LCB7IG1vZGVsOiBkZXBzLm1vZGVsLCBtYXhUdXJuczogZGVwcy5tYXhBZ2VudFR1cm5zLCBtYXhPdXRwdXRUb2tlbnM6IGRlcHMubWF4QWdlbnRPdXRwdXRUb2tlbnMsIGFzc2VydGlvbk91dHB1dFRva2VuczogZGVwcy5hc3NlcnRpb25PdXRwdXRUb2tlbnMsIG1heE9ic2VydmVkRWxlbWVudHM6IGRlcHMubWF4T2JzZXJ2ZWRFbGVtZW50cywgbWF4T2JzZXJ2ZWRGcmFtZXM6IGRlcHMubWF4T2JzZXJ2ZWRGcmFtZXMgfSk7XG4gICAgICByZXR1cm4geyBhc3NlcnRpb25zOiByZXN1bHQuYXNzZXJ0aW9ucyBhcyB1bmtub3duIGFzIEpzb24sIHBsYW46IHJlc3VsdC5wbGFuLCB1c2FnZTogcmVzdWx0LnVzYWdlIGFzIHVua25vd24gYXMgSnNvbiwgbW9kZWxDYWxsczogcmVzdWx0Lm1vZGVsQ2FsbHMgfTtcbiAgICB9XG4gICAgdGhyb3cgbmV3IEVycm9yKCdBSSBydW5uZXIgaXMgbm90IGNvbmZpZ3VyZWQnKTtcbiAgfVxuICByZXR1cm4gYXdhaXQgcnVuQXNzZXJ0aW9uKHN0ZXAsIGN0eCwgZGVwcykgYXMgdW5rbm93biBhcyBKc29uO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuTmF0dXJhbEFnZW50KGluc3RydWN0aW9uOiBzdHJpbmcsIGV4cGVjdGVkOiBzdHJpbmcgfCB1bmRlZmluZWQsIGN0eDogQ2FzZUNvbnRleHQsIGRlcHM6IFN0ZXBSdW5uZXJEZXBlbmRlbmNpZXMgPSB7fSk6IFByb21pc2U8eyBhc3NlcnRpb25zOiBBc3NlcnRpb25SZXN1bHRbXTsgcGxhbjogSnNvbjsgdXNhZ2U6IHsgaW5wdXRUb2tlbnM6IG51bWJlciB8IG51bGw7IG91dHB1dFRva2VuczogbnVtYmVyIHwgbnVsbCB9OyBtb2RlbENhbGxzOiBudW1iZXIgfT4ge1xuICBpZiAoIWV4cGVjdGVkPy50cmltKCkpIHJldHVybiB7IGFzc2VydGlvbnM6IFt7IHN0YXR1czogJ3BlbmRpbmcnLCBldmlkZW5jZTogeyByZWFzb246ICdBIHRlc3QgZXhwZWN0YXRpb24gaXMgcmVxdWlyZWQgYmVmb3JlIGV4ZWN1dGlvbicsIHByb21wdDogJ1BsZWFzZSBwcm92aWRlIHRoZSBleHBlY3RlZCByZXN1bHQuJyB9IH1dLCBwbGFuOiB7IGluc3RydWN0aW9uLCBleHBlY3RlZDogbnVsbCwgb3BlcmF0aW9uczogW10gfSwgdXNhZ2U6IHsgaW5wdXRUb2tlbnM6IDAsIG91dHB1dFRva2VuczogMCB9LCBtb2RlbENhbGxzOiAwIH07XG4gIGlmIChkZXBzLm1vZGVsKSByZXR1cm4gcnVuQ29udHJvbGxlZEFnZW50KGluc3RydWN0aW9uLCBjdHgsIHsgbW9kZWw6IGRlcHMubW9kZWwsIGV4cGVjdGVkLCBtYXhUdXJuczogZGVwcy5tYXhBZ2VudFR1cm5zLCBtYXhPdXRwdXRUb2tlbnM6IGRlcHMubWF4QWdlbnRPdXRwdXRUb2tlbnMsIGFzc2VydGlvbk91dHB1dFRva2VuczogZGVwcy5hc3NlcnRpb25PdXRwdXRUb2tlbnMsIG1heE9ic2VydmVkRWxlbWVudHM6IGRlcHMubWF4T2JzZXJ2ZWRFbGVtZW50cywgbWF4T2JzZXJ2ZWRGcmFtZXM6IGRlcHMubWF4T2JzZXJ2ZWRGcmFtZXMgfSk7XG4gIGlmICghZGVwcy5ydW5BZ2VudCkgdGhyb3cgbmV3IEVycm9yKCdBSSBydW5uZXIgaXMgbm90IGNvbmZpZ3VyZWQnKTtcbiAgY29uc3QgcmVzdWx0ID0gYXdhaXQgZGVwcy5ydW5BZ2VudChpbnN0cnVjdGlvbiwgY3R4LCBleHBlY3RlZCk7XG4gIGlmIChyZXN1bHQgIT09IG51bGwgJiYgdHlwZW9mIHJlc3VsdCA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkocmVzdWx0KSAmJiBBcnJheS5pc0FycmF5KHJlc3VsdC5hc3NlcnRpb25zKSkge1xuICAgIGNvbnN0IGFzc2VydGlvbnMgPSByZXN1bHQuYXNzZXJ0aW9ucy5maWx0ZXIoKGl0ZW0pID0+IGl0ZW0gIT09IG51bGwgJiYgdHlwZW9mIGl0ZW0gPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGl0ZW0pICYmIFsncGFzc2VkJywgJ2ZhaWxlZCcsICdwZW5kaW5nJ10uaW5jbHVkZXMoU3RyaW5nKGl0ZW0uc3RhdHVzKSkgJiYgJ2V2aWRlbmNlJyBpbiBpdGVtKSBhcyB1bmtub3duIGFzIEFzc2VydGlvblJlc3VsdFtdO1xuICAgIGNvbnN0IHVzYWdlID0gJ3VzYWdlJyBpbiByZXN1bHQgJiYgcmVzdWx0LnVzYWdlICE9PSBudWxsICYmIHR5cGVvZiByZXN1bHQudXNhZ2UgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KHJlc3VsdC51c2FnZSkgPyByZXN1bHQudXNhZ2UgYXMgdW5rbm93biBhcyB7IGlucHV0VG9rZW5zOiBudW1iZXIgfCBudWxsOyBvdXRwdXRUb2tlbnM6IG51bWJlciB8IG51bGwgfSA6IHsgaW5wdXRUb2tlbnM6IG51bGwsIG91dHB1dFRva2VuczogbnVsbCB9O1xuICAgIGxldCBtb2RlbENhbGxzID0gJ21vZGVsQ2FsbHMnIGluIHJlc3VsdCAmJiB0eXBlb2YgcmVzdWx0Lm1vZGVsQ2FsbHMgPT09ICdudW1iZXInID8gcmVzdWx0Lm1vZGVsQ2FsbHMgOiAwO1xuICAgIGxldCBmaW5hbCA9IGRlcHMuYXNzZXJ0U2VtYW50aWNcbiAgICAgID8gYXdhaXQgZGVwcy5hc3NlcnRTZW1hbnRpYyhleHBlY3RlZCwgY3R4KVxuICAgICAgOiBkZXBzLm1vZGVsID8gYXdhaXQgcnVuU2VtYW50aWNBc3NlcnRpb24oZXhwZWN0ZWQsIGN0eCwgeyBtb2RlbDogZGVwcy5tb2RlbCB9KVxuICAgICAgOiB7IHN0YXR1czogJ3BlbmRpbmcnIGFzIGNvbnN0LCBldmlkZW5jZTogeyByZWFzb246ICdFeHBlY3RlZCByZXN1bHQgdmVyaWZpY2F0aW9uIGlzIG5vdCBjb25maWd1cmVkJyB9IH07XG4gICAgaWYgKGZpbmFsLmV2aWRlbmNlICE9PSBudWxsICYmIHR5cGVvZiBmaW5hbC5ldmlkZW5jZSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoZmluYWwuZXZpZGVuY2UpKSB7XG4gICAgICBpZiAoJ21vZGVsQ2FsbHMnIGluIGZpbmFsLmV2aWRlbmNlICYmIHR5cGVvZiBmaW5hbC5ldmlkZW5jZS5tb2RlbENhbGxzID09PSAnbnVtYmVyJykgbW9kZWxDYWxscyArPSBmaW5hbC5ldmlkZW5jZS5tb2RlbENhbGxzO1xuICAgICAgaWYgKCd1c2FnZScgaW4gZmluYWwuZXZpZGVuY2UgJiYgZmluYWwuZXZpZGVuY2UudXNhZ2UgIT09IG51bGwgJiYgdHlwZW9mIGZpbmFsLmV2aWRlbmNlLnVzYWdlID09PSAnb2JqZWN0JyAmJiAhQXJyYXkuaXNBcnJheShmaW5hbC5ldmlkZW5jZS51c2FnZSkpIHtcbiAgICAgICAgY29uc3QgcmVwb3J0ZWQgPSBmaW5hbC5ldmlkZW5jZS51c2FnZSBhcyB1bmtub3duIGFzIHsgaW5wdXRUb2tlbnM/OiBudW1iZXIgfCBudWxsOyBvdXRwdXRUb2tlbnM/OiBudW1iZXIgfCBudWxsIH07XG4gICAgICAgIHVzYWdlLmlucHV0VG9rZW5zID0gdXNhZ2UuaW5wdXRUb2tlbnMgPT09IG51bGwgfHwgcmVwb3J0ZWQuaW5wdXRUb2tlbnMgPT09IG51bGwgPyBudWxsIDogKHVzYWdlLmlucHV0VG9rZW5zID8/IDApICsgKHJlcG9ydGVkLmlucHV0VG9rZW5zID8/IDApO1xuICAgICAgICB1c2FnZS5vdXRwdXRUb2tlbnMgPSB1c2FnZS5vdXRwdXRUb2tlbnMgPT09IG51bGwgfHwgcmVwb3J0ZWQub3V0cHV0VG9rZW5zID09PSBudWxsID8gbnVsbCA6ICh1c2FnZS5vdXRwdXRUb2tlbnMgPz8gMCkgKyAocmVwb3J0ZWQub3V0cHV0VG9rZW5zID8/IDApO1xuICAgICAgfVxuICAgIH1cbiAgICBhc3NlcnRpb25zLnB1c2goZmluYWwpO1xuICAgIHJldHVybiB7IGFzc2VydGlvbnMsIHBsYW46ICdwbGFuJyBpbiByZXN1bHQgPyByZXN1bHQucGxhbiBhcyBKc29uIDogcmVzdWx0LCB1c2FnZSwgbW9kZWxDYWxscyB9O1xuICB9XG4gIHJldHVybiB7IGFzc2VydGlvbnM6IFtdLCBwbGFuOiByZXN1bHQsIHVzYWdlOiB7IGlucHV0VG9rZW5zOiBudWxsLCBvdXRwdXRUb2tlbnM6IG51bGwgfSwgbW9kZWxDYWxsczogMCB9O1xufVxuIl0sIm1hcHBpbmdzIjoiQUFBQSxTQUFTQSxNQUFNLFFBQVEsa0JBQWtCO0FBR3pDLFNBQVNDLG1CQUFtQixFQUFFQyxjQUFjLFFBQVEsd0JBQXdCO0FBQzVFLFNBQVNDLGlCQUFpQixRQUFRLHNCQUFzQjtBQUd4RCxTQUFTQyxRQUFRLElBQUlDLGtCQUFrQixRQUFRLG9CQUFvQjtBQUNuRSxTQUFTQyxjQUFjLElBQUlDLG9CQUFvQixRQUFRLHVCQUF1QjtBQWlCOUUsU0FBU0MsUUFBUUEsQ0FBQ0MsUUFBYyxFQUFFQyxRQUFjLEVBQVE7RUFBRSxPQUFPO0lBQUVELFFBQVE7SUFBRUM7RUFBUyxDQUFDO0FBQUU7QUFFekYsZUFBZUMsc0JBQXNCQSxDQUFDQyxTQUFvQixFQUFFQyxHQUFnQixFQUFFQyxTQUFpQixFQUE0QjtFQUN6SCxJQUFJRixTQUFTLENBQUNHLElBQUksS0FBSyxVQUFVLEVBQUUsTUFBTSxJQUFJQyxLQUFLLENBQUMscURBQXFELENBQUM7RUFDekcsSUFBSU4sUUFBYyxHQUFHLElBQUk7RUFDekIsSUFBSU8sT0FBTyxHQUFHLEtBQUs7RUFDbkIsSUFBSUwsU0FBUyxDQUFDRyxJQUFJLEtBQUssS0FBSyxFQUFFO0lBQzVCLE1BQU1HLE9BQU8sR0FBRyxJQUFJQyxNQUFNLENBQUNQLFNBQVMsQ0FBQ1EsT0FBTyxDQUFDO0lBQzdDLE1BQU1wQixNQUFNLENBQUNxQixJQUFJLENBQUMsTUFBTVIsR0FBRyxDQUFDUyxJQUFJLENBQUNDLEdBQUcsQ0FBQyxDQUFDLEVBQUU7TUFBRUMsT0FBTyxFQUFFVjtJQUFVLENBQUMsQ0FBQyxDQUFDVyxPQUFPLENBQUNQLE9BQU8sQ0FBQztJQUNoRlIsUUFBUSxHQUFHRyxHQUFHLENBQUNTLElBQUksQ0FBQ0MsR0FBRyxDQUFDLENBQUM7SUFDekJOLE9BQU8sR0FBRyxJQUFJO0lBQ2QsT0FBTztNQUFFUyxNQUFNLEVBQUUsUUFBUTtNQUFFbEIsUUFBUSxFQUFFQSxRQUFRLENBQUNJLFNBQVMsQ0FBQ1EsT0FBTyxFQUFFVixRQUFRO0lBQUUsQ0FBQztFQUM5RTtFQUNBLElBQUlFLFNBQVMsQ0FBQ0csSUFBSSxLQUFLLE1BQU0sRUFBRTtJQUFBLElBQUFZLHFCQUFBO0lBQzdCLE1BQU1DLE9BQU8sR0FBR2hCLFNBQVMsQ0FBQ2lCLE1BQU0sR0FBRzFCLGlCQUFpQixDQUFDVSxHQUFHLENBQUNTLElBQUksRUFBRVYsU0FBUyxDQUFDaUIsTUFBTSxDQUFDLEdBQUdoQixHQUFHLENBQUNTLElBQUksQ0FBQ1EsU0FBUyxDQUFDbEIsU0FBUyxDQUFDbUIsSUFBSSxDQUFDO0lBQ3JILE1BQU1DLGtCQUFrQixDQUFDSixPQUFPLENBQUM7SUFDakMsTUFBTTVCLE1BQU0sQ0FBQzRCLE9BQU8sQ0FBQyxDQUFDSyxVQUFVLENBQUNyQixTQUFTLENBQUNtQixJQUFJLEVBQUU7TUFBRVAsT0FBTyxFQUFFVjtJQUFVLENBQUMsQ0FBQztJQUN4RSxJQUFJRixTQUFTLENBQUNzQixLQUFLLEtBQUssU0FBUyxFQUFFLE1BQU1sQyxNQUFNLENBQUM0QixPQUFPLENBQUMsQ0FBQ08sV0FBVyxDQUFDO01BQUVYLE9BQU8sRUFBRVY7SUFBVSxDQUFDLENBQUMsQ0FBQyxLQUN4RixNQUFNZCxNQUFNLENBQUM0QixPQUFPLENBQUMsQ0FBQ1EsVUFBVSxDQUFDO01BQUVaLE9BQU8sRUFBRVY7SUFBVSxDQUFDLENBQUM7SUFDN0RKLFFBQVEsSUFBQWlCLHFCQUFBLEdBQUksTUFBTUMsT0FBTyxDQUFDUyxXQUFXLENBQUMsQ0FBQyxjQUFBVixxQkFBQSxjQUFBQSxxQkFBQSxHQUFLLElBQUk7SUFDaEQsT0FBTztNQUFFRCxNQUFNLEVBQUUsUUFBUTtNQUFFbEIsUUFBUSxFQUFFQSxRQUFRLENBQUM7UUFBRXVCLElBQUksRUFBRW5CLFNBQVMsQ0FBQ21CLElBQUk7UUFBRUcsS0FBSyxFQUFFdEIsU0FBUyxDQUFDc0I7TUFBTSxDQUFDLEVBQUV4QixRQUFRO0lBQUUsQ0FBQztFQUM3RztFQUNBLE1BQU1rQixPQUFPLEdBQUdoQixTQUFTLENBQUNHLElBQUksS0FBSyxPQUFPLElBQUtILFNBQVMsQ0FBQ0csSUFBSSxLQUFLLE9BQU8sSUFBSUgsU0FBUyxDQUFDc0IsS0FBSyxLQUFLLFFBQVMsR0FDdEcvQixpQkFBaUIsQ0FBQ1UsR0FBRyxDQUFDUyxJQUFJLEVBQUVWLFNBQVMsQ0FBQ2lCLE1BQU0sQ0FBQyxHQUFHM0IsY0FBYyxDQUFDVyxHQUFHLENBQUNTLElBQUksRUFBRVYsU0FBUyxDQUFDaUIsTUFBTSxDQUFDO0VBQzlGLElBQUlqQixTQUFTLENBQUNHLElBQUksS0FBSyxPQUFPLElBQUlILFNBQVMsQ0FBQ3NCLEtBQUssS0FBSyxRQUFRLEVBQUUsTUFBTUYsa0JBQWtCLENBQUNKLE9BQU8sQ0FBQyxDQUFDLEtBQzdGLElBQUloQixTQUFTLENBQUNHLElBQUksS0FBSyxPQUFPLEVBQUUsTUFBTWQsbUJBQW1CLENBQUMyQixPQUFPLENBQUM7RUFDdkUsSUFBSWhCLFNBQVMsQ0FBQ0csSUFBSSxLQUFLLE9BQU8sRUFBRTtJQUM5QixNQUFNdUIsTUFBTSxHQUFHLE1BQU1WLE9BQU8sQ0FBQ1csUUFBUSxDQUFFQyxJQUFJLElBQUtBLElBQUksWUFBWUMsZ0JBQWdCLElBQUlELElBQUksQ0FBQ0UsSUFBSSxLQUFLLFVBQVUsQ0FBQztJQUM3RyxNQUFNMUMsTUFBTSxDQUFDNEIsT0FBTyxDQUFDLENBQUNlLFdBQVcsQ0FBQy9CLFNBQVMsQ0FBQ2dDLE1BQU0sRUFBRTtNQUFFcEIsT0FBTyxFQUFFVjtJQUFVLENBQUMsQ0FBQztJQUMzRUosUUFBUSxHQUFHNEIsTUFBTSxHQUFHLFlBQVksR0FBRyxNQUFNVixPQUFPLENBQUNpQixVQUFVLENBQUMsQ0FBQztJQUM3RCxPQUFPO01BQUVuQixNQUFNLEVBQUUsUUFBUTtNQUFFbEIsUUFBUSxFQUFFQSxRQUFRLENBQUM4QixNQUFNLEdBQUcsWUFBWSxHQUFHMUIsU0FBUyxDQUFDZ0MsTUFBTSxFQUFFbEMsUUFBUTtJQUFFLENBQUM7RUFDckc7RUFDQSxJQUFJRSxTQUFTLENBQUNHLElBQUksS0FBSyxPQUFPLEVBQUU7SUFDOUIsTUFBTWYsTUFBTSxDQUFDcUIsSUFBSSxDQUFDLE1BQU1PLE9BQU8sQ0FBQ2tCLEtBQUssQ0FBQyxDQUFDLEVBQUU7TUFBRXRCLE9BQU8sRUFBRVY7SUFBVSxDQUFDLENBQUMsQ0FBQ2lDLElBQUksQ0FBQ25DLFNBQVMsQ0FBQ2dDLE1BQU0sQ0FBQztJQUN2RmxDLFFBQVEsR0FBRyxNQUFNa0IsT0FBTyxDQUFDa0IsS0FBSyxDQUFDLENBQUM7SUFDaEMsT0FBTztNQUFFcEIsTUFBTSxFQUFFLFFBQVE7TUFBRWxCLFFBQVEsRUFBRUEsUUFBUSxDQUFDSSxTQUFTLENBQUNnQyxNQUFNLEVBQUVsQyxRQUFRO0lBQUUsQ0FBQztFQUM3RTtFQUNBLFFBQVFFLFNBQVMsQ0FBQ3NCLEtBQUs7SUFDckIsS0FBSyxTQUFTO01BQUUsTUFBTWxDLE1BQU0sQ0FBQzRCLE9BQU8sQ0FBQyxDQUFDTyxXQUFXLENBQUM7UUFBRVgsT0FBTyxFQUFFVjtNQUFVLENBQUMsQ0FBQztNQUFFSixRQUFRLEdBQUcsSUFBSTtNQUFFO0lBQzVGLEtBQUssUUFBUTtNQUFFLE1BQU1WLE1BQU0sQ0FBQzRCLE9BQU8sQ0FBQyxDQUFDUSxVQUFVLENBQUM7UUFBRVosT0FBTyxFQUFFVjtNQUFVLENBQUMsQ0FBQztNQUFFSixRQUFRLEdBQUcsS0FBSztNQUFFO0lBQzNGLEtBQUssU0FBUztNQUFFLE1BQU1WLE1BQU0sQ0FBQzRCLE9BQU8sQ0FBQyxDQUFDb0IsV0FBVyxDQUFDO1FBQUV4QixPQUFPLEVBQUVWO01BQVUsQ0FBQyxDQUFDO01BQUVKLFFBQVEsR0FBRyxJQUFJO01BQUU7SUFDNUYsS0FBSyxVQUFVO01BQUUsTUFBTVYsTUFBTSxDQUFDNEIsT0FBTyxDQUFDLENBQUNxQixZQUFZLENBQUM7UUFBRXpCLE9BQU8sRUFBRVY7TUFBVSxDQUFDLENBQUM7TUFBRUosUUFBUSxHQUFHLEtBQUs7TUFBRTtJQUMvRixLQUFLLFNBQVM7TUFBRSxNQUFNVixNQUFNLENBQUM0QixPQUFPLENBQUMsQ0FBQ3NCLFdBQVcsQ0FBQztRQUFFMUIsT0FBTyxFQUFFVjtNQUFVLENBQUMsQ0FBQztNQUFFSixRQUFRLEdBQUcsSUFBSTtNQUFFO0VBQzlGO0VBQ0FPLE9BQU8sR0FBRyxJQUFJO0VBQ2QsT0FBTztJQUFFUyxNQUFNLEVBQUVULE9BQU8sR0FBRyxRQUFRLEdBQUcsUUFBUTtJQUFFVCxRQUFRLEVBQUVBLFFBQVEsQ0FBQ0ksU0FBUyxDQUFDc0IsS0FBSyxFQUFFeEIsUUFBUTtFQUFFLENBQUM7QUFDakc7QUFFQSxlQUFlc0Isa0JBQWtCQSxDQUFDSixPQUFxQyxFQUFpQjtFQUN0RixNQUFNa0IsS0FBSyxHQUFHLE1BQU1sQixPQUFPLENBQUNrQixLQUFLLENBQUMsQ0FBQztFQUNuQyxJQUFJQSxLQUFLLEtBQUssQ0FBQyxFQUFFLE1BQU0sSUFBSTlCLEtBQUssQ0FBQzhCLEtBQUssR0FBRyx3QkFBd0JBLEtBQUssVUFBVSxHQUFHLHFCQUFxQixDQUFDO0FBQzNHO0FBRUEsT0FBTyxlQUFlSyxZQUFZQSxDQUFDdkMsU0FBb0IsRUFBRUMsR0FBZ0IsRUFBRXVDLElBQTRCLEdBQUcsQ0FBQyxDQUFDLEVBQTRCO0VBQ3RJLElBQUl4QyxTQUFTLENBQUNHLElBQUksS0FBSyxVQUFVLEVBQUU7SUFDakMsSUFBSXFDLElBQUksQ0FBQzlDLGNBQWMsRUFBRSxPQUFPOEMsSUFBSSxDQUFDOUMsY0FBYyxDQUFDTSxTQUFTLENBQUNILFFBQVEsRUFBRUksR0FBRyxFQUFFRCxTQUFTLENBQUN5QyxVQUFVLENBQUM7SUFDbEcsSUFBSUQsSUFBSSxDQUFDRSxLQUFLLEVBQUUsT0FBTy9DLG9CQUFvQixDQUFDSyxTQUFTLENBQUNILFFBQVEsRUFBRUksR0FBRyxFQUFFO01BQUV5QyxLQUFLLEVBQUVGLElBQUksQ0FBQ0UsS0FBSztNQUFFRCxVQUFVLEVBQUV6QyxTQUFTLENBQUN5QyxVQUFVO01BQUVFLGVBQWUsRUFBRUgsSUFBSSxDQUFDSSxvQkFBb0I7TUFBRUMsV0FBVyxFQUFFTCxJQUFJLENBQUNNLG1CQUFtQjtNQUFFQyxTQUFTLEVBQUVQLElBQUksQ0FBQ1E7SUFBa0IsQ0FBQyxDQUFDO0lBQ25QLE9BQU87TUFBRWxDLE1BQU0sRUFBRSxTQUFTO01BQUVsQixRQUFRLEVBQUU7UUFBRUMsUUFBUSxFQUFFRyxTQUFTLENBQUNILFFBQVE7UUFBRW9ELE1BQU0sRUFBRTtNQUFnRDtJQUFFLENBQUM7RUFDbkk7RUFDQSxJQUFJO0lBQUEsSUFBQUMsZUFBQTtJQUFFLE9BQU8sTUFBTW5ELHNCQUFzQixDQUFDQyxTQUFTLEVBQUVDLEdBQUcsR0FBQWlELGVBQUEsR0FBRVYsSUFBSSxDQUFDdEMsU0FBUyxjQUFBZ0QsZUFBQSxjQUFBQSxlQUFBLEdBQUksS0FBTSxDQUFDO0VBQUUsQ0FBQyxDQUN0RixPQUFPQyxLQUFLLEVBQUU7SUFDWixJQUFJbEQsR0FBRyxDQUFDbUQsTUFBTSxDQUFDQyxPQUFPLEVBQUUsTUFBTUMsTUFBTSxDQUFDQyxNQUFNLENBQUMsSUFBSW5ELEtBQUssQ0FBQyw4QkFBOEIsQ0FBQyxFQUFFO01BQUVvRCxJQUFJLEVBQUUsWUFBWTtNQUFFQyxLQUFLLEVBQUVOO0lBQU0sQ0FBQyxDQUFDO0lBQzVILElBQUlBLEtBQUssWUFBWS9DLEtBQUssSUFBSSxrREFBa0QsQ0FBQ3NELElBQUksQ0FBQ1AsS0FBSyxDQUFDUSxPQUFPLENBQUMsRUFBRSxNQUFNUixLQUFLO0lBQ2pILElBQUl0RCxRQUFjLEdBQUdHLFNBQVMsQ0FBQ0csSUFBSSxLQUFLLE1BQU0sR0FBRztNQUFFZ0IsSUFBSSxFQUFFbkIsU0FBUyxDQUFDbUIsSUFBSTtNQUFFRyxLQUFLLEVBQUV0QixTQUFTLENBQUNzQjtJQUFNLENBQUMsR0FDN0Z0QixTQUFTLENBQUNHLElBQUksS0FBSyxLQUFLLEdBQUdILFNBQVMsQ0FBQ1EsT0FBTyxHQUM1Q1IsU0FBUyxDQUFDRyxJQUFJLEtBQUssT0FBTyxJQUFJSCxTQUFTLENBQUNHLElBQUksS0FBSyxPQUFPLEdBQUdILFNBQVMsQ0FBQ2dDLE1BQU0sR0FBR2hDLFNBQVMsQ0FBQ3NCLEtBQUs7SUFDakcsSUFBSXhCLFFBQWMsR0FBR3FELEtBQUssWUFBWS9DLEtBQUssR0FBRytDLEtBQUssQ0FBQ1EsT0FBTyxHQUFHLHlCQUF5QjtJQUN2RixJQUFJO01BQ0YsSUFBSTNELFNBQVMsQ0FBQ0csSUFBSSxLQUFLLEtBQUssRUFBRUwsUUFBUSxHQUFHRyxHQUFHLENBQUNTLElBQUksQ0FBQ0MsR0FBRyxDQUFDLENBQUMsQ0FBQyxLQUNuRCxJQUFJWCxTQUFTLENBQUNHLElBQUksS0FBSyxNQUFNLEVBQUU7UUFBQSxJQUFBeUQscUJBQUE7UUFDbEMsTUFBTTVDLE9BQU8sR0FBR2hCLFNBQVMsQ0FBQ2lCLE1BQU0sR0FBRzFCLGlCQUFpQixDQUFDVSxHQUFHLENBQUNTLElBQUksRUFBRVYsU0FBUyxDQUFDaUIsTUFBTSxDQUFDLEdBQUdoQixHQUFHLENBQUNTLElBQUksQ0FBQ1EsU0FBUyxDQUFDbEIsU0FBUyxDQUFDbUIsSUFBSSxDQUFDO1FBQ3JIckIsUUFBUSxJQUFBOEQscUJBQUEsR0FBSSxNQUFNNUMsT0FBTyxDQUFDNkMsS0FBSyxDQUFDLENBQUMsQ0FBQ3BDLFdBQVcsQ0FBQyxDQUFDLGNBQUFtQyxxQkFBQSxjQUFBQSxxQkFBQSxHQUFLLElBQUk7TUFDMUQsQ0FBQyxNQUFNO1FBQ0wsTUFBTTVDLE9BQU8sR0FBR2hCLFNBQVMsQ0FBQ0csSUFBSSxLQUFLLE9BQU8sSUFBS0gsU0FBUyxDQUFDRyxJQUFJLEtBQUssT0FBTyxJQUFJSCxTQUFTLENBQUNzQixLQUFLLEtBQUssUUFBUyxHQUN0Ry9CLGlCQUFpQixDQUFDVSxHQUFHLENBQUNTLElBQUksRUFBRVYsU0FBUyxDQUFDaUIsTUFBTSxDQUFDLEdBQUczQixjQUFjLENBQUNXLEdBQUcsQ0FBQ1MsSUFBSSxFQUFFVixTQUFTLENBQUNpQixNQUFNLENBQUM7UUFDOUYsSUFBSWpCLFNBQVMsQ0FBQ0csSUFBSSxLQUFLLE9BQU8sRUFBRTtVQUM5QixNQUFNdUIsTUFBTSxHQUFHLE1BQU1WLE9BQU8sQ0FBQ1csUUFBUSxDQUFFQyxJQUFJLElBQUtBLElBQUksWUFBWUMsZ0JBQWdCLElBQUlELElBQUksQ0FBQ0UsSUFBSSxLQUFLLFVBQVUsQ0FBQztVQUM3RyxJQUFJSixNQUFNLEVBQUU3QixRQUFRLEdBQUcsWUFBWTtVQUNuQ0MsUUFBUSxHQUFHNEIsTUFBTSxHQUFHLFlBQVksR0FBRyxNQUFNVixPQUFPLENBQUNpQixVQUFVLENBQUMsQ0FBQztRQUMvRCxDQUFDLE1BQU0sSUFBSWpDLFNBQVMsQ0FBQ0csSUFBSSxLQUFLLE9BQU8sRUFBRUwsUUFBUSxHQUFHLE1BQU1rQixPQUFPLENBQUNrQixLQUFLLENBQUMsQ0FBQyxDQUFDLEtBQ25FLElBQUlsQyxTQUFTLENBQUNzQixLQUFLLEtBQUssU0FBUyxJQUFJdEIsU0FBUyxDQUFDc0IsS0FBSyxLQUFLLFFBQVEsRUFBRXhCLFFBQVEsR0FBRyxNQUFNa0IsT0FBTyxDQUFDOEMsU0FBUyxDQUFDLENBQUMsQ0FBQyxLQUN4RyxJQUFJOUQsU0FBUyxDQUFDc0IsS0FBSyxLQUFLLFNBQVMsSUFBSXRCLFNBQVMsQ0FBQ3NCLEtBQUssS0FBSyxVQUFVLEVBQUV4QixRQUFRLEdBQUcsTUFBTWtCLE9BQU8sQ0FBQytDLFNBQVMsQ0FBQyxDQUFDLENBQUMsS0FDMUdqRSxRQUFRLEdBQUcsTUFBTWtCLE9BQU8sQ0FBQ2dELFNBQVMsQ0FBQyxDQUFDO01BQzNDO0lBQ0YsQ0FBQyxDQUFDLE1BQU0sQ0FBRTtJQUNWLE9BQU87TUFBRWxELE1BQU0sRUFBRSxRQUFRO01BQUVsQixRQUFRLEVBQUVBLFFBQVEsQ0FBQ0MsUUFBUSxFQUFFQyxRQUFRO0lBQUUsQ0FBQztFQUNyRTtBQUNGO0FBRUEsT0FBTyxlQUFlbUUsT0FBT0EsQ0FBQ0MsSUFBVSxFQUFFakUsR0FBZ0IsRUFBRXVDLElBQTRCLEdBQUcsQ0FBQyxDQUFDLEVBQWlCO0VBQzVHLElBQUkwQixJQUFJLENBQUNwQyxJQUFJLEtBQUssUUFBUSxFQUFFO0lBQzFCLElBQUksQ0FBQ1UsSUFBSSxDQUFDMkIsY0FBYyxFQUFFLE1BQU0sSUFBSS9ELEtBQUssQ0FBQyw2Q0FBNkM4RCxJQUFJLENBQUNFLEdBQUcsRUFBRSxDQUFDO0lBQ2xHLE9BQU81QixJQUFJLENBQUMyQixjQUFjLENBQUM7TUFBRUMsR0FBRyxFQUFFRixJQUFJLENBQUNFLEdBQUc7TUFBRUMsSUFBSSxFQUFFSCxJQUFJLENBQUNHLElBQUk7TUFBRUMsTUFBTSxFQUFFSixJQUFJLENBQUNJO0lBQU8sQ0FBQyxFQUFFckUsR0FBRyxFQUFFaUUsSUFBSSxDQUFDRyxJQUFJLENBQUM7RUFDckc7RUFDQSxJQUFJSCxJQUFJLENBQUNwQyxJQUFJLEtBQUssSUFBSSxFQUFFO0lBQ3RCLElBQUlVLElBQUksQ0FBQ2hELFFBQVEsRUFBRSxPQUFPZ0QsSUFBSSxDQUFDaEQsUUFBUSxDQUFDMEUsSUFBSSxDQUFDSyxXQUFXLEVBQUV0RSxHQUFHLENBQUM7SUFDOUQsSUFBSXVDLElBQUksQ0FBQ0UsS0FBSyxFQUFFO01BQ2QsTUFBTThCLE1BQU0sR0FBRyxNQUFNL0Usa0JBQWtCLENBQUN5RSxJQUFJLENBQUNLLFdBQVcsRUFBRXRFLEdBQUcsRUFBRTtRQUFFeUMsS0FBSyxFQUFFRixJQUFJLENBQUNFLEtBQUs7UUFBRStCLFFBQVEsRUFBRWpDLElBQUksQ0FBQ2tDLGFBQWE7UUFBRS9CLGVBQWUsRUFBRUgsSUFBSSxDQUFDbUMsb0JBQW9CO1FBQUVDLHFCQUFxQixFQUFFcEMsSUFBSSxDQUFDb0MscUJBQXFCO1FBQUU5QixtQkFBbUIsRUFBRU4sSUFBSSxDQUFDTSxtQkFBbUI7UUFBRUUsaUJBQWlCLEVBQUVSLElBQUksQ0FBQ1E7TUFBa0IsQ0FBQyxDQUFDO01BQzVTLE9BQU87UUFBRTZCLFVBQVUsRUFBRUwsTUFBTSxDQUFDSyxVQUE2QjtRQUFFQyxJQUFJLEVBQUVOLE1BQU0sQ0FBQ00sSUFBSTtRQUFFQyxLQUFLLEVBQUVQLE1BQU0sQ0FBQ08sS0FBd0I7UUFBRUMsVUFBVSxFQUFFUixNQUFNLENBQUNRO01BQVcsQ0FBQztJQUN2SjtJQUNBLE1BQU0sSUFBSTVFLEtBQUssQ0FBQyw2QkFBNkIsQ0FBQztFQUNoRDtFQUNBLE9BQU8sTUFBTW1DLFlBQVksQ0FBQzJCLElBQUksRUFBRWpFLEdBQUcsRUFBRXVDLElBQUksQ0FBQztBQUM1QztBQUVBLE9BQU8sZUFBZXlDLGVBQWVBLENBQUNWLFdBQW1CLEVBQUUxRSxRQUE0QixFQUFFSSxHQUFnQixFQUFFdUMsSUFBNEIsR0FBRyxDQUFDLENBQUMsRUFBa0o7RUFDNVIsSUFBSSxFQUFDM0MsUUFBUSxhQUFSQSxRQUFRLGVBQVJBLFFBQVEsQ0FBRXFGLElBQUksQ0FBQyxDQUFDLEdBQUUsT0FBTztJQUFFTCxVQUFVLEVBQUUsQ0FBQztNQUFFL0QsTUFBTSxFQUFFLFNBQVM7TUFBRWxCLFFBQVEsRUFBRTtRQUFFcUQsTUFBTSxFQUFFLGlEQUFpRDtRQUFFa0MsTUFBTSxFQUFFO01BQXNDO0lBQUUsQ0FBQyxDQUFDO0lBQUVMLElBQUksRUFBRTtNQUFFUCxXQUFXO01BQUUxRSxRQUFRLEVBQUUsSUFBSTtNQUFFdUYsVUFBVSxFQUFFO0lBQUcsQ0FBQztJQUFFTCxLQUFLLEVBQUU7TUFBRU0sV0FBVyxFQUFFLENBQUM7TUFBRUMsWUFBWSxFQUFFO0lBQUUsQ0FBQztJQUFFTixVQUFVLEVBQUU7RUFBRSxDQUFDO0VBQy9TLElBQUl4QyxJQUFJLENBQUNFLEtBQUssRUFBRSxPQUFPakQsa0JBQWtCLENBQUM4RSxXQUFXLEVBQUV0RSxHQUFHLEVBQUU7SUFBRXlDLEtBQUssRUFBRUYsSUFBSSxDQUFDRSxLQUFLO0lBQUU3QyxRQUFRO0lBQUU0RSxRQUFRLEVBQUVqQyxJQUFJLENBQUNrQyxhQUFhO0lBQUUvQixlQUFlLEVBQUVILElBQUksQ0FBQ21DLG9CQUFvQjtJQUFFQyxxQkFBcUIsRUFBRXBDLElBQUksQ0FBQ29DLHFCQUFxQjtJQUFFOUIsbUJBQW1CLEVBQUVOLElBQUksQ0FBQ00sbUJBQW1CO0lBQUVFLGlCQUFpQixFQUFFUixJQUFJLENBQUNRO0VBQWtCLENBQUMsQ0FBQztFQUNuVCxJQUFJLENBQUNSLElBQUksQ0FBQ2hELFFBQVEsRUFBRSxNQUFNLElBQUlZLEtBQUssQ0FBQyw2QkFBNkIsQ0FBQztFQUNsRSxNQUFNb0UsTUFBTSxHQUFHLE1BQU1oQyxJQUFJLENBQUNoRCxRQUFRLENBQUMrRSxXQUFXLEVBQUV0RSxHQUFHLEVBQUVKLFFBQVEsQ0FBQztFQUM5RCxJQUFJMkUsTUFBTSxLQUFLLElBQUksSUFBSSxPQUFPQSxNQUFNLEtBQUssUUFBUSxJQUFJLENBQUNlLEtBQUssQ0FBQ0MsT0FBTyxDQUFDaEIsTUFBTSxDQUFDLElBQUllLEtBQUssQ0FBQ0MsT0FBTyxDQUFDaEIsTUFBTSxDQUFDSyxVQUFVLENBQUMsRUFBRTtJQUMvRyxNQUFNQSxVQUFVLEdBQUdMLE1BQU0sQ0FBQ0ssVUFBVSxDQUFDWSxNQUFNLENBQUVDLElBQUksSUFBS0EsSUFBSSxLQUFLLElBQUksSUFBSSxPQUFPQSxJQUFJLEtBQUssUUFBUSxJQUFJLENBQUNILEtBQUssQ0FBQ0MsT0FBTyxDQUFDRSxJQUFJLENBQUMsSUFBSSxDQUFDLFFBQVEsRUFBRSxRQUFRLEVBQUUsU0FBUyxDQUFDLENBQUNDLFFBQVEsQ0FBQ0MsTUFBTSxDQUFDRixJQUFJLENBQUM1RSxNQUFNLENBQUMsQ0FBQyxJQUFJLFVBQVUsSUFBSTRFLElBQUksQ0FBaUM7SUFDL08sTUFBTVgsS0FBSyxHQUFHLE9BQU8sSUFBSVAsTUFBTSxJQUFJQSxNQUFNLENBQUNPLEtBQUssS0FBSyxJQUFJLElBQUksT0FBT1AsTUFBTSxDQUFDTyxLQUFLLEtBQUssUUFBUSxJQUFJLENBQUNRLEtBQUssQ0FBQ0MsT0FBTyxDQUFDaEIsTUFBTSxDQUFDTyxLQUFLLENBQUMsR0FBR1AsTUFBTSxDQUFDTyxLQUFLLEdBQTZFO01BQUVNLFdBQVcsRUFBRSxJQUFJO01BQUVDLFlBQVksRUFBRTtJQUFLLENBQUM7SUFDalEsSUFBSU4sVUFBVSxHQUFHLFlBQVksSUFBSVIsTUFBTSxJQUFJLE9BQU9BLE1BQU0sQ0FBQ1EsVUFBVSxLQUFLLFFBQVEsR0FBR1IsTUFBTSxDQUFDUSxVQUFVLEdBQUcsQ0FBQztJQUN4RyxJQUFJYSxLQUFLLEdBQUdyRCxJQUFJLENBQUM5QyxjQUFjLEdBQzNCLE1BQU04QyxJQUFJLENBQUM5QyxjQUFjLENBQUNHLFFBQVEsRUFBRUksR0FBRyxDQUFDLEdBQ3hDdUMsSUFBSSxDQUFDRSxLQUFLLEdBQUcsTUFBTS9DLG9CQUFvQixDQUFDRSxRQUFRLEVBQUVJLEdBQUcsRUFBRTtNQUFFeUMsS0FBSyxFQUFFRixJQUFJLENBQUNFO0lBQU0sQ0FBQyxDQUFDLEdBQzdFO01BQUU1QixNQUFNLEVBQUUsU0FBa0I7TUFBRWxCLFFBQVEsRUFBRTtRQUFFcUQsTUFBTSxFQUFFO01BQWlEO0lBQUUsQ0FBQztJQUMxRyxJQUFJNEMsS0FBSyxDQUFDakcsUUFBUSxLQUFLLElBQUksSUFBSSxPQUFPaUcsS0FBSyxDQUFDakcsUUFBUSxLQUFLLFFBQVEsSUFBSSxDQUFDMkYsS0FBSyxDQUFDQyxPQUFPLENBQUNLLEtBQUssQ0FBQ2pHLFFBQVEsQ0FBQyxFQUFFO01BQ25HLElBQUksWUFBWSxJQUFJaUcsS0FBSyxDQUFDakcsUUFBUSxJQUFJLE9BQU9pRyxLQUFLLENBQUNqRyxRQUFRLENBQUNvRixVQUFVLEtBQUssUUFBUSxFQUFFQSxVQUFVLElBQUlhLEtBQUssQ0FBQ2pHLFFBQVEsQ0FBQ29GLFVBQVU7TUFDNUgsSUFBSSxPQUFPLElBQUlhLEtBQUssQ0FBQ2pHLFFBQVEsSUFBSWlHLEtBQUssQ0FBQ2pHLFFBQVEsQ0FBQ21GLEtBQUssS0FBSyxJQUFJLElBQUksT0FBT2MsS0FBSyxDQUFDakcsUUFBUSxDQUFDbUYsS0FBSyxLQUFLLFFBQVEsSUFBSSxDQUFDUSxLQUFLLENBQUNDLE9BQU8sQ0FBQ0ssS0FBSyxDQUFDakcsUUFBUSxDQUFDbUYsS0FBSyxDQUFDLEVBQUU7UUFBQSxJQUFBZSxrQkFBQSxFQUFBQyxxQkFBQSxFQUFBQyxtQkFBQSxFQUFBQyxxQkFBQTtRQUNsSixNQUFNQyxRQUFRLEdBQUdMLEtBQUssQ0FBQ2pHLFFBQVEsQ0FBQ21GLEtBQWlGO1FBQ2pIQSxLQUFLLENBQUNNLFdBQVcsR0FBR04sS0FBSyxDQUFDTSxXQUFXLEtBQUssSUFBSSxJQUFJYSxRQUFRLENBQUNiLFdBQVcsS0FBSyxJQUFJLEdBQUcsSUFBSSxHQUFHLEVBQUFTLGtCQUFBLEdBQUNmLEtBQUssQ0FBQ00sV0FBVyxjQUFBUyxrQkFBQSxjQUFBQSxrQkFBQSxHQUFJLENBQUMsTUFBQUMscUJBQUEsR0FBS0csUUFBUSxDQUFDYixXQUFXLGNBQUFVLHFCQUFBLGNBQUFBLHFCQUFBLEdBQUksQ0FBQyxDQUFDO1FBQy9JaEIsS0FBSyxDQUFDTyxZQUFZLEdBQUdQLEtBQUssQ0FBQ08sWUFBWSxLQUFLLElBQUksSUFBSVksUUFBUSxDQUFDWixZQUFZLEtBQUssSUFBSSxHQUFHLElBQUksR0FBRyxFQUFBVSxtQkFBQSxHQUFDakIsS0FBSyxDQUFDTyxZQUFZLGNBQUFVLG1CQUFBLGNBQUFBLG1CQUFBLEdBQUksQ0FBQyxNQUFBQyxxQkFBQSxHQUFLQyxRQUFRLENBQUNaLFlBQVksY0FBQVcscUJBQUEsY0FBQUEscUJBQUEsR0FBSSxDQUFDLENBQUM7TUFDdEo7SUFDRjtJQUNBcEIsVUFBVSxDQUFDc0IsSUFBSSxDQUFDTixLQUFLLENBQUM7SUFDdEIsT0FBTztNQUFFaEIsVUFBVTtNQUFFQyxJQUFJLEVBQUUsTUFBTSxJQUFJTixNQUFNLEdBQUdBLE1BQU0sQ0FBQ00sSUFBSSxHQUFXTixNQUFNO01BQUVPLEtBQUs7TUFBRUM7SUFBVyxDQUFDO0VBQ2pHO0VBQ0EsT0FBTztJQUFFSCxVQUFVLEVBQUUsRUFBRTtJQUFFQyxJQUFJLEVBQUVOLE1BQU07SUFBRU8sS0FBSyxFQUFFO01BQUVNLFdBQVcsRUFBRSxJQUFJO01BQUVDLFlBQVksRUFBRTtJQUFLLENBQUM7SUFBRU4sVUFBVSxFQUFFO0VBQUUsQ0FBQztBQUMxRyIsImlnbm9yZUxpc3QiOltdfQ==