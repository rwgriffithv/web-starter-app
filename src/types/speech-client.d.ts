/** Ambient types for the service-owned speech browser client. */

export interface SpeechNotice {
  code: string;
  feature?: string;
  message: string;
}

export interface SpeechPhraseEvent {
  profile: string;
  id: string;
  phrase: string;
}

export interface SpeechControllerStatus {
  started: boolean;
  stt: boolean;
  phrases: boolean;
  interrupt: boolean;
  tts: boolean;
  speech: boolean;
  mode: string | null;
  speaking: boolean;
  aec: boolean;
  profiles: {
    interrupt: string | null;
    phrases: string | null;
  };
  notices: SpeechNotice[];
}

export interface SpeechControllerOptions {
  capabilityUrl: string;
  capabilityHeaders?: Record<string, string>;
  workletUrl?: string;
  onNotice?: (notice: SpeechNotice) => void;
  stt: {
    enabled: boolean;
    onPartial?: (text: string) => void;
    onFinal?: (text: string) => void;
  };
  interrupt: {
    enabled: boolean;
    profile?: string;
    duringTts?: boolean;
    onPhrase?: (event: SpeechPhraseEvent) => void;
  };
  phrases?: {
    enabled?: boolean;
    profile: string;
    onPhrase?: (event: SpeechPhraseEvent) => void;
  };
  tts: {
    enabled: boolean;
    interrupt?: boolean;
    onError?: (error: unknown) => void;
  };
}

export interface SpeechController {
  start(): Promise<SpeechControllerStatus>;
  stop(): void;
  speak(text: string): Promise<unknown>;
  stopSpeaking(): void;
  status(): SpeechControllerStatus;
}

export interface SpeechClientApi {
  createSpeechController(options: SpeechControllerOptions): SpeechController;
}

declare global {
  interface Window {
    SpeechClient?: SpeechClientApi;
  }
}

export {};
