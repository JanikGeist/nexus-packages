import { Injectable, Module } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { MessageConsumers } from "../src/message-consumers";
import { MessagePublisher } from "../src/message-publisher";
import { MessagingModule } from "../src/messaging.module";
import { MessagingConfigError } from "../src/messaging-options";
import { OutboxService } from "../src/outbox.service";
import {
  MemoryIdempotencyStore,
  MemoryOutboxStore,
  fakeBroker,
} from "./helpers";

@Injectable()
class FakePrisma {
  readonly outbox = new MemoryOutboxStore();
  readonly processed = new MemoryIdempotencyStore();
}

@Module({ providers: [FakePrisma], exports: [FakePrisma] })
class FakePrismaModule {}

const URL = "amqp://todos:secret@rabbitmq:5672/nexus";

describe("MessagingModule", () => {
  it("wires the publisher, outbox and consumers with the service's stores", async () => {
    const broker = fakeBroker();
    const moduleRef = await Test.createTestingModule({
      imports: [
        MessagingModule.forRoot({
          serviceName: "todos",
          url: URL,
          connect: broker.connect,
          imports: [FakePrismaModule],
          outbox: {
            inject: [FakePrisma],
            useFactory: (p: FakePrisma) => p.outbox,
          },
          idempotency: {
            inject: [FakePrisma],
            useFactory: (p: FakePrisma) => p.processed,
          },
        }),
      ],
    }).compile();

    const prisma = moduleRef.get(FakePrisma);
    await moduleRef.get(OutboxService).enqueueCommand("notifications.send", {});
    expect(prisma.outbox.add).toHaveBeenCalled();
    await expect(
      moduleRef.get(MessageConsumers).register({
        purpose: "send",
        bindings: [],
        handle: jest.fn(),
      }),
    ).resolves.toBeUndefined();
    expect(moduleRef.get(MessagePublisher)).toBeInstanceOf(MessagePublisher);
    await moduleRef.close();
  });

  it("fails at boot on invalid configuration", async () => {
    await expect(
      Test.createTestingModule({
        imports: [
          MessagingModule.forRoot({
            serviceName: "todos",
            url: "amqp://files:x@rabbitmq/nexus",
            connect: fakeBroker().connect,
          }),
        ],
      }).compile(),
    ).rejects.toThrow(MessagingConfigError);
  });
});
