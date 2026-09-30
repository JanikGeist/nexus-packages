import {
  PoisonMessageError,
  createEnvelope,
  parseEnvelope,
} from "../src/envelope";

describe("createEnvelope", () => {
  it("builds a versioned envelope with a fresh id", () => {
    const at = new Date("2026-09-30T10:00:00Z");
    const a = createEnvelope("todos.todo.done", { x: 1 }, "nexus-todos", {
      occurredAt: at,
      correlationId: "c-1",
    });
    const b = createEnvelope("todos.todo.done", { x: 1 }, "nexus-todos");
    expect(a).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      type: "todos.todo.done",
      version: 1,
      occurredAt: "2026-09-30T10:00:00.000Z",
      source: "nexus-todos",
      correlationId: "c-1",
      data: { x: 1 },
    });
    expect(b).not.toHaveProperty("correlationId");
    expect(a.id).not.toBe(b.id);
  });
});

describe("parseEnvelope", () => {
  it("round-trips an envelope", () => {
    const envelope = createEnvelope("a.b.c", { ok: true }, "nexus-a");
    expect(parseEnvelope(Buffer.from(JSON.stringify(envelope)))).toEqual(
      envelope,
    );
  });

  it.each([
    ["not json", "{"],
    ["not an object", "[1]"],
    ["missing fields", JSON.stringify({ id: "x", data: {} })],
  ])("rejects %s as poison", (_, body) => {
    expect(() => parseEnvelope(Buffer.from(body))).toThrow(PoisonMessageError);
  });

  it("names the invalid fields", () => {
    expect(() =>
      parseEnvelope(
        Buffer.from(
          JSON.stringify({
            id: "x",
            type: "",
            version: "1",
            occurredAt: "t",
            source: "s",
          }),
        ),
      ),
    ).toThrow("type, version, data");
  });
});
