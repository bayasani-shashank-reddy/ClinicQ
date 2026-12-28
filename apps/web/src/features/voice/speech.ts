import type { VoiceLanguage } from '@clinicq/shared';

export type SpeechErrorCode =
  | 'unsupported'
  | 'permission_denied'
  | 'no_speech'
  | 'network'
  | 'audio_capture'
  | 'aborted'
  | 'unknown';

interface SpeechRecognitionResultItem {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionResultItem;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

export function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function mapSpeechError(rawError: string): SpeechErrorCode {
  switch (rawError) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'permission_denied';
    case 'no-speech':
      return 'no_speech';
    case 'network':
      return 'network';
    case 'audio-capture':
      return 'audio_capture';
    case 'aborted':
      return 'aborted';
    default:
      return 'unknown';
  }
}

export function sanitizeForSpeech(text: string): string {
  // Defense-in-depth: never speak OTPs, passwords, PINs, or raw signed QR tokens
  return text
    .replace(/\b(?:otp|pin|password|passcode|mpin)\s*(?:is|:)?\s*\d{4,8}\b/gi, '[redacted]')
    .replace(/\bv2\.[a-zA-Z0-9._-]{16,}\b/g, 'your QR pass')
    .replace(/[#*_`]/g, '');
}

export function speakReply(text: string, lang: VoiceLanguage, enabled: boolean): void {
  if (!enabled || !isSpeechSynthesisSupported()) return;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const clean = sanitizeForSpeech(text).trim();
    if (!clean) return;
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = lang;
    utterance.rate = 0.98;
    const voices = synth.getVoices();
    const exactVoice = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase());
    const prefixVoice = voices.find((v) =>
      v.lang.toLowerCase().startsWith(lang.slice(0, 2).toLowerCase()),
    );
    if (exactVoice ?? prefixVoice) {
      utterance.voice = exactVoice ?? prefixVoice ?? null;
    }
    synth.speak(utterance);
  } catch {
    // Ignore synthesis failures gracefully
  }
}

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}

export interface RecognitionSessionCallbacks {
  onStart?: () => void;
  onInterim?: (transcript: string) => void;
  onFinal?: (transcript: string) => void;
  onError?: (code: SpeechErrorCode, rawError: string) => void;
  onEnd?: () => void;
}

export function startSpeechRecognition(
  lang: VoiceLanguage,
  callbacks: RecognitionSessionCallbacks,
): { stop: () => void; abort: () => void } | null {
  const Ctor = getSpeechRecognitionConstructor();
  if (!Ctor) {
    callbacks.onError?.('unsupported', 'unsupported');
    return null;
  }

  const recognition = new Ctor();
  recognition.lang = lang;
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;

  let finalTranscript = '';

  recognition.onstart = () => {
    callbacks.onStart?.();
  };

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const res = event.results[i];
      if (!res || !res[0]) continue;
      if (res.isFinal) {
        finalTranscript = `${finalTranscript} ${res[0].transcript}`.trim();
      } else {
        interim = `${interim} ${res[0].transcript}`.trim();
      }
    }
    if (interim || finalTranscript) {
      callbacks.onInterim?.(`${finalTranscript} ${interim}`.trim());
    }
    if (finalTranscript && !interim) {
      callbacks.onFinal?.(finalTranscript);
    }
  };

  recognition.onerror = (event) => {
    callbacks.onError?.(mapSpeechError(event.error), event.error);
  };

  recognition.onend = () => {
    if (finalTranscript) {
      callbacks.onFinal?.(finalTranscript);
    }
    callbacks.onEnd?.();
  };

  try {
    recognition.start();
  } catch (err) {
    callbacks.onError?.('unknown', err instanceof Error ? err.message : 'start_failed');
    return null;
  }

  return {
    stop: () => {
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors if already ended
      }
    },
    abort: () => {
      finalTranscript = '';
      try {
        recognition.abort();
      } catch {
        // Ignore abort errors
      }
    },
  };
}
