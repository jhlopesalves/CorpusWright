/**
 * Keeps the decisions that earlier versions stored in a project beside its cleaning settings.
 *
 * An accepted decision is a removal rule: it joins the settings when the project opens, and it
 * leaves the stored decisions when its rule is removed. Nothing creates new decisions.
 */
import { invoke } from "../ipc";
import { state } from "../../../app/state";
import type { RemovalRule } from "../../../generated/CleaningConfig.js";
import type { RemovalScope } from "../../../generated/RemovalScope.js";
import {
  effectivePersistedDecisionScope,
  emptyRemovalRuleMigrationSummary,
  mergeRemovalRuleMigrationSummaries,
  migrateRepeatedArtifactDecisionRule,
  persistedDecisionRuleId,
  type RemovalRuleMigrationSummary,
} from "./removal-rule-migration.ts";
import { removalRuleDuplicateKey } from "./removal-rule-utils.js";

interface DecisionEntry {
  decision: "accepted" | "dismissed";
  candidate_signature: string;
  candidate_text: string;
  scope: RemovalScope;
  matcher_kind: "literal" | "normalized_line";
  rule_id: string;
  updated_at: string;
}

interface ProjectDecisions {
  version: 1;
  decisions: Record<string, DecisionEntry>;
}

interface LoadedDecisions {
  rootPath: string;
  decisions: ProjectDecisions;
  raw: string;
  queue: Promise<void>;
}
let loadedProject: LoadedDecisions | null = null;

function formatRemovalRuleText(rule: RemovalRule): string {
  if (rule.matcher.kind === "literal") {
    const scopeLabel = (() => {
      switch (rule.scope) {
        case "whole_line": return "Whole line";
        case "page_top": return "Page top";
        case "page_bottom": return "Page bottom";
        case "page_top_or_bottom": return "Page top/bottom";
        default: return "Inline literal";
      }
    })();
    return `${scopeLabel}: ${rule.matcher.text}`;
  }
  if (rule.matcher.kind === "normalized_line") {
    const scopeLabel = (() => {
      switch (rule.scope) {
        case "whole_line": return "Whole-line";
        case "page_top": return "Page top";
        case "page_bottom": return "Page bottom";
        case "page_top_or_bottom": return "Page top/bottom";
        default: return "Anywhere";
      }
    })();
    return `${scopeLabel} family: ${rule.matcher.normalized_key}`;
  }
  return rule.label;
}

interface ParsedProjectDecisions {
  decisions: ProjectDecisions;
  migrationSummary: RemovalRuleMigrationSummary;
  raw: string;
}

function parseProjectDecisions(raw: string): ParsedProjectDecisions {
  const parsed = JSON.parse(raw) as unknown;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Repeated artefact decisions are damaged.");
  }
  const object = parsed as Record<string, unknown>;
  if (object.version !== 1 || object.decisions === null || typeof object.decisions !== "object" || Array.isArray(object.decisions)) {
    throw new Error("Repeated artefact decisions are damaged.");
  }

  const decisions: Record<string, DecisionEntry> = {};
  for (const [candidateId, entry] of Object.entries(object.decisions as Record<string, unknown>)) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Repeated artefact decisions are damaged.");
    const record = entry as Record<string, unknown>;
    const storedDecision = record.decision;
    const matcherKind = record.matcher_kind;
    const scope = record.scope;
    if (
      storedDecision !== "accepted" &&
      storedDecision !== "dismissed" &&
      storedDecision !== "kept" &&
      storedDecision !== "ignored"
    ) {
      throw new Error("Repeated artefact decisions are damaged.");
    }
    if (matcherKind !== "literal" && matcherKind !== "normalized_line") throw new Error("Repeated artefact decisions are damaged.");
    if (
      scope !== "anywhere" &&
      scope !== "whole_line" &&
      scope !== "page_top" &&
      scope !== "page_bottom" &&
      scope !== "page_top_or_bottom"
    ) {
      throw new Error("Repeated artefact decisions are damaged.");
    }
    if (
      typeof record.candidate_signature !== "string" ||
      typeof record.candidate_text !== "string" ||
      typeof record.rule_id !== "string" ||
      typeof record.updated_at !== "string"
    ) {
      throw new Error("Repeated artefact decisions are damaged.");
    }
    decisions[candidateId] = {
      decision: storedDecision === "accepted" ? "accepted" : "dismissed",
      candidate_signature: record.candidate_signature,
      candidate_text: record.candidate_text,
      scope,
      matcher_kind: matcherKind,
      rule_id: record.rule_id,
      updated_at: record.updated_at,
    };
  }

  const projectDecisions = { version: 1 as const, decisions };
  const migrationSummary = mergeRemovalRuleMigrationSummaries(
    Object.entries(decisions)
      .filter(([, entry]) => entry.decision === "accepted")
      .map(([candidateId, entry]) => createRuleFromDecision(candidateId, entry).migrationSummary)
  );
  return { decisions: projectDecisions, migrationSummary, raw };
}

async function loadProjectDecisions(rootPath: string): Promise<ParsedProjectDecisions> {
  const raw = await invoke<string>("load_repeated_artifact_decisions_command", { rootPath });
  return parseProjectDecisions(raw);
}

async function saveProjectDecisions(owner: LoadedDecisions, decisions: ProjectDecisions): Promise<void> {
  const content=JSON.stringify(decisions,null,2);
  await invoke("save_repeated_artifact_decisions_command", {
    rootPath: owner.rootPath, content, expectedContent: owner.raw,
  });
  owner.raw=content;
  owner.decisions=decisions;
}

function effectiveDecisionScope(candidateId: string, entry: DecisionEntry): RemovalScope {
  return effectivePersistedDecisionScope(candidateId, entry);
}

function ruleIdForDecision(candidateId: string, entry: DecisionEntry, scope: RemovalScope): string {
  return persistedDecisionRuleId(candidateId, entry, scope);
}

interface DecisionRuleResult {
  rule: RemovalRule | null;
  migrationSummary: RemovalRuleMigrationSummary;
}

function createRuleFromDecision(candidateId: string, entry: DecisionEntry): DecisionRuleResult {
  const migrated = migrateRepeatedArtifactDecisionRule(candidateId, entry);
  if (migrated.rule) {
    migrated.rule.label = formatRemovalRuleText(migrated.rule);
  }
  return { rule: migrated.rule, migrationSummary: migrated.summary };
}

export async function loadDecisionsForProject(rootPath: string): Promise<RemovalRuleMigrationSummary> {
  const project = state.activeProject;
  loadedProject=null;
  const loaded = await loadProjectDecisions(rootPath);
  if (state.activeProject !== project) return emptyRemovalRuleMigrationSummary();
  const owner: LoadedDecisions={rootPath,decisions:loaded.decisions,raw:loaded.raw,queue:Promise.resolve()};
  loadedProject=owner;
  await syncAcceptedRulesIntoConfig(owner);
  return loaded.migrationSummary;
}

export function clearDecisions(): void {
  loadedProject = null;
}

async function syncAcceptedRulesIntoConfig(owner:LoadedDecisions): Promise<void> {
  if (!state.activeProject || loadedProject!==owner) return;
  const projectDecisions=structuredClone(owner.decisions);

  const existingRuleIds = new Set(state.activeCleaningConfig.removal_rules.map(rule => rule.id));
  const existingRuleKeys = new Set(state.activeCleaningConfig.removal_rules.map(removalRuleDuplicateKey));
  let migratedDecision = false;

  for (const [candidateId, entry] of Object.entries(projectDecisions.decisions)) {
    if (entry.decision !== "accepted") continue;
    const scope = effectiveDecisionScope(candidateId, entry);
    const ruleId = ruleIdForDecision(candidateId, entry, scope);
    if (entry.scope !== scope || entry.rule_id !== ruleId) {
      entry.scope = scope;
      entry.rule_id = ruleId;
      migratedDecision = true;
    }
    const rule = createRuleFromDecision(candidateId, entry).rule;
    if (!rule) continue;
    const ruleKey = removalRuleDuplicateKey(rule);
    if (existingRuleIds.has(rule.id) || existingRuleKeys.has(ruleKey)) continue;
    state.activeCleaningConfig.removal_rules.push(rule);
    existingRuleIds.add(rule.id);
    existingRuleKeys.add(ruleKey);
  }

  if (migratedDecision) {
    await saveProjectDecisions(owner, projectDecisions);
  }
}

export function syncDecisionsWithActiveRules(): Promise<void> {
  if (!state.activeProject) return Promise.resolve();
  const owner=loadedProject;
  if(!owner || owner.rootPath!==state.activeProject.rootPath) return Promise.reject(new Error("Repeated artefact decisions have not been read. Reopen the project."));
  const activeRuleIds = new Set(state.activeCleaningConfig.removal_rules.map(rule => rule.id));
  const save=owner.queue.then(async()=>{
    if(loadedProject!==owner) return;
    const decisions=structuredClone(owner.decisions);
    let changed=false;
    for(const [candidateId,entry] of Object.entries(decisions.decisions)){
      if(entry.decision!=="accepted")continue;
      const scope=effectiveDecisionScope(candidateId,entry);
      if(!activeRuleIds.has(ruleIdForDecision(candidateId,entry,scope))){
        delete decisions.decisions[candidateId];
        changed=true;
      }
    }
    if(changed)await saveProjectDecisions(owner,decisions);
  });
  owner.queue=save.catch(()=>{ /* The caller receives the rejection; a later action may retry. */ });
  return save;
}
