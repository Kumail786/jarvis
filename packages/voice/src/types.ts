export interface TranscriptEvent {
  text: string;
  isFinal: boolean;
  language?: string;
}

export interface SpeechToTextSession {
  /** Push a chunk of 16kHz 16-bit mono PCM audio. */
  pushAudio(chunk: ArrayBuffer): void;
  stop(): Promise<void>;
}

export interface STTProvider {
  startSession(handlers: {
    onTranscript: (event: TranscriptEvent) => void;
    onSpeechStart: (partialTranscript: string) => void;
    onError: (message: string) => void;
    phrases?: readonly string[];
  }): SpeechToTextSession;
}

export interface TTSProvider {
  /** Synthesizes text to audio bytes (MP3). Does not play it — playback is the caller's job. */
  synthesize(text: string, language?: string): Promise<ArrayBuffer>;
}
