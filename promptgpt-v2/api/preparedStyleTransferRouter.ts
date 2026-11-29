import type { RequestHandler, Router } from "express";
import type { ApplicationModelRoutes, ModelCallDiagnostic } from "../application/applicationTypes";
import type { RequestPreparationOptions } from "../application/requestPreparation";
import { createStyleTransferRequestPreparer } from "../application/requestPreparation";
import { ModelRouterError, type ModelRouter, type ModelRouterRequest } from "../infrastructure/modelRouter";
import type { StyleTransferService } from "../application/styleTransferService";
import { createStyleTransferApiRouter, type StyleTransferJobRecord } from "./styleTransferRouter";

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
  const generate = options.modelRouter.generate.bind(options.modelRouter);
  const instrumentedRouter = {
    async generate(request: ModelRouterRequest) {
      const startedAt = Date.now();
      const calls = request.signal ? callsBySignal.get(request.signal) : undefined;
      const lowerPrompt = request.prompt.toLocaleLowerCase("ru-RU");
      const label = lowerPrompt.includes("аудит полноты") ? "completeness-audit"
        : lowerPrompt.includes("аудит интерпретации") ? "interpretation-audit"
        : lowerPrompt.includes("структурный аудит") ? "structure-audit"
        : lowerPrompt.includes("adjudication") || lowerPrompt.includes("разбор замечаний") ? "structure-adjudication"
        : lowerPrompt.includes("восстанови только подтверждённые") ? "structure-repair"
        : "semantic-extraction";
      try {
        const result = await generate(request);
        calls?.push({
          sequence: calls ? calls.length + 1 : 1,
          task: request.task,
          label,
          requestedModel: result.requestedModel,
          usedModel: result.usedModel,
          success: true,
          fallbackOccurred: result.fallbackOccurred,
          prompt: request.prompt.slice(0, 500),
          attempts: result.attempts,
          durationMs: Math.max(0, Date.now() - startedAt),
        });
        return result;
      } catch (error) {
        const routerError = error instanceof ModelRouterError ? error : undefined;
        calls?.push({
          sequence: calls ? calls.length + 1 : 1,
          task: request.task,
          label,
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
        throw error;
      }
    },
  } as unknown as ModelRouter;
  const basePrepareRequest = createStyleTransferRequestPreparer(
    instrumentedRouter,
    options.routes,
    options.preparation,
  );
  const prepareRequest = async (input: Parameters<typeof basePrepareRequest>[0]) => {
    const startedAt = Date.now();
    const calls: ModelCallDiagnostic[] = [];
    if (input.signal) callsBySignal.set(input.signal, calls);
    try {
      const prepared = await basePrepareRequest(input);
      return {
        ...prepared,
        preparationDurationMs: Math.max(0, Date.now() - startedAt),
        preparationModelCalls: calls.map((call, index) => ({ ...call, sequence: index + 1 })),
      };
    } finally {
      if (input.signal) callsBySignal.delete(input.signal);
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
