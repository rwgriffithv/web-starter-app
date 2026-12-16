import { describe, expect, it } from "vitest";
import type { SpeechSettingDefinition } from "@/lib/speech-contract";
import { groupSpeechSettings, settingStep } from "./settings-groups";

function definition(overrides: Partial<SpeechSettingDefinition>): SpeechSettingDefinition {
  return {
    key: "tts_speed",
    label: "Speed",
    type: "float",
    default: 1,
    min: 0.5,
    max: 2,
    ...overrides,
  };
}

describe("groupSpeechSettings", () => {
  it("groups in the documented order and falls back to Other", () => {
    const groups = groupSpeechSettings([
      definition({ key: "custom_limit", label: "Custom" }),
      definition({ key: "tts_speed", label: "Speed" }),
      definition({ key: "max_sessions", label: "Sessions", type: "int", default: 4, min: 1, max: 64 }),
      definition({ key: "interrupt_confirm_window_ms", label: "Window", type: "int", default: 800, min: 100, max: 5000, unit: "ms" }),
    ]);
    expect(groups.map((group) => group.title)).toEqual([
      "Interrupt detection",
      "Recognition and sessions",
      "Text to speech",
      "Other",
    ]);
    expect(groups[0]?.definitions.map((item) => item.key)).toEqual(["interrupt_confirm_window_ms"]);
    expect(groups[3]?.definitions.map((item) => item.key)).toEqual(["custom_limit"]);
  });
});

describe("settingStep", () => {
  it("uses an integer step for int definitions and any for floats", () => {
    expect(settingStep(definition({ type: "int" }))).toBe("1");
    expect(settingStep(definition({ type: "float" }))).toBe("any");
  });
});
