import test from "node:test";
import assert from "node:assert/strict";
import { mainExtraHighReasoningModel, mainReasoningLevels, mainReasoningModel } from "../src/context-profiles.ts";
import { parseMessageTaskContext } from "../src/request-context.ts";

test("reasoning presets preserve the admission field and use the same weights for both windows", () => {
  assert.deepEqual(mainReasoningLevels, { fast: "low", middle: "medium", high: "high" });
  assert.equal(mainReasoningModel, "strata/qwen4-35b-a3b");
  assert.equal(mainExtraHighReasoningModel, "strata/qwen4-35b-a3b-256k");
  for (const contextMode of ["fast", "middle", "high"]) {
    assert.equal(parseMessageTaskContext({ contextMode }).contextMode, contextMode);
  }
  assert.equal(parseMessageTaskContext({}).contextMode, undefined);
  assert.throws(() => parseMessageTaskContext({ contextMode: "hosted" }));
});
