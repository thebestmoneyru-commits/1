import type { RequestHandler, Router } from "express";
import type { ApplicationModelRoutes, ModelCallDiagnostic } from "../application/applicationTypes";
import type { RequestPreparationOptions } from "../application/requestPreparation";
import { createStyleTransferRequestPreparer } from "../application/requestPreparation";
import { ModelRouterError, type ModelRouter, type ModelRouterRequest } from "../infrastructure/modelRouter";
import type { StyleTransferService } from "../application/styleTransferService";
import { createStyleTransferApiRouter, type StyleTransferJobRecord, type StyleTransferPreparationInput } from "./styleTransferRouter";

export interface PreparedStyleTransferApiOptions {
  service: StyleTransferService;
  modelRouter: ModelRouter;
  routes: Pick<ApplicationModelRoutes, "semanticExtraction" | "semanticAudit">;
  authenticate: RequestHandler;
  rateLimit: RequestHandler;
  preparation?: RequestPreparationOptions;
  buildId?: string;
  jobStore?: Map<string, StyleTransferJobRecord>;
  maxSourceCharacters?: number;
  maxDonorCharacters?: number;
  onError?: (error: unknown) => void;
}

/**
 * Composition helper that wires the trusted server-side preparation pipeline
 * into the isolated API router. Authentication and distributed rate limiting
 * remain explicit host-application responsibilities.
 */
export function createPreparedStyleTransferApiRouter(options: PreparedStyleTransferApiOptions): Router {
  const callsBySignal = new WeakMap<AbortSignal, ModelCallDiagnostic[]>();
  const progressBySignal = new WeakMap<AbortSignal, StyleTransferPreparationInput["onProgress"]>();
  const generate = options.modelRouter.generate.bind(options.modelRouter);
  const instrumentedRouter = {
    async generate(request: ModelRouterRequest) {
      const startedAt = Date.now();
      const calls = request.signal ? callsBySignal.get(request.signal) : undefined;
      const reportProgress = request.signal ? progressBySignal.get(request.signal) : undefined;
      const lowerPrompt = request.prompt.toLocaleLowerCase("ru-RU");
      const chunkMatch = /STAGED EXTRACTION CHUNK (\d+)\/(\d+)/u.exec(request.prompt);
      const completenessBatchMatch = /STAGED COMPLETENESS AUDIT BATCH (\d+)\/(\d+)/u.exec(request.prompt);
      const auditBatchMatch = /STAGED INTERPRETATION AUDIT BATCH (\d+)\/(\d+)/u.exec(request.prompt);
      const label = chunkMatch ? `semantic-extraction-chunk-${chunkMatch[1]}-of-${chunkMatch[2]}`
        : completenessBatchMatch ? `completeness-audit-batch-${completenessBatchMatch[1]}-of-${completenessBatchMatch[2]}`
        : auditBatchMatch ? `interpretation-audit-batch-${auditBatchMatch[1]}-of-${auditBatchMatch[2]}`
        : lowerPrompt.includes("аудит полноты") ? "completeness-audit"
        : lowerPrompt.includes("аудит интерпретации") ? "interpretation-audit"
        : lowerPrompt.includes("структурный аудит") ? "structure-audit"
        : lowerPrompt.includes("adjudication") || lowerPrompt.includes("разбор замечаний") ? "structure-adjudication"
        : lowerPrompt.includes("восстанови только подтверждённые") ? "structure-repair"
        : "semantic-extraction";
      const currentCall = { label, requestedModel: request.preferredModel, startedAt };
      reportProgress?.({
        event: { stage: label, status: "running", at: startedAt, detail: `Начат вызов модели ${request.preferredModel}.` },
        modelCalls: calls ? [...calls] : [],
        currentCall,
      });
      try {
        const result = await generate(request);
        calls?.push({
          sequence: calls ? calls.length + 1 : 1,
          task: request.task,
          label,
          startedAt,
          requestedModel: result.requestedModel,
          usedModel: result.usedModel,
          success: true,
          fallbackOccurred: result.fallbackOccurred,
          prompt: request.prompt.slice(0, 500),
          attempts: result.attempts,
          durationMs: Math.max(0, Date.now() - startedAt),
        });
        reportProgress?.({
          event: { stage: label, status: "completed", at: Date.now(), durationMs: Math.max(0, Date.now() - startedAt), detail: `Вызов завершён: ${result.usedModel}; попыток: ${result.attempts.length}; fallback: ${result.fallbackOccurred ? "да" : "нет"}.` },
          modelCalls: calls ? [...calls] : [],
        });
        return result;
      } catch (error) {
        const routerError = error instanceof ModelRouterError ? error : undefined;
        calls?.push({
          sequence: calls ? calls.length + 1 : 1,
          task: request.task,
          label,
          startedAt,
          requestedModel: request.preferredModel,
          success: false,
          fallbackOccurred: false,
          prompt: request.prompt.slice(0, 500),
          ...(routerError ? {
            error: { name: routerError.name, message: routerError.message, kind: routerError.kind },
            attempts: [...routerError.attempts],
          } : {
            error: { message: error instanceof Error ? error.message : String(error) },
            attempts: [],
          }),
          durationMs: Math.max(0, Date.now() - startedAt),
        });
        reportProgress?.({
          event: { stage: label, status: "failed", at: Date.now(), durationMs: Math.max(0, Date.now() - startedAt), detail: error instanceof Error ? error.message : String(error) },
          modelCalls: calls ? [...calls] : [],
        });
        throw error;
      }
    },
  } as unknown as ModelRouter;
  const basePrepareRequest = createStyleTransferRequestPreparer(
    instrumentedRouter,
    options.routes,
    {
      stagedExtraction: true,
      extractionChunkCharacters: 3_500,
      ...options.preparation,
    },
  );
  const prepareRequest = async (input: StyleTransferPreparationInput) => {
    const startedAt = Date.now();
    const calls: ModelCallDiagnostic[] = [];
    if (input.signal) {
      callsBySignal.set(input.signal, calls);
      if (input.onProgress) progressBySignal.set(input.signal, input.onProgress);
    }
    try {
      const prepared = await basePrepareRequest(input);
      const preparationDurationMs = Math.max(0, Date.now() - startedAt);
      input.onProgress?.({
        event: { stage: "request-preparation", status: "completed", at: Date.now(), durationMs: preparationDurationMs, detail: "Подготовка смысловой карты, аудитов и профиля донора завершена." },
        modelCalls: calls.map((call, index) => ({ ...call, sequence: index + 1 })),
      });
      return {
        ...prepared,
        preparationDurationMs,
        preparationModelCalls: calls.map((call, index) => ({ ...call, sequence: index + 1 })),
      };
    } catch (error) {
      input.onProgress?.({
        event: { stage: "request-preparation", status: "failed", at: Date.now(), durationMs: Math.max(0, Date.now() - startedAt), detail: error instanceof Error ? error.message : String(error) },
        modelCalls: calls.map((call, index) => ({ ...call, sequence: index + 1 })),
      });
      throw error;
    } finally {
      if (input.signal) {
        callsBySignal.delete(input.signal);
        progressBySignal.delete(input.signal);
      }
    }
  };
  return createStyleTransferApiRouter({
    service: options.service,
    prepareRequest,
    buildId: options.buildId,
    authenticate: options.authenticate,
    rateLimit: options.rateLimit,
    jobStore: options.jobStore,
    maxSourceCharacters: options.maxSourceCharacters,
    maxDonorCharacters: options.maxDonorCharacters,
    onError: options.onError,
  });
}
