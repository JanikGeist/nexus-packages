import "reflect-metadata";
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { Test } from "@nestjs/testing";
import {
  ApiParam,
  ApiProperty,
  DocumentBuilder,
  SwaggerModule,
} from "@nestjs/swagger";
import {
  AccessTokenVerifier,
  AdminGuard,
  ForwardedIdentityGuard,
  OIDC_CONFIG,
} from "../src";
import { createTestOidc } from "../src/testing";
import {
  McpTool,
  checkMcpToolGuards,
  checkMcpToolsInDocument,
  type OpenApiDocumentLike,
} from "../src/mcp";

@Controller("")
@UseGuards(ForwardedIdentityGuard)
class GoodController {
  @Get()
  @McpTool({ name: "list", description: "  Lists your things  " })
  list() {
    return [];
  }

  @Get(":id")
  @ApiParam({ name: "id", format: "uuid" })
  @McpTool({ name: "get", description: "One of your things" })
  get(@Param("id") id: string) {
    return { id };
  }

  @Post(":id/done")
  @ApiParam({ name: "id", format: "uuid" })
  @McpTool({
    name: "complete",
    description: "Marks it done",
    scope: "things:write",
    sensitive: true,
    preview: {
      path: "/api/things/{id}",
      title: "name",
      details: ["dueDate"],
      consequence: {
        path: "/api/things/{id}/usage",
        count: "entries",
        text: "{count} plan entries change",
      },
    },
    destructiveHint: false,
    idempotentHint: true,
  })
  complete(@Param("id") id: string) {
    return { id };
  }

  @Delete(":id")
  remove(@Param("id") id: string) {
    return { id };
  }
}

class BatchDto {
  @ApiProperty({ type: [String], format: "uuid", maxItems: 20 })
  ids!: string[];
}

class LooseBatchDto {
  @ApiProperty({ type: [String] })
  ids!: string[];
}

@Controller("batch")
@UseGuards(ForwardedIdentityGuard)
class BatchController {
  @Post("delete")
  @McpTool({
    name: "delete_many",
    description: "Deletes several of your things",
    scope: "things:write",
    sensitive: true,
    preview: { path: "/api/things/{ids}", title: "name" },
  })
  deleteMany(@Body() dto: BatchDto) {
    return dto;
  }

  @Post("loose")
  @McpTool({
    name: "delete_loose",
    description: "Deletes several of your things",
    scope: "things:write",
    sensitive: true,
    preview: { path: "/api/things/{ids}", title: "name" },
  })
  deleteLoose(@Body() dto: LooseBatchDto) {
    return dto;
  }
}

@Controller("admin")
@UseGuards(AdminGuard)
class AdminController {
  @Get(":name")
  @McpTool({ name: "list", description: "Admin listing" })
  list(@Param("name") name: string) {
    return { name };
  }

  @Post()
  @McpTool({
    name: "create",
    description: "Writes with the read scope",
    scope: "nexus:read",
  })
  create() {
    return {};
  }
}

async function documentFor(
  ...controllers: Array<new (...args: never[]) => unknown>
) {
  const moduleRef = await Test.createTestingModule({
    controllers,
    providers: [
      ForwardedIdentityGuard,
      AccessTokenVerifier,
      { provide: OIDC_CONFIG, useValue: (await createTestOidc()).config },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().build());
  await app.close();
  return doc as unknown as OpenApiDocumentLike;
}

describe("@McpTool", () => {
  it("adds the x-mcp extension to the operation, and nothing to undecorated routes", async () => {
    const doc = await documentFor(GoodController);
    expect(doc.paths["/"]?.get?.["x-mcp"]).toEqual({
      name: "list",
      description: "Lists your things",
    });
    expect(doc.paths["/{id}/done"]?.post?.["x-mcp"]).toEqual({
      name: "complete",
      description: "Marks it done",
      scope: "things:write",
      sensitive: true,
      preview: {
        path: "/api/things/{id}",
        title: "name",
        details: ["dueDate"],
        consequence: {
          path: "/api/things/{id}/usage",
          count: "entries",
          text: "{count} plan entries change",
        },
      },
      destructiveHint: false,
      idempotentHint: true,
    });
    expect(doc.paths["/{id}"]?.delete?.["x-mcp"]).toBeUndefined();
  });

  it.each([
    [{ name: "List", description: "x" }, /name "List"/],
    [{ name: "list", description: "  " }, /description is required/],
    [{ name: "list", description: "x", scope: "write" }, /scope "write"/],
    [
      { name: "del", description: "x", scope: "things:write", sensitive: true },
      /sensitive tool needs a preview/,
    ],
    [
      {
        name: "del",
        description: "x",
        sensitive: true,
        preview: { path: "/api/things/../admin", title: "name" },
      },
      /preview path/,
    ],
    [
      {
        name: "del",
        description: "x",
        sensitive: true,
        preview: { path: "/api/things/{id}", title: "a.b" },
      },
      /preview field "a.b"/,
    ],
    [
      {
        name: "x",
        description: "x",
        sensitive: true,
        preview: {
          path: "/api/things/{id}",
          title: "name",
          consequence: {
            path: "/api/things/{id}/usage",
            count: "entries",
            text: "<b>{count}</b> entries change",
          },
        },
      },
      /consequence text must be plain/,
    ],
    [
      {
        name: "x",
        description: "x",
        sensitive: true,
        preview: {
          path: "/api/things/{id}",
          title: "name",
          consequence: {
            path: "/api/things/../usage",
            count: "entries",
            text: "{count} entries change",
          },
        },
      },
      /consequence path/,
    ],
  ])("refuses invalid options %j at decoration time", (options, message) => {
    expect(() => McpTool(options)).toThrow(message);
  });
});

describe("checkMcpToolsInDocument", () => {
  it("accepts well-formed tools", async () => {
    expect(checkMcpToolsInDocument(await documentFor(GoodController))).toEqual(
      [],
    );
  });

  it("reports admin paths, unconstrained path params, write tools with the read scope and duplicate names", async () => {
    const problems = checkMcpToolsInDocument(
      await documentFor(GoodController, AdminController),
    );
    expect(problems).toEqual([
      expect.stringMatching(
        /^GET \/admin\/\{name\} \(list\): admin and internal routes/,
      ),
      expect.stringMatching(
        /^GET \/admin\/\{name\} \(list\): path parameter "name" needs a format/,
      ),
      expect.stringMatching(
        /^GET \/admin\/\{name\} \(list\): tool name "list" is already used by GET \/$/,
      ),
      expect.stringMatching(
        /^POST \/admin \(create\): admin and internal routes/,
      ),
      expect.stringMatching(
        /^POST \/admin \(create\): a POST tool needs its own scope, not nexus:read/,
      ),
    ]);
  });

  it("reports a preview placeholder that isn't a path parameter of the tool", () => {
    const doc = {
      paths: {
        "/{id}": {
          delete: {
            parameters: [
              { name: "id", in: "path", schema: { format: "uuid" } },
            ],
            "x-mcp": {
              name: "del",
              description: "x",
              scope: "things:write",
              sensitive: true,
              preview: { path: "/api/things/{thingId}", title: "name" },
            },
          },
        },
      },
    } as OpenApiDocumentLike;
    expect(checkMcpToolsInDocument(doc)).toEqual([
      'DELETE /{id} (del): preview placeholder "thingId" is not a path parameter or body field of the tool',
    ]);
  });

  it("accepts a list preview over an array body field of uuids with maxItems, and nothing looser", async () => {
    expect(checkMcpToolsInDocument(await documentFor(BatchController))).toEqual(
      [
        'POST /batch/loose (delete_loose): preview placeholder "ids" must be an array of uuid strings with maxItems',
      ],
    );
  });

  it("passes a consequence through and checks its placeholders", () => {
    const doc = {
      paths: {
        "/{id}": {
          delete: {
            parameters: [
              { name: "id", in: "path", schema: { format: "uuid" } },
            ],
            "x-mcp": {
              name: "del",
              description: "x",
              scope: "things:write",
              sensitive: true,
              preview: {
                path: "/api/things/{id}",
                title: "name",
                consequence: {
                  path: "/api/things/{other}/usage",
                  count: "entries",
                  text: "{count} entries change",
                },
              },
            },
          },
        },
      },
    } as OpenApiDocumentLike;
    expect(checkMcpToolsInDocument(doc)).toEqual([
      'DELETE /{id} (del): consequence placeholder "other" is not a path parameter of the tool',
    ]);
  });

  it("allows only one list placeholder per preview", () => {
    const list = {
      type: "array",
      maxItems: 5,
      items: { type: "string", format: "uuid" },
    };
    const doc = {
      paths: {
        "/batch": {
          post: {
            requestBody: {
              content: {
                "application/json": {
                  schema: { properties: { a: list, b: list } },
                },
              },
            },
            "x-mcp": {
              name: "two",
              description: "x",
              scope: "things:write",
              sensitive: true,
              preview: { path: "/api/things/{a}/{b}", title: "name" },
            },
          },
        },
      },
    } as OpenApiDocumentLike;
    expect(checkMcpToolsInDocument(doc)).toEqual([
      "POST /batch (two): a preview may list only one array field",
    ]);
  });

  it("requires an explicit scope on non-GET tools", () => {
    const doc: OpenApiDocumentLike = {
      paths: {
        "/": { patch: { "x-mcp": { name: "edit", description: "d" } } },
      },
    };
    expect(checkMcpToolsInDocument(doc)).toEqual([
      "PATCH / (edit): a PATCH tool needs its own scope, not nexus:read",
    ]);
  });
});

describe("checkMcpToolGuards", () => {
  it("flags tools behind AdminGuard and accepts ForwardedIdentityGuard", () => {
    expect(checkMcpToolGuards([GoodController])).toEqual([]);
    expect(checkMcpToolGuards([AdminController])).toEqual([
      "AdminController.list (list): MCP tools must not use AdminGuard",
      "AdminController.create (create): MCP tools must not use AdminGuard",
    ]);
  });
});
