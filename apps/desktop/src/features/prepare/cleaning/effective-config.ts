import type { CleaningConfig } from "../../../generated/CleaningConfig.js";
import { state } from "../../../app/state";
import { cloneRemovalRules } from "./removal-rule-utils.js";

export function effectiveCleaningConfig(): CleaningConfig {
  const base = state.activeCleaningConfig;
  const config: CleaningConfig = {
    ...base,
    remove_patterns: [...base.remove_patterns],
    removal_rules: cloneRemovalRules(base.removal_rules),
    replace_patterns: base.replace_patterns.map(rule => ({ ...rule })),
  };
  delete config.prepare_exclusions_digest;
  const digest = state.activeProject?.prepareExclusionsDigest;
  if (digest) config.prepare_exclusions_digest = digest;
  return config;
}
