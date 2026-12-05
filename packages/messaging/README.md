# @nexusofconstructs/messaging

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
     routingKey String    @map("routing_key") @db.VarChar(255)
     payload    Json
     attempts   Int       @default(0)
     lastError  String?   @map("last_error") @db.VarChar(1000)
     lastAttemptAt DateTime? @map("last_attempt_at")
     createdAt  DateTime  @default(now()) @map("created_at")
     sentAt     DateTime? @map("sent_at")

     @@index([sentAt, createdAt])
     @@map("outbox_messages")
   }

   model ProcessedMessage {
     messageId   String   @map("message_id") @db.Char(36)
     consumer    String   @db.VarChar(255)
     processedAt DateTime @default(now()) @map("processed_at")

     @@id([messageId, consumer])
     @@index([processedAt])
     @@map("processed_messages")
   }
   ```

   The relay claims outbox rows with a raw query, so the table and column names
   above (`outbox_messages`, `sent_at`, `attempts`, `last_attempt_at`,
   `created_at`) are required.

4. Register the module once, in the root module:

   ```ts
   import {
     MessagingModule,
     prismaIdempotencyStore,
     prismaOutboxStore,
   } from "@nexusofconstructs/messaging";
   import type { Prisma } from "@prisma/client";

   MessagingModule.forRoot({
     serviceName: "todos",
     imports: [PrismaModule],
     outbox: {
       inject: [PrismaService],
       useFactory: (prisma: PrismaService) =>
         prismaOutboxStore<Prisma.TransactionClient>(prisma),
     },
     idempotency: {
       inject: [PrismaService],
       useFactory: (prisma: PrismaService) =>
         prismaIdempotencyStore<Prisma.TransactionClient>(prisma),
     },
   });
   ```

| Option        | Default               | Notes                                                 |
| ------------- | --------------------- | ----------------------------------------------------- |
| `serviceName` | required              | Broker user, `user_id`, queue prefix and event prefix |
| `url`         | `AMQP_URL`            | Its user must equal `serviceName`                     |
| `source`      | `nexus-<serviceName>` | Envelope `source`                                     |
| `prefetch`    | `10`                  | Unacknowledged deliveries per consumer channel        |
| `concurrency` | `2`                   | Messages handled at once, across all consumers        |

The configuration is validated when the app boots and throws
`MessagingConfigError` listing every problem. The broker connection itself is
made in the background, so the service starts while the broker is down.

## Publishing

Use the outbox for anything that must not be lost. The message is written to the
service's database, inside the domain transaction when you pass one, and a relay
publishes it within a second (right away without a transaction; an idle relay
polls less often, up to every 30 s, and speeds up again on the next enqueue). It survives
broker outages and restarts, and messages go out oldest first.

```ts
await this.prisma.$transaction(async (tx) => {
  await tx.file.delete({ where: { id } });
  await this.outbox.enqueueEvent("files.file.deleted", { fileId: id }, { tx });
});

await this.outbox.enqueueCommand("notifications.send", payload);
```

Write a notification or event that follows a domain change into that change's
transaction (`{ tx }`): then both happen, or neither.

`MessagePublisher.publishEvent` / `sendCommand` publish directly and resolve once
the broker confirms; they fail if the broker is unreachable.

Commands are published `mandatory`. A command always has one owner, so one that
no queue is bound for fails with `PublishRejectedError` (`reason: "unroutable"`),
as does a publish the broker nacks (`"nacked"`). Events are not mandatory: an
event nobody subscribes to yet is dropped by the broker, as pub/sub intends.

How the relay deals with failures:

- The broker is unavailable (not connected, publish timeout): the pass stops and
  nothing is counted, so an outage never parks a message. The next tick retries.
- The broker refuses a message (`PublishRejectedError`): its `attempts` go up, the
  pass moves on to the next message, and it is retried 4 s, 16 s, 64 s and 256 s
  after its last attempt. After 5 attempts it is **parked**: kept in the table with
  its `last_error`, never sent again, and logged as
  `outbox: parked <routing key> <id> after 5 attempts`. Fix the cause (e.g. the
  consumer's queue), then
  `UPDATE outbox_messages SET attempts = 0, last_attempt_at = NULL WHERE id = …`
  sends it again.
- Each pass locks the rows it publishes (`FOR UPDATE SKIP LOCKED`, READ
  COMMITTED), so a second instance's relay skips them instead of sending them
  twice.

An event type must be in the service's own namespace (`todos.<aggregate>.<event>`):
the broker's topic permissions refuse anything else.

## Consuming

```ts
@Injectable()
export class FileCleanup implements OnModuleInit {
  constructor(private readonly consumers: MessageConsumers) {}

  async onModuleInit() {
    await this.consumers.register<FileDeleted, Prisma.TransactionClient>({
      purpose: "file-cleanup", // queue todos.file-cleanup
      bindings: [
        { exchange: EVENTS_EXCHANGE, routingKey: "files.file.deleted" },
      ],
      validate: (data) => toFileDeleted(data), // throw → parked at once
      handle: async ({ data, tx }) => {
        await tx.todo.updateMany({
          where: { attachmentId: data.fileId },
          data: { attachmentId: null },
        });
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
- An immediate requeue brings a failing message straight back. Pass
  `retry: { delayMs }` to `register` to wait instead: the consumer publishes a
  copy with that per-message TTL to `nexus.dlx` as `<queue>.retry`, acks the
  original once the broker confirmed the copy, and the retry queue
  `<queue>.retry` dead-letters it back as `<queue>.due`, which the queue is
  bound to. The copy carries the retry count in `x-nexus-retries`, the
  original publisher in `x-nexus-caller` and the routing key it first came by
  in `x-nexus-routing-key` (its own `user_id` is the consuming service's, so
  these headers are only trusted on a message whose `user_id` is the service
  itself). It is still parked after 6 deliveries, and if the copy
  can't be published the message is requeued at once. Changing `delayMs` needs
  no queue change. The broker permissions nexus-infra gives every service
  already cover it (`<service>.*` queues, `nexus.dlx` with `<service>.` keys).
- A failed `validate`, an unparseable body, a missing `user_id`, an envelope
  `type` that isn't the routing key the message came by, or a
  `PoisonMessageError` from the handler parks the message immediately.
- Every message is handled in one database transaction, passed as `tx`, that
  first records the message id for the queue. Write through `tx`: the handler's
  writes and the record commit together, so a redelivered message is handled
  once, and a failed handler leaves nothing behind. A duplicate is acked without
  running the handler. Effects outside the database (an HTTP call, a push) are
  still at least once. The transaction may run 30 s. Anything that should only
  happen once the writes are visible (telling open streams, say) goes in
  `afterCommit(fn)`: it runs after the commit and the ack, never on failure.
- Each such transaction holds a pooled database connection, so at most
  `concurrency` messages (default 2) are handled at a time across all of the
  service's consumers; the others wait unacknowledged.
- Parked messages can be inspected at `/rabbitmq/` (Queues → `<queue>.dlq` → Get messages).

## License

[Apache License 2.0](LICENSE), see also [NOTICE](NOTICE). Part of
[Nexus of Constructs](https://nexusofconstructs.de)
([source](https://github.com/JanikGeist/nexus-packages)); provided as is,
without support.
