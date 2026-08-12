import { ResultReason, SpeechConfig, SpeechSynthesisOutputFormat, SpeechSynthesizer } from "microsoft-cognitiveservices-speech-sdk";
import type { TTSProvider } from "./types.js";

/** Confirmed current Azure neural voices (json2video.com/ai-voices/azure/voices/ur-pk-uzmaneural). */
const DEFAULT_VOICE = "en-US-AvaMultilingualNeural";
const VOICE_BY_LANGUAGE: Record<string, string> = {
  "en-US": DEFAULT_VOICE,
  "ur-PK": "ur-PK-UzmaNeural",
};

export class AzureTTSProvider implements TTSProvider {
  constructor(
    private readonly key: string,
    private readonly region: string,
  ) {}

  synthesize(text: string, language?: string): Promise<ArrayBuffer> {
    const speechConfig = SpeechConfig.fromSubscription(this.key, this.region);
    const voice = language ? VOICE_BY_LANGUAGE[language] : undefined;
    speechConfig.speechSynthesisVoiceName = voice ?? DEFAULT_VOICE;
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
