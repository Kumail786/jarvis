/** Latin and Urdu/Arabic sentence terminators — "۔" is the Urdu full stop (U+06D4). */
const TERMINATORS = /[.!?۔؟]/;
const MAX_BUFFERED_CHARS = 220;

/**
 * Splits a token stream into speakable chunks.
 *
 * Voice is why this exists: waiting for a whole response before synthesising adds
 * seconds of dead air, but handing single tokens to TTS produces choppy audio. Sentences
 * are the natural unit, with a hard character cap so a model that never punctuates
 * still gets spoken instead of buffering forever.
 */
export class SentenceChunker {
  private buffer = "";

  constructor(private readonly onChunk: (chunk: string) => void) {}

  push(text: string): void {
    this.buffer += text;

    for (;;) {
      const index = this.findFlushIndex();
      if (index === -1) break;
      const chunk = this.buffer.slice(0, index + 1).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (chunk) this.onChunk(chunk);
    }
  }

  /** Index of the character to cut after, or -1 if the buffer isn't ready to flush. */
  private findFlushIndex(): number {
    for (let i = 0; i < this.buffer.length; i += 1) {
      const char = this.buffer[i];
      if (char && TERMINATORS.test(char)) {
        const next = this.buffer[i + 1];
        // Require whitespace after the terminator so "3.5" or "e.g." don't split mid-sentence.
        if (next === undefined) continue;
        if (/\s/.test(next)) return i;
      }
    }
    if (this.buffer.length > MAX_BUFFERED_CHARS) {
      const lastSpace = this.buffer.lastIndexOf(" ", MAX_BUFFERED_CHARS);
      return lastSpace > 0 ? lastSpace : MAX_BUFFERED_CHARS;
    }
    return -1;
  }

  /** Emits whatever is left; call once the turn is finished. */
  flush(): void {
    const remaining = this.buffer.trim();
    this.buffer = "";
    if (remaining) this.onChunk(remaining);
  }

  reset(): void {
    this.buffer = "";
  }
}
