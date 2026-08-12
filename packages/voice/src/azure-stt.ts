import {
  AudioConfig,
  AudioInputStream,
  AudioStreamFormat,
  AutoDetectSourceLanguageConfig,
  ResultReason,
  SpeechConfig,
  SpeechRecognizer,
} from "microsoft-cognitiveservices-speech-sdk";
import type { Logger } from "@jarvis/shared";
import type { SpeechToTextSession, STTProvider } from "./types.js";

/** English + Urdu (Pakistan) — the languages the source spec calls for (§16). */
const CANDIDATE_LANGUAGES = ["en-US", "ur-PK"];

export class AzureSTTProvider implements STTProvider {
  constructor(
    private readonly key: string,
    private readonly region: string,
    private readonly logger: Logger,
  ) {}

  startSession(handlers: {
    onTranscript: (event: { text: string; isFinal: boolean; language?: string }) => void;
    onSpeechStart: () => void;
    onError: (message: string) => void;
  }): SpeechToTextSession {
    const speechConfig = SpeechConfig.fromSubscription(this.key, this.region);
    const format = AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
    const pushStream = AudioInputStream.createPushStream(format);
    const audioConfig = AudioConfig.fromStreamInput(pushStream);
    const autoDetect = AutoDetectSourceLanguageConfig.fromLanguages(CANDIDATE_LANGUAGES);
    const recognizer = SpeechRecognizer.FromConfig(speechConfig, autoDetect, audioConfig);

    recognizer.recognizing = (_sender, event) => {
      if (event.result.reason === ResultReason.RecognizingSpeech) {
        handlers.onSpeechStart();
        if (event.result.text) {
          handlers.onTranscript({ text: event.result.text, isFinal: false });
        }
      }
    };
    recognizer.recognized = (_sender, event) => {
      if (event.result.reason === ResultReason.RecognizedSpeech && event.result.text) {
        handlers.onTranscript({ text: event.result.text, isFinal: true });
      }
    };
    recognizer.canceled = (_sender, event) => {
      this.logger.warn("Azure STT canceled", { reason: String(event.reason) });
      handlers.onError(event.errorDetails ?? "speech recognition canceled");
    };

    recognizer.startContinuousRecognitionAsync(
      () => this.logger.debug("Azure STT session started"),
      (error) => handlers.onError(error),
    );

    return {
      pushAudio: (chunk) => pushStream.write(chunk),
      stop: () =>
        new Promise<void>((resolve) => {
          const finish = () => {
            recognizer.close();
            pushStream.close();
            resolve();
          };
          recognizer.stopContinuousRecognitionAsync(finish, finish);
        }),
    };
  }
}
