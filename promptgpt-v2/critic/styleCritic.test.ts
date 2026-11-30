import { buildFactInventory } from "../semantic/factInventory";
import { analyzeStyleDNA } from "../style/styleDNAAnalyzer";
import { createDonorStyleBaseline } from "../style/donorBaseline";
import { buildStyleCriticPrompt, runStyleCritic, DONOR_CONFIRMED_IRREGULARITY_FEATURE_ID } from "./styleCritic";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Style critic self-test failed: ${message}`);
}
function donorText(): string {
  return Array.from({ length: 24 }, () =>
    "И тогда автор подробно объяснил обстоятельства, поскольку они имели особенное значение. Однако затем повествование продолжилось, и мысль получила дальнейшее развитие."
  ).join("\n\n");
}

export async function runStyleCriticSelfTests(): Promise<{ passed: number; names: string[] }> {
  const names: string[] = [];
  const donorProfile = analyzeStyleDNA(donorText(), {
    minWordsForReliableProfile: 100, minSentencesForReliableProfile: 10, maxEvidencePerFeature: 3,
  });
  const created = createDonorStyleBaseline(donorProfile);
  assert(created.ok && !!created.baseline, "donor baseline is available");
  const baseline = created.baseline!;
  const sourceText = "В 1912 году автор описал событие.";
  const candidateText = "Автор описал событие в 1912 году.";
  const inventory = buildFactInventory(sourceText);
  const feature = baseline.profile.features.find((item) => item.evidence.length > 0);
  assert(!!feature, "donor feature has source evidence");
  const donorExcerpt = feature!.evidence[0].excerpt;
  const span = { start: 0, end: 6, text: candidateText.slice(0, 6) };

  const valid = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() {
      return JSON.stringify({
        styleFidelityScore: 88, naturalnessScore: 91,
        issues: [{
          id: "issue-1", type: "syntax-mismatch", severity: "warning",
          outputSpan: span, donorFeatureId: feature!.id,
          donorEvidenceExcerpt: donorExcerpt,
          rationale: "Порядок частей отличается от подтверждённого образца.",
          suggestedChange: "Проверить возможность перестройки порядка частей.",
          affectedPropositionIds: [],
        }],
      });
    } },
  });
  assert(valid.issues.length === 1 && valid.issues[0].donorFeatureId === feature!.id,
    "critic accepts an issue tied to exact donor evidence");
  names.push("evidence-grounded critic response");

  const invalidQuote = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() {
      return JSON.stringify({
        styleFidelityScore: 90, naturalnessScore: 90,
        issues: [{
          id: "bad-quote", type: "rhythm-mismatch", severity: "warning",
          outputSpan: span, donorFeatureId: feature!.id,
          donorEvidenceExcerpt: "цитата, которой нет в донорском тексте",
          rationale: "Нет подтверждения.", suggestedChange: "Не применять.",
          affectedPropositionIds: [],
        }],
      });
    } },
  }).then(() => false).catch(() => true);
  assert(invalidQuote, "invented donor evidence is rejected");
  names.push("fabricated donor quote rejection");

  const invalidSpan = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() {
      return JSON.stringify({
        styleFidelityScore: 90, naturalnessScore: 90,
        issues: [{
          id: "bad-span", type: "syntax-mismatch", severity: "warning",
          outputSpan: { start: 0, end: 6, text: "WRONG!" },
          donorFeatureId: feature!.id, donorEvidenceExcerpt: donorExcerpt,
          rationale: "Проверка.", suggestedChange: "Изменить.", affectedPropositionIds: [],
        }],
      });
    } },
  }).then(() => false).catch(() => true);
  assert(invalidSpan, "stale or fabricated candidate spans are rejected");
  names.push("exact candidate span validation");

  const lowScores = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() { return JSON.stringify({ styleFidelityScore: 50, naturalnessScore: 60, issues: [] }); } },
  });
  assert(!lowScores.passed, "low style and naturalness scores do not pass critic");
  names.push("critic threshold enforcement");

  const wrongInventory = { ...inventory, sourceFingerprint: "tampered" };
  const inventoryGuard = await runStyleCritic({
    sourceText, candidateText, inventory: wrongInventory, donorBaseline: baseline,
    adapter: { async review() { throw new Error("must not call model"); } },
  }).then(() => false).catch(() => true);
  assert(inventoryGuard, "critic refuses an inventory from a different source");
  names.push("immutable source inventory guard");

  const validPayload = JSON.stringify({
    styleFidelityScore: 86,
    naturalnessScore: 89,
    issues: [{
      id: "issue-md", type: "syntax-mismatch", severity: "warning",
      outputSpan: span, donorFeatureId: feature!.id,
      donorEvidenceExcerpt: donorExcerpt,
      rationale: "Порядок частей отличается от подтверждённого образца.",
      suggestedChange: "Перестроить порядок слов.",
      affectedPropositionIds: [],
    }],
  });

  const fenced = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() { return "```json\n" + validPayload + "\n```"; } },
  });
  assert(fenced.issues.length === 1 && fenced.issues[0].id === "issue-md",
    "critic must parse JSON wrapped in markdown fences");

  const withBom = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() { return `\uFEFF${validPayload}`; } },
  });
  assert(withBom.issues.length === 1 && withBom.issues[0].id === "issue-md",
    "critic must parse JSON prefixed with UTF-8 BOM");

  const malformed = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() { return "{broken"; } },
  }).then(() => false).catch(() => true);
  assert(malformed, "critic must reject malformed JSON");

  const empty = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() { return "   "; } },
  }).then(() => false).catch(() => true);
  assert(empty, "critic must reject empty model responses");

  const wrongShape = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: { async review() { return "[]"; } },
  }).then(() => false).catch(() => true);
  assert(wrongShape, "critic must still reject non-object JSON payloads");
  names.push("resilient JSON parsing with strict structural validation");

  const shiftedSpanResult = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: {
      async review() {
        return JSON.stringify({
          styleFidelityScore: 85,
          naturalnessScore: 88,
          issues: [{
            id: "issue-shifted",
            type: "syntax-mismatch",
            severity: "warning",
            outputSpan: { start: 12, end: 20, text: "описал событие" },
            donorFeatureId: feature!.id,
            donorEvidenceExcerpt: donorExcerpt,
            rationale: "Порядок слов отличается от донорского.",
            suggestedChange: "Переставить обстоятельства.",
            affectedPropositionIds: [],
          }],
        });
      },
    },
  });
  const expectedOffset = candidateText.indexOf("описал событие");
  assert(
    shiftedSpanResult.issues.length === 1 &&
    shiftedSpanResult.issues[0].outputSpan.start === expectedOffset &&
    shiftedSpanResult.issues[0].outputSpan.end === expectedOffset + "описал событие".length,
    "critic must anchor verbatim candidate quotes even when model offsets are imprecise",
  );
  names.push("anchor verbatim critic span offsets");

  const irregularDonorText = donorText() + "\n\nОн обруживает эту особенность в тексте.";
  const irregularProfile = analyzeStyleDNA(irregularDonorText, {
    minWordsForReliableProfile: 100, minSentencesForReliableProfile: 10,
  });
  const irregularBaseline = createDonorStyleBaseline(irregularProfile, irregularDonorText);
  assert(irregularBaseline.ok && !!irregularBaseline.baseline, "donor with a spelling irregularity creates a baseline");
  const criticPrompt = buildStyleCriticPrompt({
    sourceText, candidateText, inventory, donorBaseline: irregularBaseline.baseline!,
  });
  assert(criticPrompt.includes("обруживает"), "critic receives the exact donor spelling irregularity");
  assert(criticPrompt.includes("unnatural-construction") && criticPrompt.includes("не выравнивай текст до школьной нормы"), "critic is instructed not to penalize donor-grounded irregularities");
  assert(
    criticPrompt.includes('"corpusSummary"') && criticPrompt.includes('"absentDonorTraits"'),
    "critic prompt must expose corpusSummary and absentDonorTraits",
  );
  assert(
    criticPrompt.includes('"examples"') && criticPrompt.includes("обруживает"),
    "critic must receive exact evidence excerpts for observed donor irregularities",
  );
  const inheritedCandidate = "Он обруживает эту особенность.";
  const inheritedSpan = { start: 0, end: inheritedCandidate.length, text: inheritedCandidate };
  const inheritedResult = await runStyleCritic({
    sourceText, candidateText: inheritedCandidate, inventory, donorBaseline: irregularBaseline.baseline!,
    adapter: { async review() {
      return JSON.stringify({
        styleFidelityScore: 88, naturalnessScore: 25,
        issues: [{
          id: "inherited-typo", type: "unnatural-construction", severity: "blocking",
          outputSpan: inheritedSpan, donorFeatureId: DONOR_CONFIRMED_IRREGULARITY_FEATURE_ID,
          donorEvidenceExcerpt: "обруживает эту особенность",
          rationale: "Та же орфографическая шероховатость подтверждена донором.",
          suggestedChange: "Исправить написание.", affectedPropositionIds: [],
        }],
      });
    } },
  });
  assert(inheritedResult.passed && inheritedResult.issues[0].severity === "info",
    "donor-confirmed spelling irregularities are retained as info and cannot block the critic");
  assert(inheritedResult.warnings.some((warning) => warning.includes("не блокируют результат")),
    "donor-confirmed irregularities are explicitly reported as preserved");
  names.push("donor-confirmed irregularities are non-blocking");

  const connectorDonorText = donorText() + "\nТем не менее, автор сохраняет эту особенность.";
  const connectorProfile = analyzeStyleDNA(connectorDonorText, {
    minWordsForReliableProfile: 100, minSentencesForReliableProfile: 10,
  });
  const connectorBaseline = createDonorStyleBaseline(connectorProfile, connectorDonorText);
  assert(connectorBaseline.ok && !!connectorBaseline.baseline, "connector donor baseline is available");
  const connectorSource = "Тем не менее, автор описал событие.";
  const connectorPrompt = buildStyleCriticPrompt({
    sourceText: connectorSource,
    candidateText: "Тем не менее, автор событие описал.",
    inventory: buildFactInventory(connectorSource),
    donorBaseline: connectorBaseline.baseline!,
  });
  assert(
    !connectorPrompt.includes("чуждые донору реферативно-канцелярские обороты") &&
    connectorPrompt.toLocaleLowerCase("ru-RU").includes("не объявляй оборот чуждым донору"),
    "critic must not flag a source connector that is also attested in the donor",
  );
  const wsExcerpt = donorExcerpt.replace(/\s+/gu, "  ");
  const wsNormalizedResult = await runStyleCritic({
    sourceText, candidateText, inventory, donorBaseline: baseline,
    adapter: {
      async review() {
        return JSON.stringify({
          styleFidelityScore: 84,
          naturalnessScore: 88,
          issues: [{
            id: "issue-ws",
            type: "syntax-mismatch",
            severity: "warning",
            outputSpan: span,
            donorFeatureId: feature!.id,
            donorEvidenceExcerpt: wsExcerpt,
            rationale: "Отличается от образца.",
            suggestedChange: "Сблизить порядок слов.",
            affectedPropositionIds: [],
          }],
        });
      },
    },
  });
  assert(
    wsNormalizedResult.issues.length === 1 && wsNormalizedResult.issues[0].id === "issue-ws",
    "critic must tolerate harmless internal whitespace normalization in donorEvidenceExcerpt",
  );
  names.push("critic corpusSummary context and whitespace-tolerant excerpt grounding");

  const typoCandidate = "Автор — как и «всё» остальное — описал событие в 1912 году.";
  const typoResult = await runStyleCritic({
    sourceText,
    candidateText: typoCandidate,
    inventory,
    donorBaseline: baseline,
    adapter: {
      async review() {
        return JSON.stringify({
          styleFidelityScore: 85,
          naturalnessScore: 88,
          issues: [{
            id: "issue-typo",
            type: "punctuation-mismatch",
            severity: "warning",
            outputSpan: { start: 0, end: 10, text: 'Автор - как и "все" остальное' },
            donorFeatureId: feature!.id,
            donorEvidenceExcerpt: donorExcerpt,
            rationale: "Тире и кавычки.",
            suggestedChange: "Проверить конструкцию.",
            affectedPropositionIds: [],
          }],
        });
      },
    },
  });
  assert(
    typoResult.issues.length === 1 &&
    typoResult.issues[0].outputSpan.text === "Автор — как и «всё» остальное",
    "critic must resolve typographic quote, dash, and ё/е variations to exact candidate slice",
  );
  names.push("typographic equivalence span anchoring");


  const roughnessPrompt = buildStyleCriticPrompt({
    sourceText,
    candidateText: "В таком устройстве усматривается единственно возможный вектор.",
    inventory,
    donorBaseline: baseline,
  });
  assert(
    roughnessPrompt.includes("цель — не литературная гладкость") &&
      roughnessPrompt.includes("тяжеловесност") &&
      roughnessPrompt.includes("не улучшай его"),
    "critic prompt must prioritize donor-specific roughness over generic literary polish",
  );
  names.push("donor-specific authorial roughness takes priority over literary polish");

  const lowNaturalness = await runStyleCritic({
    sourceText,
    candidateText,
    inventory,
    donorBaseline: baseline,
    adapter: {
      async review() {
        return JSON.stringify({
          styleFidelityScore: 84,
          naturalnessScore: 20,
          issues: [],
        });
      },
    },
  });
  assert(
    lowNaturalness.passed,
    "a low diagnostic naturalness score must not block a candidate that meets donor-style fidelity and has no grounded repair issues",
  );
  assert(
    lowNaturalness.warnings.some((warning) => warning.includes("авторская шероховатость")),
    "low naturalness must remain visible as a diagnostic warning",
  );
  names.push("naturalness remains diagnostic and does not override donor-style fidelity");

  return { passed: names.length, names };
}
