import { openApiOperations } from "../src";

describe("openApiOperations", () => {
  it("lists every method of every path, sorted", () => {
    expect(
      openApiOperations({
        paths: {
          "/{id}": { get: {}, patch: {}, delete: {}, parameters: [] },
          "/": { post: {}, get: {} },
          "/labels/{id}": { patch: {} },
        },
      }),
    ).toEqual([
      "DELETE /{id}",
      "GET /",
      "GET /{id}",
      "PATCH /labels/{id}",
      "PATCH /{id}",
      "POST /",
    ]);
  });
});
