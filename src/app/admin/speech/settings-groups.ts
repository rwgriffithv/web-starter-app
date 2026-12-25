import type { SpeechSettingDefinition } from "@/lib/speech-contract";

export interface SpeechSettingGroup {
  title: string;
  definitions: SpeechSettingDefinition[];
}

const RECOGNITION_KEYS = new Set([
  "max_sessions",
  "max_sessions_per_subject",
  "max_session_seconds",
  "max_frame_bytes",
  "max_queued_audio_ms",
  "idle_timeout_seconds",
  "mode_switches_per_minute",
]);

function groupTitle(definition: SpeechSettingDefinition): string {
  if (definition.key.startsWith("interrupt_")) return "Interrupt detection";
  if (definition.key.startsWith("tts_")) return "Text to speech";
  if (definition.key.startsWith("rate_limit_")) return "Rate limits";
  if (definition.key.startsWith("asr_") || RECOGNITION_KEYS.has(definition.key)) {
    return "Recognition and sessions";
  }
  return "Other";
}

/** Group the service definitions in a stable, human-readable order. */
export function groupSpeechSettings(
  definitions: readonly SpeechSettingDefinition[],
): SpeechSettingGroup[] {
  const order = [
    "Interrupt detection",
    "Recognition and sessions",
    "Text to speech",
    "Rate limits",
    "Other",
  ];
  const groups = new Map<string, SpeechSettingDefinition[]>();
  for (const definition of definitions) {
    const title = groupTitle(definition);
    const items = groups.get(title) ?? [];
    items.push(definition);
    groups.set(title, items);
  }
  return order
    .filter((title) => groups.has(title))
    .map((title) => ({ title, definitions: groups.get(title) ?? [] }));
}

/** HTML number-input step derived from the service type. */
export function settingStep(definition: SpeechSettingDefinition): "1" | "any" {
  return definition.type === "int" ? "1" : "any";
}
