import { buildFactInventory } from "../semantic/factInventory";
import { analyzeStyleDNA } from "./styleDNAAnalyzer";
import { createDonorStyleBaseline } from "./donorBaseline";
import { evaluateCandidate } from "./candidateEvaluator";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Candidate evaluator self-test failed: ${message}`);
}
function corpus(): string {
  return Array.from({ length: 20 }, () =>
    "И тогда автор подробно объяснил обстоятельства, поскольку они имели особенное значение. Однако затем повествование продолжилось."
  ).join("\n\n");
}
function profile(text: string) {
  return analyzeStyleDNA(text, { minWordsForReliableProfile: 100, minSentencesForReliableProfile: 10 });
}

export function runCandidateEvaluatorSelfTests(): { passed: number; names: string[] } {
  const names: string[] = [];
  const sourceText = Array.from({ length: 20 }, () =>
    "Священник посетил общину и внимательно выслушал людей. После встречи он записал важные обстоятельства."
  ).join("\n\n");
  const donorText = corpus();
  const outputText = donorText;
  const donorProfile = profile(donorText);
  const created = createDonorStyleBaseline(donorProfile, donorText);
  assert(created.ok && !!created.baseline, "donor baseline fixture is created");
  const baseline = created.baseline!;
  const inventory = buildFactInventory(sourceText);

  const accepted = evaluateCandidate({
    candidateId: "same-text",
    sourceText,
    outputText,
    inventory,
    propositionAssessments: [],
    donorBaseline: baseline,
    candidateProfile: profile(outputText),
  });
  assert(accepted.disposition === "accepted" && accepted.admissible, "semantically preserved candidate with measurable form transfer is admissible");
  names.push("semantic and form-transfer gates both pass");

  const copiedSource = evaluateCandidate({
    candidateId: "copied-source",
    sourceText,
    outputText: sourceText,
    inventory,
    propositionAssessments: [],
    donorBaseline: baseline,
    candidateProfile: profile(sourceText),
  }, { minimumStyleScore: 0, minimumStyleConfidence: 0, styleIntensity: 5 });
  assert(copiedSource.disposition === "needs-review" && !copiedSource.admissible &&
    copiedSource.warnings.some((warning) => warning.includes("Ключевые показатели переноса формы")),
    "a high semantic/style score must not auto-accept a source-copy candidate");
  names.push("source-copy and weak form-transfer metrics block automatic acceptance");

  const shortDonorText = "Слишком короткий текст.";
  const shortDonorProfile = analyzeStyleDNA(shortDonorText);
  const shortDonorBaseline = createDonorStyleBaseline(shortDonorProfile, shortDonorText);
  assert(shortDonorBaseline.ok && !!shortDonorBaseline.baseline, "short donor baseline is available");
  const shortDonorEvaluation = evaluateCandidate({
    candidateId: "short-donor", sourceText, outputText, inventory,
    propositionAssessments: [], donorBaseline: shortDonorBaseline.baseline!,
    candidateProfile: profile(outputText),
  });
  assert(shortDonorEvaluation.disposition === "needs-review" && !shortDonorEvaluation.admissible,
    "a short donor must never permit automatic acceptance of a style-transfer result");
  assert(shortDonorEvaluation.warnings.some((warning) => warning.includes("стилевое сходство") || warning.includes("слишком мал")),
    "short donor acceptance must disclose reduced style confidence");
  names.push("short donor requires manual review and blocks automatic acceptance");

  const limitedDonorText = Array.from({ length: 16 }, () =>
    "Во-первых, автор последовательно рассматривает важные обстоятельства и показывает их значение для общего рассуждения, поскольку каждое положение связано с последующим объяснением и требует особого внимания."
  ).join(" ");
  const limitedDonorProfile = analyzeStyleDNA(limitedDonorText, {
    minWordsForReliableProfile: 500,
    minSentencesForReliableProfile: 25,
  });
  const limitedDonor = createDonorStyleBaseline(limitedDonorProfile, limitedDonorText);
  assert(limitedDonor.ok && !!limitedDonor.baseline && limitedDonor.baseline.profile.status !== "sufficient",
    "a 16-sentence donor below the 500-word threshold must remain limited");
  const limitedDonorEvaluation = evaluateCandidate({
    candidateId: "limited-donor",
    sourceText: limitedDonorText,
    outputText: limitedDonorText,
    inventory: buildFactInventory(limitedDonorText),
    propositionAssessments: [],
    donorBaseline: limitedDonor.baseline!,
    candidateProfile: analyzeStyleDNA(limitedDonorText, {
      minWordsForReliableProfile: 500,
      minSentencesForReliableProfile: 25,
    }),
  });
  assert(limitedDonorEvaluation.disposition === "needs-review" && !limitedDonorEvaluation.admissible,
    "a donor with 16 sentences and fewer than 500 words must never be auto-accepted");
  names.push("limited donor corpus (16 sentences) cannot receive automatic acceptance");

  const sourceWithNumber = `В 1912 году. ${sourceText}`;
  const missingNumberOutput = sourceText;
  const semanticFailure = evaluateCandidate({
    candidateId: "lost-number",
    sourceText: sourceWithNumber,
    outputText: missingNumberOutput,
    inventory: buildFactInventory(sourceWithNumber),
    propositionAssessments: [],
    donorBaseline: baseline,
    candidateProfile: profile(missingNumberOutput),
  });
  assert(semanticFailure.disposition === "rejected" && !semanticFailure.admissible,
    "semantic anchor loss rejects a candidate regardless of style score");
  names.push("semantic failure is an absolute gate");

  const shortOutput = "Короткий текст.";
  const review = evaluateCandidate({
    candidateId: "short",
    sourceText: shortOutput,
    outputText: shortOutput,
    inventory: buildFactInventory(shortOutput),
    propositionAssessments: [],
    donorBaseline: baseline,
    candidateProfile: analyzeStyleDNA(shortOutput),
  });
  assert(review.disposition === "needs-review" && !review.admissible,
    "insufficient style evidence requires review instead of a fabricated score");
  names.push("insufficient style evidence requires review");

  const alteredBaseline = {
    ...baseline,
    profile: { ...baseline.profile, confidence: Math.max(0, baseline.profile.confidence - 0.1) },
  };
  const tampered = evaluateCandidate({
    candidateId: "tampered-baseline",
    sourceText,
    outputText,
    inventory,
    propositionAssessments: [],
    donorBaseline: alteredBaseline,
    candidateProfile: profile(outputText),
  });
  assert(tampered.disposition === "rejected", "mutated donor baseline is rejected");
  names.push("baseline integrity is mandatory");

  const wrongProfile = profile(sourceText + " Дополнительное предложение.");
  const fingerprintMismatch = evaluateCandidate({
    candidateId: "wrong-profile",
    sourceText,
    outputText,
    inventory,
    propositionAssessments: [],
    donorBaseline: baseline,
    candidateProfile: wrongProfile,
  });
  assert(fingerprintMismatch.disposition === "rejected", "candidate profile must describe the exact output text");
  names.push("candidate profile text binding");

  const propSpanText = "И тогда автор подробно объяснил обстоятельства";
  const propSource = `${propSpanText}.`;
  const propCandidate = "Рассказчик изложил события в деталях.";
  const propInventory = {
    ...inventory,
    sourceLength: propSource.length,
    sourceFingerprint: buildFactInventory(propSource).sourceFingerprint,
    anchors: [],
    propositions: [{
      id: "p-evidence",
      summary: "Автор объяснил обстоятельства",
      sourceSpan: { start: 0, end: propSpanText.length, text: propSpanText },
      subject: "автор",
      predicate: "объяснил",
      object: "обстоятельства",
      polarity: "positive" as const,
      qualifications: [],
      relations: [],
      mandatory: true,
    }],
  };
  const ungroundedPropEvidence = evaluateCandidate({
    candidateId: "ungrounded-prop-evidence",
    sourceText: propSource,
    outputText: propCandidate,
    inventory: propInventory,
    propositionAssessments: [{
      propositionId: "p-evidence",
      status: "preserved",
      outputEvidence: [propSpanText],
      rationale: "Цитата взята из исходника, а не из кандидата.",
      confidence: 0.96,
    }],
    donorBaseline: baseline,
    candidateProfile: profile(propCandidate),
  });
  assert(ungroundedPropEvidence.disposition === "rejected" && !ungroundedPropEvidence.semanticReport.passed,
    "candidate evaluator must reject proposition evidence missing from outputText");
  names.push("reject ungrounded proposition evidence in candidate gate");

  return { passed: names.length, names };
}
