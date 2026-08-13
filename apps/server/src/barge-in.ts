/**
 * Whether a partial transcript is a real interruption or just noise.
 *
 * The recognizer emits a hypothesis for anything it hears, including a cough, a keyboard,
 * or Jarvis's own voice coming back through the speakers. Acting on every one of those is
 * expensive in a way that is easy to miss: barging in cancels the *entire* remainder of the
 * reply, not just the sentence currently playing. One spurious trigger three seconds into a
 * six-sentence answer silences the other five, which presents as "it never speaks long
 * replies" rather than as an interruption bug.
 *
 * So a hypothesis has to look like someone actually talking: either more than one word, or
 * one reasonably long one. That still catches deliberate single-word interruptions ("stop",
 * "wait", "ruko") while ignoring the one- and two-character fragments the recognizer emits
 * when it is unsure. It does not help against echo — the words there are real words — which
 * is what the capture-side echo cancellation is for.
 */
const MIN_SINGLE_WORD_LENGTH = 4;

export function isDeliberateInterruption(partialTranscript: string): boolean {
  const text = partialTranscript.trim();
  if (!text) return false;

  const words = text.split(/\s+/).filter(Boolean);
  if (words.length > 1) return true;

  return (words[0]?.length ?? 0) >= MIN_SINGLE_WORD_LENGTH;
}
