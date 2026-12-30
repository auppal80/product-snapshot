import Fastify, { type FastifyInstance } from "fastify";
import { parseHttpUrl } from "../enrich.js";
import { QueueFullError } from "../limiter.js";
import type { ReasonCode } from "../types.js";
import { PageLoadError, type SnapshotRequest, type SnapshotService } from "./service.js";

const requestSchema = {
  type: "object",
  required: ["url"],
  additionalProperties: false,
  properties: {
    url: { type: "string", minLength: 1, maxLength: 2048 },
    selected: {
      type: "object",
      maxProperties: 20,
      additionalProperties: { type: ["string", "number"], maxLength: 200 },
    },
    render: { type: "boolean" },
    interact: { type: "boolean" },
  },
} as const;

const LOAD_ERROR_STATUS: Partial<Record<ReasonCode, number>> = { url_not_allowed: 403, not_html: 422 };

/** Success is `{ data, meta }`; every failure is `{ error: { code, message } }`. */
export function buildApp(service: SnapshotService, { logger = false } = {}): FastifyInstance {
  const app = Fastify({
    logger,
    bodyLimit: 16 * 1024,
    // Reject wrong input instead of silently converting or dropping it.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false, allowUnionTypes: true } },
  });

  app.get("/health", () => ({ data: { status: "ok" } }));

  app.post<{ Body: SnapshotRequest }>(
    "/v1/snapshots",
    {
      schema: { body: requestSchema },
      preHandler: async (request, reply) => {
        const { interact, selected = {} } = request.body;
        if (interact && Object.keys(selected).length === 0) {
          return reply.code(400).send(errorBody("invalid_request", "interact needs at least one selected option"));
        }
        try {
          parseHttpUrl(request.body.url);
        } catch (error) {
          return reply.code(400).send(errorBody("invalid_request", (error as Error).message));
        }
      },
    },
    (request) => service.snapshot(request.body),
  );

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send(errorBody("not_found", `No route for ${request.method} ${request.url.split("?")[0]}`)),
  );

  app.setErrorHandler<Error & { statusCode?: number }>((error, request, reply) => {
    if (error instanceof PageLoadError) {
      const { code, message } = error.reason;
      return reply.code(LOAD_ERROR_STATUS[code] ?? 502).send(errorBody(code, message));
    }
    if (error instanceof QueueFullError) {
      return reply.code(503).header("retry-after", "5").send(errorBody("busy", error.message));
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send(errorBody("invalid_request", error.message));
    }
    request.log.error(error);
    return reply.code(500).send(errorBody("internal_error", "Something went wrong."));
  });

  return app;
}

function errorBody(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}
