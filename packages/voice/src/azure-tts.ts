import { ResultReason, SpeechConfig, SpeechSynthesisOutputFormat, SpeechSynthesizer } from "microsoft-cognitiveservices-speech-sdk";
import type { TTSProvider } from "./types.js";

const DEFAULT_VOICE = "en-US-AvaMultilingualNeural";

/**
 * Recognition locales and synthesis locales are not the same set, which is easy to get
 * wrong: Urdu recognition is `ur-IN` (there is no `ur-PK` recognizer), while the Urdu
 * *voice* is `ur-PK-UzmaNeural` (there is no `ur-IN` neural voice). Both spellings map
 * here so a transcript tagged either way still speaks Urdu.
 */
const VOICE_BY_LANGUAGE: Record<string, string> = {
  "en-US": DEFAULT_VOICE,
  "ur-IN": "ur-PK-UzmaNeural",
  "ur-PK": "ur-PK-UzmaNeural",
  "hi-IN": "hi-IN-SwaraNeural",
};

/** Picks a voice from a recognition locale, tolerating bare language codes like "ur". */
export function voiceForLanguage(language?: string): string {
  if (!language) return DEFAULT_VOICE;
  const exact = VOICE_BY_LANGUAGE[language];
  if (exact) return exact;
  const base = language.split("-")[0];
  const match = Object.entries(VOICE_BY_LANGUAGE).find(([locale]) => locale.split("-")[0] === base);
  return match?.[1] ?? DEFAULT_VOICE;
}

export class AzureTTSProvider implements TTSProvider {
  constructor(
    private readonly key: string,
    private readonly region: string,
  ) {}

  synthesize(text: string, language?: string): Promise<ArrayBuffer> {
    const speechConfig = SpeechConfig.fromSubscription(this.key, this.region);
    speechConfig.speechSynthesisVoiceName = voiceForLanguage(language);
    speechConfig.speechSynthesisOutputFormat = SpeechSynthesisOutputFormat.Audio16Khz32KBitRateMonoMp3;
    const synthesizer = new SpeechSynthesizer(speechConfig, null);

    return new Promise((resolve, reject) => {
      synthesizer.speakTextAsync(
        text,
        (result) => {
          synthesizer.close();
          if (result.reason === ResultReason.SynthesizingAudioCompleted) {
            resolve(result.audioData);
          } else {
            reject(new Error(result.errorDetails || "speech synthesis failed"));
          }
        },
        (error) => {
          synthesizer.close();
          reject(new Error(error));
        },
      );
    });
  }
}
