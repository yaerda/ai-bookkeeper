import azureFunctions from "@azure/functions";
import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createProjectHandlers } from "../src/functions/projects.js";
import { createSyncPushHandler } from "../src/functions/syncPush.js";
import {
  createProject,
  getProjectScope,
  getProjectStats,
  listProjectsForLedger,
  type ProjectClock,
  updateProjectBinding
} from "../src/shared/projectService.js";
import {
  alice,
  assertStatus,
  bob,
  inventoryRequest,
  InventoryTestDatabase,
  ledgerId,
  otherOwnedLedgerId,
  outsider,
  viewer
} from "./inventoryTestSupport.js";
import {
  pullTransactionsWithClient,
  pushTransactionsWithClient
} from "../src/shared/syncService.js";
import type { ClientTransaction } from "../src/shared/models.js";

const db = new InventoryTestDatabase();
const { HttpRequest } = azureFunctions;
const clock: ProjectClock & { nowMs: number } = {
  nowMs: Date.parse("2026-09-08T01:30:00+08:00"),
  now() {
    return this.nowMs;
  }
};

function transaction(
  syncId: string,
  amount = 25,
  overrides: Partial<ClientTransaction> = {}
): ClientTransaction {
  return {
    syncId,
    serverVersion: 0,
    amount,
    type: "EXPENSE",
    categoryId: 1,
    categoryName: "餐饮",
    categoryIcon: "🍜",
    categoryColor: "#AA5500",
    merchantName: "小店",
    note: "晚饭",
    originalInput: "晚饭",
    date: Date.parse("2026-09-08T09:00:00+08:00"),
    createdAt: Date.parse("2026-09-08T09:00:00+08:00"),
    updatedAt: Date.parse("2026-09-08T09:00:00+08:00"),
    source: "MANUAL",
    status: "CONFIRMED",
    aiConfidence: null,
    deletedAt: null,
    ...overrides
  };
}

function request(
  method: string,
  path: string,
  options: {
    account?: "alice" | "bob" | "viewer" | "outsider";
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
    rawBody?: string;
  } = {}
) {
  return new HttpRequest({
    method,
    url: `https://project.example.test/api/${path}`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.account ?? "alice"}`,
      ...options.headers
    },
    params: options.params ?? {},
    body: options.rawBody !== undefined
      ? { string: options.rawBody }
      : options.body === undefined ? undefined : { string: JSON.stringify(options.body) }
  });
}

const context = {
  warn() {},
  error() {}
} as any;

before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

function authenticateForRequest(authorization: string | null) {
  const account = authorization?.replace(/^Bearer\s+/i, "");
  if (account === "alice") return alice;
  if (account === "bob") return bob;
  if (account === "viewer") return viewer;
  if (account === "outsider") return outsider;
  throw new Error("unauthorized");
}

function projectHandlers(enabled = true, injectedClock: ProjectClock = clock) {
  return createProjectHandlers({
    enabled: () => enabled,
    authenticate: async (projectRequest) =>
      authenticateForRequest(projectRequest.headers.get("authorization")),
    clock: injectedClock,
    requestTimeoutMs: 15_000,
    transaction: (operation) => db.transaction(operation)
  });
}

function syncPushHandler(projectsEnabled: boolean) {
  return createSyncPushHandler({
    getConfig: () => ({
      authIssuer: alice.issuer,
      authAudience: "test-audience",
      authScope: "sync.readwrite",
      authJwksUri: "https://issuer.example.test/keys",
      projectsEnabled,
      pgHost: "unused.example.test",
      pgDatabase: "unused",
      pgUser: "unused",
      pgPort: 5432
    }),
    authenticate: async (authorization) => authenticateForRequest(authorization),
    pushTransactions: async (_config, identity, items, requestedLedgerId) =>
      db.transaction((client) => pushTransactionsWithClient(
        client,
        identity,
        items,
        requestedLedgerId,
        { projectsEnabled, clock }
      )),
    bodyLimitBytes: 4 * 1024 * 1024,
    requestTimeoutMs: 15_000
  });
}

describe("project routes", () => {
  it("returns sanitized 503 when disabled", async () => {
    const response = await projectHandlers(false).projects(
      inventoryRequest("GET", `projects?ledgerId=${ledgerId}`),
      context
    );
    assertStatus(response, 503);
    assert.deepEqual(response.jsonBody, { error: "projects_disabled" });
  });

  it("creates a project on current writable ledgers by default and lists it for owner, editor, and viewer correctly", async () => {
    const handlers = projectHandlers();
    const created = await handlers.projects(request("POST", "projects", {
      body: {
        name: " 国庆 旅行 ",
        enabled: true,
        startDate: "2026-09-01",
        endDate: "2026-10-08"
      }
    }), context);
    assertStatus(created, 200);
    assert.equal((created.jsonBody as any).name, "国庆 旅行");
    assert.deepEqual(
      (created.jsonBody as any).ledgers.map((item: any) => item.ledgerId).sort(),
      [ledgerId, otherOwnedLedgerId]
    );

    const ownerList = await handlers.projects(
      request("GET", `projects?ledgerId=${ledgerId}`),
      context
    );
    assertStatus(ownerList, 200);
    assert.equal((ownerList.jsonBody as any).role, "OWNER");
    assert.equal((ownerList.jsonBody as any).projects[0].canEdit, true);

    const editorList = await handlers.projects(
      request("GET", `projects?ledgerId=${ledgerId}`, { account: "bob" }),
      context
    );
    assertStatus(editorList, 200);
    assert.equal((editorList.jsonBody as any).role, "EDITOR");
    assert.equal((editorList.jsonBody as any).projects[0].canEdit, true);

    const viewerList = await handlers.projects(
      request("GET", `projects?ledgerId=${ledgerId}`, { account: "viewer" }),
      context
    );
    assertStatus(viewerList, 200);
    assert.equal((viewerList.jsonBody as any).role, "VIEWER");
    assert.equal((viewerList.jsonBody as any).projects[0].canEdit, false);

    const outsiderList = await handlers.projects(
      request("GET", `projects?ledgerId=${ledgerId}`, { account: "outsider" }),
      context
    );
    assertStatus(outsiderList, 403);
  });

  it("validates all explicit target ledgers atomically without partial inserts", async () => {
    const response = await projectHandlers().projects(request("POST", "projects", {
      body: {
        name: "Atomic",
        ledgerIds: [ledgerId, "99999999-9999-4999-8999-999999999999"],
        enabled: true,
        startDate: null,
        endDate: null
      }
    }), context);
    assertStatus(response, 403);
    const count = await db.database.query("select count(*)::text as count from project_definition");
    assert.equal(count.rows[0].count, "0");
  });

  it("validates dates, repeated query params, malformed content types, and uses the injected clock", async () => {
    const invalid = await projectHandlers().projects(request("POST", "projects", {
      body: {
        name: "Bad Dates",
        ledgerIds: [ledgerId],
        enabled: true,
        startDate: "2026-09-09",
        endDate: "2026-09-08"
      }
    }), context);
    assertStatus(invalid, 400);

    const invalidYear = await projectHandlers().projects(request("POST", "projects", {
      body: {
        name: "Bad Year",
        ledgerIds: [ledgerId],
        enabled: true,
        startDate: "0000-01-01",
        endDate: null
      }
    }), context);
    assertStatus(invalidYear, 400);

    const created = await db.transaction((client) => createProject(client, alice, {
      name: "Clocked",
      ledgerIds: [ledgerId],
      enabled: true,
      startDate: "2026-09-09",
      endDate: "2026-09-09"
    }, { now: () => Date.parse("2026-09-08T12:00:00+08:00") }));
    const handlers = projectHandlers(true, { now: () => Date.parse("2026-09-09T12:00:00+08:00") });
    const list = await handlers.projects(request("GET", `projects?ledgerId=${ledgerId}`), context);
    assertStatus(list, 200);
    assert.equal((list.jsonBody as any).projects.find((item: any) => item.projectId === created.projectId)?.active, true);

    assertStatus(await handlers.projects(
      request("GET", `projects?ledgerId=${ledgerId}&ledgerId=${ledgerId}`),
      context
    ), 400);
    assertStatus(await handlers.projectScope(
      request("GET", `projects/${created.projectId}/scope?extra=1`, { params: { projectId: created.projectId } }),
      context
    ), 400);
    assertStatus(await handlers.projects(
      request("POST", "projects", {
        headers: { "Content-Type": "text/plain" },
        rawBody: JSON.stringify({ name: "bad", enabled: true, startDate: null, endDate: null })
      }),
      context
    ), 400);
  });

  it("lets an editor update shared bindings, returns 409 for stale or concurrent version-0 writes, and hides private scope", async () => {
    const createdProject = await db.transaction((client) => createProject(client, alice, {
      name: "Shared Trip",
      ledgerIds: [ledgerId, otherOwnedLedgerId],
      enabled: true,
      startDate: "2026-09-01",
      endDate: "2026-09-30"
    }, clock));
    const created = await db.transaction((client) => updateProjectBinding(
      client,
      alice,
      createdProject.projectId,
      ledgerId,
      { version: 1, enabled: false, startDate: "2026-09-01", endDate: "2026-09-30" },
      clock
    ));
    assert.equal(created.version, 2);

    const editorUpdated = await db.transaction((client) => updateProjectBinding(
      client,
      bob,
      created.projectId,
      ledgerId,
      { version: 2, enabled: true, startDate: "2026-09-08", endDate: "2026-09-08" },
      clock
    ));
    assert.equal(editorUpdated.version, 3);

    await assert.rejects(
      db.transaction((client) => updateProjectBinding(
        client,
        alice,
        created.projectId,
        ledgerId,
        { version: 2, enabled: true, startDate: null, endDate: null },
        clock
      )),
      /version conflict/i
    );

    await db.database.query("delete from project_ledger_binding where project_id = $1 and ledger_id = $2", [
      created.projectId, otherOwnedLedgerId
    ]);
    db.afterQuery = async (text, client) => {
      if (/from project_ledger_binding pb/i.test(text)) {
        db.afterQuery = undefined;
        await client.query(
          `insert into project_ledger_binding (project_id, ledger_id, enabled, start_date, end_date)
           values ($1, $2, true, null, null)`,
          [created.projectId, otherOwnedLedgerId]
        );
      }
    };
    await assert.rejects(
      db.transaction((client) => updateProjectBinding(
        client,
        alice,
        created.projectId,
        otherOwnedLedgerId,
        { version: 0, enabled: true, startDate: null, endDate: null },
        clock
      )),
      /version conflict/i
    );

    const scoped = await projectHandlers().projectScope(
      request("GET", `projects/${created.projectId}/scope`, {
        account: "bob",
        params: { projectId: created.projectId }
      }),
      context
    );
    assertStatus(scoped, 200);
    assert.deepEqual((scoped.jsonBody as any).ledgers.map((item: any) => item.ledgerId), [ledgerId]);

    const viewerForbidden = await projectHandlers().projectBinding(
      request("PUT", `projects/${created.projectId}/ledgers/${otherOwnedLedgerId}`, {
        account: "viewer",
        params: { projectId: created.projectId, ledgerId: otherOwnedLedgerId },
        body: { version: 0, enabled: true, startDate: null, endDate: null }
      }),
      context
    );
    assertStatus(viewerForbidden, 403);
  });
});

describe("project sync semantics and stats", () => {
  it("applies multiple active defaults on insert, preserves omitted or null on update, and honors explicit empty arrays", async () => {
    const first = await db.transaction((client) => createProject(
      client,
      alice,
      {
        name: "Active Trip",
        ledgerIds: [ledgerId],
        enabled: true,
        startDate: "2026-09-01",
        endDate: "2026-09-30"
      },
      clock
    ));
    const second = await db.transaction((client) => createProject(
      client,
      alice,
      {
        name: "Fallback Trip",
        ledgerIds: [ledgerId],
        enabled: true,
        startDate: null,
        endDate: null
      },
      clock
    ));

    const syncId = "00000000-0000-4000-8000-000000000111";
    const inserted = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [transaction(syncId)], ledgerId, {
        projectsEnabled: true,
        clock
      })
    );
    assert.deepEqual(inserted.accepted[0].projectIds, [first.projectId, second.projectId].sort());

    const nullCreated = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000120", 26, {
          projectIds: null
        })
      ], ledgerId, {
        projectsEnabled: true,
        clock
      })
    );
    assert.deepEqual(nullCreated.accepted[0].projectIds, [first.projectId, second.projectId].sort());

    const retried = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [transaction(syncId)], ledgerId, {
        projectsEnabled: true,
        clock: { now: () => Date.parse("2026-10-09T01:30:00+08:00") }
      })
    );
    assert.deepEqual(retried.accepted[0].projectIds, [first.projectId, second.projectId].sort());

    const preserved = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction(syncId, 30, {
          serverVersion: inserted.accepted[0].serverVersion,
          note: "edited"
        })
      ], ledgerId, {
        projectsEnabled: true,
        clock
      })
    );
    assert.deepEqual(preserved.accepted[0].projectIds, [first.projectId, second.projectId].sort());

    const cleared = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction(syncId, 30, {
          serverVersion: preserved.accepted[0].serverVersion,
          projectIds: [],
          note: "manual opt out"
        })
      ], ledgerId, {
        projectsEnabled: true,
        clock
      })
    );
    assert.deepEqual(cleared.accepted[0].projectIds, []);

    const explicitNullPreserves = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction(syncId, 30, {
          serverVersion: cleared.accepted[0].serverVersion,
          projectIds: null,
          merchantName: "still cleared"
        })
      ], ledgerId, {
        projectsEnabled: true,
        clock
      })
    );
    assert.deepEqual(explicitNullPreserves.accepted[0].projectIds, []);
  });

  it("rejects unrelated project tags, allows ended manual assignment, disables new tags safely, and keeps recorder provenance intact", async () => {
    const created = await db.transaction((client) => createProject(
      client,
      alice,
      {
        name: "Ended Trip",
        ledgerIds: [ledgerId],
        enabled: true,
        startDate: "2026-08-01",
        endDate: "2026-08-31"
      },
      clock
    ));

    await assert.rejects(
      db.transaction((client) =>
        pushTransactionsWithClient(client, alice, [
          transaction("00000000-0000-4000-8000-000000000112", 18, {
            projectIds: ["99999999-9999-4999-8999-999999999999"]
          })
        ], ledgerId, { projectsEnabled: true, clock })
      ),
      /associated with this ledger/
    );

    const manual = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000113", 18, {
          projectIds: [created.projectId]
        })
      ], ledgerId, { projectsEnabled: true, clock })
    );
    assert.deepEqual(manual.accepted[0].projectIds, [created.projectId]);
    assert.equal(manual.accepted[0].recordedByEmail, alice.email);

    await assert.rejects(
      db.transaction((client) =>
        pushTransactionsWithClient(client, alice, [
          transaction("00000000-0000-4000-8000-000000000114", 20, {
            projectIds: [created.projectId]
          })
        ], ledgerId, { projectsEnabled: false, clock })
      ),
      /Projects are disabled/
    );

    const disabledSeed = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000114", 20, {
          projectIds: [created.projectId]
        })
      ], ledgerId, { projectsEnabled: true, clock })
    );
    const disabledPreserved = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000114", 20, {
          serverVersion: disabledSeed.accepted[0].serverVersion,
          projectIds: [created.projectId],
          note: "preserved while disabled"
        })
      ], ledgerId, { projectsEnabled: false, clock })
    );
    assert.deepEqual(disabledPreserved.accepted[0].projectIds, [created.projectId]);
    assert.equal(disabledPreserved.accepted[0].recordedByEmail, alice.email);
  });

  it("computes exact stats, ignores deleted rows, and does not double count a transaction tagged with multiple projects", async () => {
    const first = await db.transaction((client) => createProject(
      client,
      alice,
      { name: "Trip A", ledgerIds: [ledgerId], enabled: true, startDate: null, endDate: null },
      clock
    ));
    const second = await db.transaction((client) => createProject(
      client,
      alice,
      { name: "Trip B", ledgerIds: [ledgerId], enabled: true, startDate: null, endDate: null },
      clock
    ));
    await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000115", 100, {
          type: "INCOME",
          projectIds: [first.projectId, second.projectId]
        }),
        transaction("00000000-0000-4000-8000-000000000116", 30, {
          projectIds: [first.projectId]
        }),
        transaction("00000000-0000-4000-8000-000000000117", 12.345, {
          projectIds: [first.projectId],
          deletedAt: Date.parse("2026-09-09T09:00:00+08:00")
        })
      ], ledgerId, { projectsEnabled: true, clock })
    );
    const stats = await db.transaction((client) =>
      getProjectStats(client, alice, first.projectId, ledgerId)
    );
    assert.equal(stats.transactionCount, 2);
    assert.equal(stats.income, "100");
    assert.equal(stats.expense, "30");
    assert.equal(stats.balance, "70");
    const secondStats = await db.transaction((client) =>
      getProjectStats(client, alice, second.projectId, ledgerId)
    );
    assert.equal(secondStats.transactionCount, 1);
    assert.equal(secondStats.balance, "100");
  });

  it("limits scope and stats to caller-accessible ledgers", async () => {
    const created = await db.transaction((client) => createProject(
      client,
      alice,
      {
        name: "Scoped",
        ledgerIds: [ledgerId, otherOwnedLedgerId],
        enabled: true,
        startDate: null,
        endDate: null
      },
      clock
    ));
    await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000119", 10, { projectIds: [created.projectId] })
      ], otherOwnedLedgerId, { projectsEnabled: true, clock })
    );
    const bobScope = await db.transaction((client) => getProjectScope(client, bob, created.projectId, clock));
    assert.deepEqual(bobScope.ledgers.map((item) => item.ledgerId), [ledgerId]);
    const bobStats = await db.transaction((client) => getProjectStats(client, bob, created.projectId));
    assert.deepEqual(bobStats.ledgers.map((item) => item.ledgerId), [ledgerId]);
    assert.equal(bobStats.transactionCount, 0);
  });

  it("rechecks target ACLs and aggregate visibility under race hooks", async () => {
    db.afterQuery = async (text, client) => {
      if (/for update of fl/i.test(text) && /ledger_member/i.test(text)) {
        db.afterQuery = undefined;
        await client.query(
          "update ledger_member set role = 'VIEWER' where ledger_id = $1 and member_id = $2",
          [ledgerId, "22222222-2222-4222-8222-222222222222"]
        );
      }
    };
    await assert.rejects(
      db.transaction((client) => createProject(client, bob, {
        name: "Editor Lost Access",
        ledgerIds: [ledgerId],
        enabled: true,
        startDate: null,
        endDate: null
      }, clock)),
      /Ledger access is denied/
    );

    const created = await db.transaction((client) => createProject(client, alice, {
      name: "Race Stats",
      ledgerIds: [ledgerId],
      enabled: true,
      startDate: null,
      endDate: null
    }, clock));
    db.afterQuery = async (text, client) => {
      if (/from auth_principal/i.test(text)) {
        db.afterQuery = undefined;
        await client.query(
          "delete from ledger_member where ledger_id = $1 and member_id = $2",
          [ledgerId, "22222222-2222-4222-8222-222222222222"]
        );
      }
    };
    await assert.rejects(
      db.transaction((client) => getProjectStats(client, bob, created.projectId)),
      /Ledger access is denied/
    );
  });

  it("honors inclusive China timezone boundaries on default activation dates", async () => {
    const boundaryClock: ProjectClock = {
      now: () => Date.parse("2026-09-08T00:30:00+08:00")
    };
    const created = await db.transaction((client) => createProject(
      client,
      alice,
      {
        name: "Boundary",
        ledgerIds: [ledgerId],
        enabled: true,
        startDate: "2026-09-08",
        endDate: "2026-09-08"
      },
      boundaryClock
    ));
    const inserted = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000118")
      ], ledgerId, { projectsEnabled: true, clock: boundaryClock })
    );
    assert.deepEqual(inserted.accepted[0].projectIds, [created.projectId]);
    const afterBoundary = await db.transaction((client) => listProjectsForLedger(
      client,
      alice,
      ledgerId,
      { now: () => Date.parse("2026-09-09T00:01:00+08:00") }
    ));
    assert.equal(afterBoundary.projects.find((item) => item.projectId === created.projectId)?.active, false);
  });
});

describe("sync push project safeguards", () => {
  it("returns controlled results for disabled project tagging and malformed input", async () => {
    const created = await db.transaction((client) => createProject(client, alice, {
      name: "Disabled API",
      ledgerIds: [ledgerId],
      enabled: true,
      startDate: null,
      endDate: null
    }, clock));
    const disabled = syncPushHandler(false);
    const enabled = syncPushHandler(true);

    const disabledNew = await disabled(request("POST", `sync/push?ledgerId=${ledgerId}`, {
      body: {
        transactions: [transaction("00000000-0000-4000-8000-000000000121", 10, {
          projectIds: [created.projectId]
        })]
      }
    }), context);
    assert.equal(disabledNew.status, 503);

    const seeded = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction("00000000-0000-4000-8000-000000000122", 10, { projectIds: [created.projectId] })
      ], ledgerId, { projectsEnabled: true, clock })
    );

    const preserved = await disabled(request("POST", `sync/push?ledgerId=${ledgerId}`, {
      body: {
        transactions: [transaction("00000000-0000-4000-8000-000000000122", 11, {
          serverVersion: seeded.accepted[0].serverVersion,
          projectIds: [created.projectId]
        })]
      }
    }), context);
    assert.equal(preserved.status, 200);

    const cleared = await disabled(request("POST", `sync/push?ledgerId=${ledgerId}`, {
      body: {
        transactions: [transaction("00000000-0000-4000-8000-000000000122", 12, {
          serverVersion: (preserved.jsonBody as any).accepted[0].serverVersion,
          projectIds: []
        })]
      }
    }), context);
    assert.equal(cleared.status, 200);
    assert.deepEqual((cleared.jsonBody as any).accepted[0].projectIds, []);

    const invalidAssociation = await enabled(request("POST", `sync/push?ledgerId=${ledgerId}`, {
      body: {
        transactions: [transaction("00000000-0000-4000-8000-000000000123", 10, {
          projectIds: ["99999999-9999-4999-8999-999999999999"]
        })]
      }
    }), context);
    assert.equal(invalidAssociation.status, 400);

    const duplicateQuery = await disabled(request("POST", `sync/push?ledgerId=${ledgerId}&ledgerId=${ledgerId}`, {
      body: { transactions: [transaction("00000000-0000-4000-8000-000000000124", 10)] }
    }), context);
    assert.equal(duplicateQuery.status, 400);

    const malformedType = await disabled(request("POST", `sync/push?ledgerId=${ledgerId}`, {
      headers: { "Content-Type": "text/plain" },
      rawBody: JSON.stringify({ transactions: [transaction("00000000-0000-4000-8000-000000000125", 10)] })
    }), context);
    assert.equal(malformedType.status, 400);
  });
});
