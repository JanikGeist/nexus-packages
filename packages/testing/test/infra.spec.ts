import { createTestBroker, createTestDatabase } from "../src";
import { ENV, uniqueName } from "../src/infra";

describe("without the global setup", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    for (const name of Object.values(ENV)) delete process.env[name];
  });
  afterAll(() => {
    process.env = saved;
  });

  it("createTestDatabase says how to start the containers", async () => {
    await expect(createTestDatabase()).rejects.toThrow(
      /NEXUS_IT_MYSQL_URL is not set.*global-setup/,
    );
  });

  it("createTestBroker says how to start the containers", async () => {
    await expect(createTestBroker()).rejects.toThrow(
      /NEXUS_IT_RABBITMQ_API is not set/,
    );
  });
});

describe("uniqueName", () => {
  it("is a valid MySQL database and vhost name and never repeats", () => {
    const names = new Set(Array.from({ length: 100 }, () => uniqueName("it")));
    expect(names.size).toBe(100);
    for (const name of names) expect(name).toMatch(/^it_[a-z0-9]+$/);
  });
});
