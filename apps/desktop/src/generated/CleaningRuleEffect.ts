import type { PreparationRule } from "./PreparationRule.js";

export type CleaningRuleEffect = { rule: PreparationRule, removed: number, changed: number, texts: number, example: string | null, };
