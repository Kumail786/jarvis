import {
  AudioConfig,
  AudioInputStream,
  AudioStreamFormat,
  AutoDetectSourceLanguageConfig,
  AutoDetectSourceLanguageResult,
  PhraseListGrammar,
  PropertyId,
  ResultReason,
  SpeechConfig,
  SpeechRecognizer,
  type SpeechRecognitionResult,
} from "microsoft-cognitiveservices-speech-sdk";
import type { Logger } from "@jarvis/shared";
import type { SpeechToTextSession, STTProvider } from "./types.js";

/**
 * Live language identification across English and Urdu.
 *
 * An earlier attempt concluded that this Azure tier rejects multi-language auto-detect.
 * That was a misdiagnosis: the blocker was the locale itself. `ur-PK` is a valid *speech
 * synthesis* locale but is not a recognition locale, so including it made the service
 * reject the whole candidate set with "Invalid 'language' query parameter" — which read
 * like a tier limitation. `ur-IN` is the recognition locale for Urdu, and with it
 * continuous language identification works on this exact resource, verified end to end:
 * Urdu speech comes back in Urdu script, English speech comes back in English.
 *
 * Continuous (rather than at-start) identification is what allows switching language
 * mid-conversation, which is the normal case for a bilingual speaker.
 */
export const RECOGNITION_LANGUAGES = ["en-US", "ur-IN"] as const;

export class AzureSTTProvider implements STTProvider {
  constructor(
    private readonly key: string,
    private readonly region: string,
    private readonly logger: Logger,
  ) {}

  startSession(handlers: {
    onTranscript: (event: { text: string; isFinal: boolean; language?: string }) => void;
    onSpeechStart: (partialTranscript: string) => void;
    onError: (message: string) => void;
    /**
     * Domain words to bias recognition toward — project names, ticket prefixes, people.
     *
     * Recognition of an unfamiliar term degrades badly in a second language: a ticket id
     * like "ACME-1318" comes back as meaningless syllables. Biasing costs nothing at
     * runtime and fixes the problem at the source, which is better than correcting the
     * transcript afterwards.
     */
    phrases?: readonly string[];
  }): SpeechToTextSession {
    const speechConfig = SpeechConfig.fromSubscription(this.key, this.region);
    speechConfig.setProperty(PropertyId.SpeechServiceConnection_LanguageIdMode, "Continuous");

    const autoDetect = AutoDetectSourceLanguageConfig.fromLanguages([...RECOGNITION_LANGUAGES]);
    const format = AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
    const pushStream = AudioInputStream.createPushStream(format);
    const audioConfig = AudioConfig.fromStreamInput(pushStream);
    const recognizer = SpeechRecognizer.FromConfig(speechConfig, autoDetect, audioConfig);

    const detectedLanguage = (result: SpeechRecognitionResult): string | undefined => {
      try {
        return AutoDetectSourceLanguageResult.fromResult(result).language || undefined;
      } catch {
        // Identification metadata is absent on some results (e.g. very short utterances);
        // the transcript is still usable, so fall back to "unknown language" rather than failing.
        return undefined;
      }
    };

    if (handlers.phrases?.length) {
      const grammar = PhraseListGrammar.fromRecognizer(recognizer);
      for (const phrase of handlers.phrases) grammar.addPhrase(phrase);
      this.logger.debug(`Biasing recognition toward ${handlers.phrases.length} phrases`);
    }

    recognizer.recognizing = (_sender, event) => {
      if (event.result.reason === ResultReason.RecognizingSpeech) {
        handlers.onSpeechStart(event.result.text ?? "");
        if (event.result.text) {
          handlers.onTranscript({ text: event.result.text, isFinal: false });
        }
      }
    };
    recognizer.recognized = (_sender, event) => {
      if (event.result.reason === ResultReason.RecognizedSpeech && event.result.text) {
        const language = detectedLanguage(event.result);
        handlers.onTranscript({
          text: event.result.text,
          isFinal: true,
          ...(language ? { language } : {}),
        });
      }
    };
    recognizer.canceled = (_sender, event) => {
      this.logger.warn("Azure STT canceled", { reason: String(event.reason) });
      handlers.onError(event.errorDetails ?? "speech recognition canceled");
    };

    recognizer.startContinuousRecognitionAsync(
      () => this.logger.debug("Azure STT session started", { languages: RECOGNITION_LANGUAGES.join(",") }),
      (error) => handlers.onError(error),
    );

    return {
      pushAudio: (chunk) => pushStream.write(chunk),
      stop: () =>
        new Promise<void>((resolve) => {
          const finish = (): void => {
            recognizer.close();
            pushStream.close();
            resolve();
          };
          recognizer.stopContinuousRecognitionAsync(finish, finish);
        }),
    };
  }
}
