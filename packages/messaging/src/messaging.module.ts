import { DynamicModule, Global, Module } from "@nestjs/common";
import type {
  FactoryProvider,
  InjectionToken,
  ModuleMetadata,
  OptionalFactoryDependency,
  Provider,
} from "@nestjs/common";
import {
  AMQP_CONNECT,
  AmqpConnection,
  defaultConnect,
} from "./amqp-connection";
import type { AmqpConnect } from "./amqp-connection";
import type { IdempotencyStore } from "./idempotency-store";
import { IDEMPOTENCY_STORE } from "./idempotency-store";
import { MessageConsumers } from "./message-consumers";
import { MessagePublisher } from "./message-publisher";
import type { MessagingModuleOptions } from "./messaging-options";
import {
  MESSAGING_OPTIONS,
  resolveMessagingOptions,
} from "./messaging-options";
import { OutboxService } from "./outbox.service";
import type { OutboxStore } from "./outbox-store";
import { OUTBOX_STORE } from "./outbox-store";

/** A store built from other providers, e.g. the service's `PrismaService`. */
export interface StoreFactory<S> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  useFactory: (...deps: any[]) => S | Promise<S>;
  inject?: Array<InjectionToken | OptionalFactoryDependency>;
}

export interface MessagingModuleSetup extends MessagingModuleOptions {
  /** Needed for `OutboxService`. */
  outbox?: StoreFactory<OutboxStore>;
  /** Needed for `MessageConsumers`. */
  idempotency?: StoreFactory<IdempotencyStore>;
  /** Modules that export what the store factories inject. */
  imports?: ModuleMetadata["imports"];
  /** Replaces the broker connection, for tests. */
  connect?: AmqpConnect;
}

const EXPORTED = [
  AmqpConnection,
  MessagePublisher,
  OutboxService,
  MessageConsumers,
];

/**
 * Register once in the root module. Global, so every module can inject the
 * publisher, the outbox and the consumer registry without importing it again.
 */
@Global()
@Module({})
export class MessagingModule {
  static forRoot(setup: MessagingModuleSetup): DynamicModule {
    const { outbox, idempotency, imports, connect, ...options } = setup;
    const providers: Provider[] = [
      // Resolved in a factory so validation runs when the app boots, not
      // when the module file is imported.
      {
        provide: MESSAGING_OPTIONS,
        useFactory: () => resolveMessagingOptions(options),
      },
      { provide: AMQP_CONNECT, useValue: connect ?? defaultConnect },
      ...EXPORTED,
    ];
    if (outbox !== undefined)
      providers.push(storeProvider(OUTBOX_STORE, outbox));
    if (idempotency !== undefined) {
      providers.push(storeProvider(IDEMPOTENCY_STORE, idempotency));
    }
    return {
      module: MessagingModule,
      imports: imports ?? [],
      providers,
      exports: [MESSAGING_OPTIONS, ...EXPORTED],
    };
  }
}

function storeProvider<S>(
  token: symbol,
  factory: StoreFactory<S>,
): FactoryProvider<S> {
  return {
    provide: token,
    useFactory: factory.useFactory,
    inject: factory.inject ?? [],
  };
}
