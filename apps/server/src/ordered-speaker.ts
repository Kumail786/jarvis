export interface OrderedSpeakerOptions {
  /** Turns one sentence into audio bytes. */
  synthesize(text: string, language?: string): Promise<ArrayBuffer>;
  /** Delivers one finished chunk. Called strictly in the order chunks were queued. */
  deliver(audio: ArrayBuffer): void;
  onError?(error: unknown): void;
  language?: string | undefined;
}

export interface OrderedSpeaker {
  /** Queue a sentence. Synthesis starts immediately; delivery waits its turn. */
  push(text: string): void;
  /** Abandon anything not yet delivered — used for barge-in and for superseded turns. */
  cancel(): void;
}

/**
 * Speaks sentences in the order they were written, not the order they finish synthesizing.
 *
 * Replies are chunked per sentence so speech can start before the model finishes, and each
 * chunk is a separate speech-synthesis request. Those requests take different amounts of
 * time — a four-word sentence comes back well before a thirty-word one — so firing them
 * off and sending each as it resolves delivers them jumbled, which sounds like the reply
 * being read out of order.
 *
 * Synthesis still runs concurrently (serializing it would add up the latency of every
 * sentence); only delivery is serialized, by chaining each chunk behind the previous one.
 */
export function createOrderedSpeaker(options: OrderedSpeakerOptions): OrderedSpeaker {
  const { synthesize, deliver, onError, language } = options;
  let chain: Promise<void> = Promise.resolve();
  let cancelled = false;

  return {
    push(text: string): void {
      if (cancelled) return;
      // Start now so chunks synthesize in parallel...
      const pending = synthesize(text, language);
      // ...but only hand it over once everything queued before it has been delivered.
      chain = chain
        .then(async () => {
          const audio = await pending;
          if (cancelled) return;
          deliver(audio);
        })
        .catch((error: unknown) => {
          onError?.(error);
        });
    },

    cancel(): void {
      cancelled = true;
    },
  };
}
