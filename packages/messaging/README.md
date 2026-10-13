# @janikgeist/nexus-messaging

RabbitMQ messaging for the NexusOfConstructs NestJS services: a publisher, a
transactional outbox and idempotent consumers on the topology that nexus-infra
declares (TKT-13).

| Exchange         | Type   | Carries                                                                       |
| ---------------- | ------ | ----------------------------------------------------------------------------- |
| `nexus.events`   | topic  | Facts, routing key `<service>.<aggregate>.<event>`, e.g. `files.file.deleted` |
| `nexus.commands` | direct | Work with one owner, e.g. `notifications.send`                                |
| `nexus.dlx`      | topic  | Dead letters, routed to each queue's parking queue                            |

**Rule of thumb:** if the caller needs the answer to reply to the user, keep HTTP
with a delegation JWT. If it is telling others that something happened, or asking
for work that can finish later, use the broker.

Every message body is an envelope:

```json
{
  "id": "uuid",
  "type": "files.file.deleted",
  "version": 1,
  "occurredAt": "ISO-8601",
  "source": "nexus-files",
  "correlationId": "optional",
  "data": {}
}
```

AMQP `message_id` is the envelope `id`, and `user_id` is the service's broker
user. RabbitMQ rejects a `user_id` that isn't the connection's user, so a
consumer can trust it as the caller, the way it trusts the JWT `caller` claim.

## Setup

1. The service's broker user and password exist in nexus-infra (`RABBITMQ_<SERVICE>_PASSWORD`).
2. Set `AMQP_URL=amqp://<service>:<password>@rabbitmq:5672/nexus` in the service's `.env`.
3. Add the Prisma models the stores use (skip `ProcessedMessage` if the service
   only publishes, and `OutboxMessage` if it only consumes):

   ```prisma
   model OutboxMessage {
     id         String    @id @db.Char(36)
     exchange   String    @db.VarChar(64)
     routingKey String    @db.VarChar(255)
     payload    Json
     attempts   Int       @default(0)
     lastError  String?   @db.VarChar(1000)
     createdAt  DateTime  @default(now())
     sentAt     DateTime?

     @@index([sentAt, createdAt])
     @@map("outbox_messages")
   }

   model ProcessedMessage {
     messageId   String   @db.Char(36)
     consumer    String   @db.VarChar(255)
     processedAt DateTime @default(now())

     @@id([messageId, consumer])
     @@index([processedAt])
     @@map("processed_messages")
   }
   ```

4. Register the module once, in the root module:

   ```ts
   import {
     MessagingModule,
     prismaIdempotencyStore,
     prismaOutboxStore,
   } from "@janikgeist/nexus-messaging";
   import type { Prisma } from "@prisma/client";

   MessagingModule.forRoot({
     serviceName: "todos",
     imports: [PrismaModule],
     outbox: {
       inject: [PrismaService],
       useFactory: (prisma: PrismaService) =>
         prismaOutboxStore<Prisma.TransactionClient>(
           (tx) => (tx ?? prisma).outboxMessage,
         ),
     },
     idempotency: {
       inject: [PrismaService],
       useFactory: (prisma: PrismaService) =>
         prismaIdempotencyStore(() => prisma.processedMessage),
     },
   });
   ```

| Option        | Default               | Notes                                                 |
| ------------- | --------------------- | ----------------------------------------------------- |
| `serviceName` | required              | Broker user, `user_id`, queue prefix and event prefix |
| `url`         | `AMQP_URL`            | Its user must equal `serviceName`                     |
| `source`      | `nexus-<serviceName>` | Envelope `source`                                     |
| `prefetch`    | `10`                  | Unacknowledged deliveries per consumer channel        |

The configuration is validated when the app boots and throws
`MessagingConfigError` listing every problem. The broker connection itself is
made in the background, so the service starts while the broker is down.

## Publishing

Use the outbox for anything that must not be lost. The message is written to the
service's database, inside the domain transaction when you pass one, and a relay
publishes it every second (and right away without a transaction). It survives
broker outages and restarts, and messages go out in order.

```ts
await this.prisma.$transaction(async (tx) => {
  await tx.file.delete({ where: { id } });
  await this.outbox.enqueueEvent("files.file.deleted", { fileId: id }, { tx });
});

await this.outbox.enqueueCommand("notifications.send", payload);
```

`MessagePublisher.publishEvent` / `sendCommand` publish directly and resolve once
the broker confirms; they fail if the broker is unreachable.

An event type must be in the service's own namespace (`todos.<aggregate>.<event>`):
the broker's topic permissions refuse anything else.

## Consuming

```ts
@Injectable()
export class FileCleanup implements OnModuleInit {
  constructor(private readonly consumers: MessageConsumers) {}

  async onModuleInit() {
    await this.consumers.register<FileDeleted>({
      purpose: "file-cleanup", // queue todos.file-cleanup
      bindings: [
        { exchange: EVENTS_EXCHANGE, routingKey: "files.file.deleted" },
      ],
      validate: (data) => toFileDeleted(data), // throw → parked at once
      handle: async ({ data, caller }) => {
        await this.todos.clearAttachment(data.fileId);
      },
    });
  }
}
```

- The queue `<serviceName>.<purpose>` is a durable quorum queue with
  `x-delivery-limit: 5`. Its parking queue `<queue>.dlq` is bound to `nexus.dlx`.
- A handler that throws is requeued. RabbitMQ 4 counts the limit as retries, so a
  message that keeps failing is delivered 6 times (the first delivery plus 5
  retries) and then parked. The log line counts `delivery n/6`.
- A failed `validate`, an unparseable body, a missing `user_id`, or a
  `PoisonMessageError` from the handler parks the message immediately.
- Handled message ids are recorded per queue and a redelivered duplicate is acked
  without running the handler again. Delivery is at least once: a handler should
  still tolerate running twice.
- Parked messages can be inspected at `/rabbitmq/` (Queues → `<queue>.dlq` → Get messages).

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Part of
[Nexus of Constructs](https://nexusofconstructs.de)
([source](https://github.com/JanikGeist/nexus-packages)); provided as is,
without support.
