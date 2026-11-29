import type { LogicalRelation, Proposition } from "../types";
import { getLogicalRelationAuditKey } from "./semanticStructureAudit";
import { evidenceExistsInText } from "./textEvidence";

export type LogicalRelationStatus = "preserved" | "changed" | "omitted" | "uncertain";

export interface LogicalRelationAssessment {
  relationKey: string;
  status: LogicalRelationStatus;
  outputEvidence: string[];
  /** Exact candidate excerpts grounding the relation's from/to endpoints. */
  fromEvidence: string;
  toEvidence: string;
  rationale: string;
  confidence: number;
}

export interface LogicalRelationPreservationReport {
  passed: boolean;
  assessments: LogicalRelationAssessment[];
  issues: string[];
}

/**
 * Validates output-side judgments for every source relation. This is a
 * structural counterpart to proposition assessment: facts may survive while
 * the relation connecting them is reversed, weakened or lost.
 */
export function validateLogicalRelationAssessments(
  candidateText: string,
  propositions: readonly Proposition[],
  input: unknown,
  minimumConfidence = 0.85,
): LogicalRelationPreservationReport {
  const issues: string[] = [];
  if (!Array.isArray(input)) {
    return { passed: false, assessments: [], issues: ["Ожидался массив оценок логических связей."] };
  }

  const relations = new Map<string, LogicalRelation>();
  for (const proposition of propositions) {
    for (const relation of proposition.relations) {
      relations.set(getLogicalRelationAuditKey(relation), relation);
    }
  }

  const byKey = new Map<string, LogicalRelationAssessment[]>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      issues.push("Оценка логической связи должна быть объектом.");
      continue;
    }
    const item = raw as Record<string, unknown>;
    if (typeof item.relationKey !== "string" || !relations.has(item.relationKey)) {
      issues.push("Оценка ссылается на неизвестную логическую связь.");
      continue;
    }
    if (!["preserved", "changed", "omitted", "uncertain"].includes(String(item.status))) {
      issues.push(`Для связи ${item.relationKey} указан неизвестный статус.`);
      continue;
    }
    if (!Array.isArray(item.outputEvidence) ||
        !item.outputEvidence.every((value) => typeof value === "string") ||
        typeof item.fromEvidence !== "string" || !item.fromEvidence.trim() ||
        typeof item.toEvidence !== "string" || !item.toEvidence.trim() ||
        typeof item.rationale !== "string" || !item.rationale.trim() ||
        typeof item.confidence !== "number" || !Number.isFinite(item.confidence) ||
        item.confidence < 0 || item.confidence > 1) {
      issues.push(`Оценка связи ${item.relationKey} имеет некорректные доказательства или confidence.`);
      continue;
    }
    const assessment: LogicalRelationAssessment = {
      relationKey: item.relationKey,
      status: item.status as LogicalRelationStatus,
      outputEvidence: [...item.outputEvidence] as string[],
      fromEvidence: item.fromEvidence.trim(),
      toEvidence: item.toEvidence.trim(),
      rationale: item.rationale.trim(),
      confidence: item.confidence,
    };
    const list = byKey.get(assessment.relationKey) ?? [];
    list.push(assessment);
    byKey.set(assessment.relationKey, list);
  }

  const assessments: LogicalRelationAssessment[] = [];
  for (const relationKey of relations.keys()) {
    const matches = byKey.get(relationKey) ?? [];
    if (matches.length !== 1) {
      issues.push(matches.length === 0
        ? `Для логической связи ${relationKey} отсутствует оценка.`
        : `Для логической связи ${relationKey} получено несколько оценок.`);
      continue;
    }
    const assessment = matches[0];
    const evidenceIsGrounded = assessment.outputEvidence.every((evidence) =>
      evidenceExistsInText(candidateText, evidence));
    const fromIsGrounded = evidenceExistsInText(candidateText, assessment.fromEvidence);
    const toIsGrounded = evidenceExistsInText(candidateText, assessment.toEvidence);
    if (!evidenceIsGrounded || !fromIsGrounded || !toIsGrounded) {
      issues.push(`Связь ${relationKey}: доказательство или один из концов связи отсутствует в точном тексте кандидата.`);
    }

    // For explicit Russian causal conjunctions, independently verify which
    // endpoint is the cause and which is the effect. A model's "preserved"
    // label alone is not sufficient when the conjunction reverses direction.
    const relation = relations.get(relationKey)!;
    if (assessment.status === "preserved" && (relation.kind === "cause" || relation.kind === "effect") &&
        fromIsGrounded && toIsGrounded) {
      const fromAt = candidateText.indexOf(assessment.fromEvidence);
      const toAt = candidateText.indexOf(assessment.toEvidence);
      const forwardCues = ["поэтому", "вследствие чего", "вследствие этого", "в результате чего", "так что", "по этой причине"];
      const backwardCues = ["поскольку", "потому что", "так как", "ибо"];
      const causeAt = relation.kind === "cause" ? fromAt : toAt;
      const effectAt = relation.kind === "cause" ? toAt : fromAt;
      const left = Math.min(causeAt, effectAt);
      const right = Math.max(causeAt, effectAt);
      // Only inspect the text between these two grounded endpoints. A causal
      // marker elsewhere in the candidate must not affect this relation.
      const between = candidateText.slice(left, right).toLocaleLowerCase("ru-RU");
      const hasCue = (cues: string[]) => cues.some((cue) => between.includes(cue));
      const hasForwardCue = hasCue(forwardCues);
      const hasBackwardCue = hasCue(backwardCues);
      const forwardPreserved = causeAt < effectAt && hasForwardCue && !hasBackwardCue;
      const backwardPreserved = effectAt < causeAt && hasBackwardCue && !hasForwardCue;
      const hasExplicitCue = hasForwardCue || hasBackwardCue;
      if (hasExplicitCue && !forwardPreserved && !backwardPreserved) {
        issues.push(`Связь ${relationKey}: причинный маркер между связанными положениями противоречит исходному направлению.`);
      }
    }
    if (assessment.status !== "preserved") {
      issues.push(`Логическая связь ${relationKey} имеет статус «${assessment.status}»: ${assessment.rationale}`);
    } else if (assessment.confidence < minimumConfidence) {
      issues.push(`Уверенность сохранения связи ${relationKey} ниже порога ${minimumConfidence}.`);
    } else if (assessment.outputEvidence.length === 0) {
      issues.push(`Сохранённая связь ${relationKey} не имеет текстового доказательства.`);
    }
    assessments.push(assessment);
  }

  for (const key of byKey.keys()) {
    if (!relations.has(key)) issues.push(`Получена лишняя оценка неизвестной связи ${key}.`);
  }

  return { passed: issues.length === 0, assessments, issues };
}
