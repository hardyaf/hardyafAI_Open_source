/** Map the existing app preference to the native reasoning level. */
export const mainReasoningLevels = {
  fast: "low",
  middle: "medium",
  high: "high",
} as const;

export type ContextMode = keyof typeof mainReasoningLevels;

// Explicitly restore the 128K base model when leaving Extra High.
export const mainReasoningModel = "strata/qwen4-35b-a3b";
export const mainExtraHighReasoningModel = "strata/qwen4-35b-a3b-256k";
