import { Inject, Injectable } from "@nestjs/common";
import type { EnvelopeOptions, MessageEnvelope } from "./envelope";
import { createEnvelope } from "./envelope";
import { AmqpConnection } from "./amqp-connection";
import type { ResolvedMessagingOptions } from "./messaging-options";
import {
  COMMANDS_EXCHANGE,
  EVENTS_EXCHANGE,
  MESSAGING_OPTIONS,
} from "./messaging-options";

/** How long a publish may wait for the broker before it fails. */
const PUBLISH_TIMEOUT_MS = 10_000;

/** Where a message goes: the exchange and its routing key. */
export interface Destination {
  exchange: string;
  routingKey: string;
}

/**
 * Publishes straight to the broker and resolves once the broker has confirmed
 * the message. It fails if the broker is unreachable, so for anything that must
 * not be lost, use `OutboxService` instead.
 *
 * Commands are published `mandatory`: a command always has one owner, so one
 * that no queue is bound for fails with `PublishRejectedError`. An event
 * nobody subscribes to yet is normal and is dropped by the broker.
 */
@Injectable()
export class MessagePublisher {
  constructor(
    @Inject(MESSAGING_OPTIONS)
    private readonly options: ResolvedMessagingOptions,
    private readonly amqp: AmqpConnection,
  ) {}

  /** A fact about this service's data, e.g. `files.file.deleted`. */
  async publishEvent<T>(
    type: string,
    data: T,
    options?: EnvelopeOptions,
  ): Promise<MessageEnvelope<T>> {
    const envelope = this.event(type, data, options);
    await this.send(this.eventDestination(type), envelope);
    return envelope;
  }

  /** Work for the one service that owns `routingKey`, e.g. `notifications.send`. */
  async sendCommand<T>(
    routingKey: string,
    data: T,
    options?: EnvelopeOptions,
  ): Promise<MessageEnvelope<T>> {
    const envelope = this.command(routingKey, data, options);
    await this.send(commandDestination(routingKey), envelope);
    return envelope;
  }

  /** Builds an event envelope, checking the type is in this service's namespace. */
  event<T>(
    type: string,
    data: T,
    options?: EnvelopeOptions,
  ): MessageEnvelope<T> {
    const prefix = `${this.options.serviceName}.`;
    if (!type.startsWith(prefix) || type.split(".").length !== 3) {
      // The broker's topic permissions would refuse it and close the channel.
      throw new Error(
        `event type "${type}" must be ${prefix}<aggregate>.<event>`,
      );
    }
    return createEnvelope(type, data, this.options.source, options);
  }

  command<T>(
    routingKey: string,
    data: T,
    options?: EnvelopeOptions,
  ): MessageEnvelope<T> {
    if (routingKey.trim() === "") {
      throw new Error("command routing key is empty");
    }
    return createEnvelope(routingKey, data, this.options.source, options);
  }

  eventDestination(type: string): Destination {
    return { exchange: EVENTS_EXCHANGE, routingKey: type };
  }

  isConnected(): boolean {
    return this.amqp.isConnected();
  }

  /** Publishes a ready-made envelope. Used by the outbox relay. */
  async send(
    destination: Destination,
    envelope: MessageEnvelope,
  ): Promise<void> {
    await this.amqp.publish(
      destination.exchange,
      destination.routingKey,
      Buffer.from(JSON.stringify(envelope)),
      {
        messageId: envelope.id,
        // Checked by the broker against the connection's user; consumers
        // trust it as the caller.
        userId: this.options.serviceName,
        appId: envelope.source,
        type: envelope.type,
        contentType: "application/json",
        persistent: true,
        mandatory: destination.exchange === COMMANDS_EXCHANGE,
        timestamp: Math.floor(Date.parse(envelope.occurredAt) / 1000),
        ...(envelope.correlationId !== undefined
          ? { correlationId: envelope.correlationId }
          : {}),
        timeout: PUBLISH_TIMEOUT_MS,
      },
    );
  }
}

export function commandDestination(routingKey: string): Destination {
  return { exchange: COMMANDS_EXCHANGE, routingKey };
}
