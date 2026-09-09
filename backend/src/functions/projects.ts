import {
  app,
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext
} from "@azure/functions";
import type { PoolClient } from "pg";
import { z, ZodError } from "zod";
import { authenticate, type AuthenticatedUser } from "../shared/auth.js";
import { getConfig } from "../shared/config.js";
import { transaction } from "../shared/db.js";
import { HttpRequestError, readJsonBody, readQuery } from "../shared/httpRequest.js";
import { LedgerAccessDeniedError } from "../shared/ledgerAccess.js";
import {
  createProjectSchema,
  defaultRequestTimeoutMs,
  projectBodyLimitBytes,
  projectIdSchema,
  updateProjectBindingSchema
} from "../shared/projectModels.js";
import {
  createProject,
  getProjectScope,
  getProjectStats,
  listProjectsForLedger,
  ProjectBindingVersionConflictError,
  ProjectFeatureDisabledError,
  ProjectValidationError,
  type ProjectClock,
  systemProjectClock,
  updateProjectBinding
} from "../shared/projectService.js";

const noStore = { "Cache-Control": "no-store" };
const uuidSchema = z.uuid();

interface ProjectDependencies {
  enabled(): boolean;
  authenticate(request: HttpRequest): Promise<AuthenticatedUser>;
  clock: ProjectClock;
  requestTimeoutMs: number;
  transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T>;
}

function disabled(): HttpResponseInit {
  return {
    status: 503,
    headers: noStore,
    jsonBody: { error: "projects_disabled" }
  };
}

function ledgerIdFromQuery(request: HttpRequest): string {
  return readQuery(request, z.object({ ledgerId: uuidSchema }).strict()).ledgerId;
}

function optionalLedgerIdFromQuery(request: HttpRequest): string | undefined {
  return readQuery(request, z.object({ ledgerId: uuidSchema.optional() }).strict()).ledgerId;
}

function failure(error: unknown, context: InvocationContext): HttpResponseInit {
  if (error instanceof HttpRequestError) {
    return { status: error.status, headers: noStore, jsonBody: { error: error.code } };
  }
  if (error instanceof ZodError || error instanceof SyntaxError || error instanceof ProjectValidationError) {
    return { status: 400, headers: noStore, jsonBody: { error: "invalid_request" } };
  }
  if (error instanceof LedgerAccessDeniedError) {
    return { status: 403, headers: noStore, jsonBody: { error: "forbidden" } };
  }
  if (error instanceof ProjectBindingVersionConflictError) {
    return { status: 409, headers: noStore, jsonBody: { error: "version_conflict" } };
  }
  if (error instanceof ProjectFeatureDisabledError) {
    return disabled();
  }
  context.error("Project request failed");
  return { status: 500, headers: noStore, jsonBody: { error: "internal_error" } };
}

export function createProjectHandlers(dependencies: ProjectDependencies) {
  async function authenticated<T>(
    request: HttpRequest,
    context: InvocationContext,
    operation: (identity: AuthenticatedUser) => Promise<T>
  ): Promise<HttpResponseInit> {
    if (!dependencies.enabled()) {
      return disabled();
    }
    let identity: AuthenticatedUser;
    try {
      identity = await dependencies.authenticate(request);
    } catch {
      context.warn("Authentication rejected");
      return { status: 401, headers: noStore, jsonBody: { error: "unauthorized" } };
    }
    try {
      return { status: 200, headers: noStore, jsonBody: await operation(identity) };
    } catch (error) {
      return failure(error, context);
    }
  }

  return {
    projects(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity) => {
        if (request.method === "POST") {
          readQuery(request, z.object({}).strict());
          const body = createProjectSchema.parse(await readJsonBody(request, {
            maximumBytes: projectBodyLimitBytes,
            timeoutMs: dependencies.requestTimeoutMs
          }));
          return dependencies.transaction((client) =>
            createProject(client, identity, body, dependencies.clock)
          );
        }
        return dependencies.transaction((client) =>
          listProjectsForLedger(client, identity, ledgerIdFromQuery(request), dependencies.clock)
        );
      });
    },
    projectScope(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, (identity) => {
        readQuery(request, z.object({}).strict());
        return dependencies.transaction((client) =>
          getProjectScope(client, identity, projectIdSchema.parse(request.params.projectId), dependencies.clock)
        );
      });
    },
    projectBinding(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity) => {
        readQuery(request, z.object({}).strict());
        const body = updateProjectBindingSchema.parse(await readJsonBody(request, {
          maximumBytes: projectBodyLimitBytes,
          timeoutMs: dependencies.requestTimeoutMs
        }));
        return dependencies.transaction((client) =>
          updateProjectBinding(
            client,
            identity,
            projectIdSchema.parse(request.params.projectId),
            projectIdSchema.parse(request.params.ledgerId),
            body,
            dependencies.clock
          )
        );
      });
    },
    projectStats(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, (identity) =>
        dependencies.transaction((client) =>
          getProjectStats(
            client,
            identity,
            projectIdSchema.parse(request.params.projectId),
            optionalLedgerIdFromQuery(request)
          )
        )
      );
    }
  };
}

export const {
  projects,
  projectScope,
  projectBinding,
  projectStats
} = createProjectHandlers({
  enabled: () => getConfig().projectsEnabled,
  authenticate: (request) =>
    authenticate(request.headers.get("authorization"), getConfig()),
  clock: systemProjectClock,
  requestTimeoutMs: defaultRequestTimeoutMs,
  transaction: (operation) => transaction(getConfig(), operation)
});

app.http("projects", {
  methods: ["GET", "POST"],
  authLevel: "anonymous",
  route: "projects",
  handler: projects
});
app.http("projectScope", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "projects/{projectId}/scope",
  handler: projectScope
});
app.http("projectBinding", {
  methods: ["PUT"],
  authLevel: "anonymous",
  route: "projects/{projectId}/ledgers/{ledgerId}",
  handler: projectBinding
});
app.http("projectStats", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "projects/{projectId}/stats",
  handler: projectStats
});
