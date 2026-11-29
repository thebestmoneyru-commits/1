import { computeWordTrigramOverlap } from "./textOverlap";
import { countWords, splitParagraphs, tokenize } from "./tokenizer";

export interface StyleTransferQualityGateInput {
  sourceText: string;
  donorText: string;
  outputText: string;
  styleIntensity?: number;
  /** Require donor-specific openers/connectors only when the donor corpus is reliable. */
  requireDonorAdoption?: boolean;
}

export interface StyleTransferQualityGateResult {
  passed: boolean;
  requiresDeepRewrite: boolean;
  issues: string[];
  metrics: {
    trigramOverlapPct: number;
    sourceOpenerOverlapPct: number;
    bigramNoveltyPct: number;
    wordRatio: number;
    donorOpenerMatches: number;
    donorOpenerTypes: number;
    donorConnectorMatches: number;
    donorConnectorTypes: number;
    finalParagraphOverlapPct: number;
  };
}

const DONOR_CONNECTORS = [
  "во-первых", "во-вторых", "в-третьих", "прежде всего", "более того",
  "кроме того", "тем не менее", "вместе с тем", "в свою очередь",
  "таким образом", "следовательно", "поскольку", "однако", "впрочем",
  "напротив", "собственно", "именно поэтому", "потому что", "так как",
  "то есть", "иначе говоря", "например",
];

function words(text: string): string[] {
  return tokenize(text).filter((token) => token.kind === "word").map((token) => token.normalized);
}

function openers(text: string): string[] {
  return splitParagraphs(text)
    .flatMap((paragraph) => paragraph.sentences)
    .map((sentence) => sentence.words.slice(0, 2).map((word) => word.normalized).join(" "))
    .filter((value) => value.length >= 3);
}

function bigramNovelty(sourceText: string, outputText: string): number {
  const sourceWords = words(sourceText);
  const outputWords = words(outputText);
  if (sourceWords.length < 2 || outputWords.length < 2) return 0;
  const sourcePairs = new Set<string>();
  for (let i = 0; i < sourceWords.length - 1; i++) {
    sourcePairs.add(sourceWords[i] + " " + sourceWords[i + 1]);
  }
  let shared = 0;
  for (let i = 0; i < outputWords.length - 1; i++) {
    if (sourcePairs.has(outputWords[i] + " " + outputWords[i + 1])) shared++;
  }
  return (1 - shared / (outputWords.length - 1)) * 100;
}

/**
 * Automatic acceptance requires both a good global DNA score and visible
 * form transfer. Warnings are review-only: the draft remains available, but
 * a weak form rewrite must not be labelled accepted.
 */
export function evaluateStyleTransferQualityGate(
  input: StyleTransferQualityGateInput,
): StyleTransferQualityGateResult {
  const intensity = Math.max(1, Math.min(5, Math.round(input.styleIntensity ?? 5)));
  const sourceText = input.sourceText ?? "";
  const donorText = input.donorText ?? "";
  const outputText = input.outputText ?? "";
  const issues: string[] = [];
  let requiresDeepRewrite = false;

  const trigramOverlapPct = computeWordTrigramOverlap(sourceText, outputText) * 100;
  const maxAllowedTrigram = intensity >= 5 ? 16 : intensity >= 4 ? 22 : 35;
  if (trigramOverlapPct > maxAllowedTrigram + 14) {
    requiresDeepRewrite = true;
    issues.push(`Повтор исходных триграмм ${trigramOverlapPct.toFixed(1)}% превышает целевой предел ${maxAllowedTrigram}%.`);
  }

  const sourceOpeners = new Set(openers(sourceText));
  const outputOpeners = openers(outputText);
  const openerMatches = outputOpeners.filter((opener) => sourceOpeners.has(opener)).length;
  const sourceOpenerOverlapPct = outputOpeners.length ? openerMatches / outputOpeners.length * 100 : 0;
  if (outputOpeners.length >= 3 && sourceOpenerOverlapPct > 30) {
    requiresDeepRewrite = true;
    issues.push(`Повтор исходных зачинов ${sourceOpenerOverlapPct.toFixed(0)}% выше допустимых 15%.`);
  }

  const bigramNoveltyPct = bigramNovelty(sourceText, outputText);
  if (bigramNoveltyPct < 45) {
    requiresDeepRewrite = true;
    issues.push(`Новизна словесных пар ${bigramNoveltyPct.toFixed(1)}% ниже целевых 62%.`);
  }

  const sourceWordCount = countWords(sourceText);
  const outputWordCount = countWords(outputText);
  const wordRatio = sourceWordCount > 0 ? outputWordCount / sourceWordCount : 1;
  if (wordRatio < 0.75 || wordRatio > 1.35) {
    requiresDeepRewrite = true;
    issues.push(`Объём результата составляет ${wordRatio.toFixed(2)} от исходника; целевой диапазон 0.88–1.20.`);
  }

  let donorOpenerMatches = 0;
  let topDonorOpeners: string[] = [];
  let donorConnectors: string[] = [];
  let sharedConnectors: string[] = [];
  if (input.requireDonorAdoption !== false) {
    const donorOpenerCounts = new Map<string, number>();
    for (const opener of openers(donorText)) {
      donorOpenerCounts.set(opener, (donorOpenerCounts.get(opener) ?? 0) + 1);
    }
    topDonorOpeners = [...donorOpenerCounts.entries()]
      .sort((left, right) => right[1] - left[1])
      .slice(0, 12)
      .map(([opener]) => opener);
    const outputOpenerSet = new Set(outputOpeners);
    donorOpenerMatches = topDonorOpeners.filter((opener) => outputOpenerSet.has(opener)).length;
    if (topDonorOpeners.length > 0 && donorOpenerMatches === 0) {
      issues.push("Не перенесён ни один устойчивый зачин донора.");
    }

    const lowerDonor = donorText.toLocaleLowerCase("ru-RU");
    const lowerOutput = outputText.toLocaleLowerCase("ru-RU");
    donorConnectors = DONOR_CONNECTORS.filter((connector) => lowerDonor.includes(connector));
    sharedConnectors = donorConnectors.filter((connector) => lowerOutput.includes(connector));
    if (donorConnectors.length > 0 && sharedConnectors.length === 0) {
      issues.push("Не перенесена ни одна характерная связка-коннектор донора.");
    }
  }

  const sourceParagraphs = sourceText.trim().split(/\n{2,}/u).filter(Boolean);
  const outputParagraphs = outputText.trim().split(/\n{2,}/u).filter(Boolean);
  const sourceTail = sourceParagraphs[sourceParagraphs.length - 1] ?? sourceText;
  const outputTail = outputParagraphs[outputParagraphs.length - 1] ?? outputText;
  const finalParagraphOverlapPct = computeWordTrigramOverlap(sourceTail, outputTail) * 100;
  if (finalParagraphOverlapPct > 35) {
    requiresDeepRewrite = true;
    issues.push(`Финальный абзац сохраняет ${finalParagraphOverlapPct.toFixed(1)}% исходных триграмм (цель не выше 20%).`);
  }

  return {
    passed: issues.length === 0,
    requiresDeepRewrite,
    issues,
    metrics: {
      trigramOverlapPct,
      sourceOpenerOverlapPct,
      bigramNoveltyPct,
      wordRatio,
      donorOpenerMatches,
      donorOpenerTypes: topDonorOpeners.length,
      donorConnectorMatches: sharedConnectors.length,
      donorConnectorTypes: donorConnectors.length,
      finalParagraphOverlapPct,
    },
  };
}
