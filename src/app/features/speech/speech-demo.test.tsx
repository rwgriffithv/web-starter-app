import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpeechControllerOptions, SpeechControllerStatus } from "@/types/speech-client";
import { SpeechDemo } from "./speech-demo";

vi.mock("next/script", () => ({
  default: ({
    onReady,
    onError,
  }: {
    onReady?: () => void;
    onError?: () => void;
  }) => (
    <div>
      <button type="button" onClick={onReady}>
        script ready
      </button>
      <button type="button" onClick={onError}>
        script error
      </button>
    </div>
  ),
}));

function status(overrides: Partial<SpeechControllerStatus> = {}): SpeechControllerStatus {
  return {
    started: true,
    stt: true,
    phrases: true,
    interrupt: true,
    tts: true,
    speech: true,
    mode: "stt",
    speaking: false,
    aec: true,
    profiles: { interrupt: "interrupt", phrases: null },
    notices: [],
    ...overrides,
  };
}

function stoppedStatus(): SpeechControllerStatus {
  return status({
    started: false,
    stt: false,
    phrases: false,
    interrupt: false,
    tts: false,
    speech: false,
    mode: null,
    profiles: { interrupt: null, phrases: null },
  });
}

function controller() {
  let current = stoppedStatus();
  return {
    start: vi.fn(async () => {
      current = status();
      return current;
    }),
    stop: vi.fn(() => {
      current = stoppedStatus();
    }),
    speak: vi.fn(async () => undefined),
    stopSpeaking: vi.fn(),
    status: vi.fn(() => current),
  };
}

describe("SpeechDemo", () => {
  afterEach(() => {
    delete window.SpeechClient;
    vi.clearAllMocks();
  });

  it("waits for the script, then creates the controller with the server profile", async () => {
    const fake = controller();
    const create = vi.fn((_options: SpeechControllerOptions) => fake);

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    const start = screen.getByRole("button", { name: "Start speech" });
    expect(start).toBeDisabled();
    window.SpeechClient = { createSpeechController: create };
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    await waitFor(() => expect(fake.start).toHaveBeenCalled());

    const options = create.mock.calls[0]?.[0];
    expect(options?.capabilityUrl).toBe("/api/speech/capability");
    expect(options?.interrupt.enabled).toBe(true);
    expect(options?.interrupt).not.toHaveProperty("profile");
    expect(options?.phrases).toBeUndefined();
    expect(options?.stt.enabled).toBe(true);
    expect(options?.tts.enabled).toBe(true);
    expect(screen.getByRole("button", { name: "Speech started" })).toBeDisabled();
  });

  it("starts with no phrase profile, requests the selection, and recreates on change", async () => {
    const fake = controller();
    const create = vi.fn((_options: SpeechControllerOptions) => fake);
    window.SpeechClient = { createSpeechController: create };

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[
          { id: "commands", label: "Commands" },
          { id: "media", label: "Media" },
        ]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    const selector = screen.getByLabelText("Phrase profile");
    const start = screen.getByRole("button", { name: "Start speech" });
    expect(selector.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(selector).toHaveValue("");
    expect(
      Array.from((selector as HTMLSelectElement).options).map((option) => option.textContent),
    ).toEqual(["None (disable phrase detection)", "Commands (commands)", "Media (media)"]);

    fireEvent.change(selector, { target: { value: "commands" } });
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    await waitFor(() => expect(fake.start).toHaveBeenCalled());
    const firstOptions = create.mock.calls[0]?.[0];
    expect(firstOptions?.phrases).toMatchObject({ enabled: true, profile: "commands" });
    firstOptions?.phrases?.onPhrase?.({
      profile: "commands",
      id: "next-step",
      phrase: "next step",
    });
    await waitFor(() =>
      expect(screen.getByText(/Matched "next step" \(commands\)/)).toBeInTheDocument(),
    );
    expect(screen.getByText("Phrases: on")).toBeInTheDocument();

    fireEvent.change(selector, { target: { value: "media" } });
    expect(fake.stop).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
    expect(create.mock.calls[1]?.[0]?.phrases).toMatchObject({
      enabled: true,
      profile: "media",
    });
  });

  it("shows a phrases-unavailable message when the selected profile is omitted", async () => {
    const fake = controller();
    fake.start = vi.fn(async () =>
      status({
        phrases: false,
        profiles: { interrupt: "interrupt", phrases: null },
      }),
    );
    window.SpeechClient = { createSpeechController: vi.fn(() => fake) };

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[{ id: "commands", label: "Commands" }]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Phrase profile"), { target: { value: "commands" } });
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    expect(
      await screen.findByText(/Phrase matching unavailable: the selected profile is missing/),
    ).toBeInTheDocument();
    expect(screen.getByText("Phrases: off")).toBeInTheDocument();
  });

  it("shows the speaking state while TTS plays and clears it afterward", async () => {
    let speaking = false;
    let finishSpeak: (() => void) | undefined;
    const fake = {
      ...controller(),
      speak: vi.fn(async () => {
        speaking = true;
        await new Promise<void>((resolve) => {
          finishSpeak = resolve;
        });
        speaking = false;
      }),
      status: vi.fn(() => status({ speaking })),
    };
    window.SpeechClient = { createSpeechController: vi.fn(() => fake) };

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    await waitFor(() => expect(fake.start).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Text to speak"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Speak" }));
    await waitFor(() => expect(screen.getByText("Speaking: on")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Stop speaking" })).toBeEnabled();

    finishSpeak?.();
    await waitFor(() => expect(screen.getByText("Speaking: off")).toBeInTheDocument());
  });

  it("normalizes multiline TTS text before speaking", async () => {
    const fake = controller();
    const create = vi.fn((_options: SpeechControllerOptions) => fake);
    window.SpeechClient = { createSpeechController: create };

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    await waitFor(() => expect(fake.start).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Text to speak"), {
      target: { value: "Hello\n\nworld\t!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Speak" }));

    await waitFor(() => expect(fake.speak).toHaveBeenCalledWith("Hello world !"));
  });

  it("maps a rejected TTS request to an actionable message", async () => {
    const fake = controller();
    fake.speak = vi.fn(async () => {
      throw { code: "too_large" };
    });
    window.SpeechClient = { createSpeechController: vi.fn(() => fake) };

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    await waitFor(() => expect(fake.start).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText("Text to speak"), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Speak" }));

    await waitFor(() =>
      expect(screen.getByText(/too long for the deployment's TTS limit/)).toBeInTheDocument(),
    );
  });

  it("appends formatted finalized text and reports a phrase event", async () => {
    const fake = controller();
    const create = vi.fn((_options: SpeechControllerOptions) => fake);
    window.SpeechClient = { createSpeechController: create };

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    await waitFor(() => expect(fake.start).toHaveBeenCalled());

    const options = create.mock.calls[0]?.[0];
    options?.stt.onFinal?.("HELLO WORLD COMMA");
    await waitFor(() => expect(screen.getByLabelText("Formatted text")).toHaveValue("Hello world,"));

    options?.interrupt.onPhrase?.({ profile: "interrupt", id: "p1", phrase: "stop" });
    await waitFor(() => expect(screen.getByText(/Heard "stop"/)).toBeInTheDocument());
  });

  it("stops the controller when the component unmounts", async () => {
    const fake = controller();
    const create = vi.fn((_options: SpeechControllerOptions) => fake);
    window.SpeechClient = { createSpeechController: create };

    const view = render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));
    await waitFor(() => expect(fake.start).toHaveBeenCalled());

    view.unmount();
    expect(fake.stop).toHaveBeenCalled();
  });

  it("resets the busy state when the controller factory throws", async () => {
    const create = vi.fn(() => {
      throw new Error("invalid_config");
    });
    window.SpeechClient = { createSpeechController: create };

    render(
      <SpeechDemo
        activeProfile="interrupt"
        activeProfileRaw="interrupt"
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script ready" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Start speech" }));

    await waitFor(() => expect(screen.getByText(/Speech could not start/)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Start speech" })).toBeEnabled();
  });

  it("stops the controller and shows the script-load error", async () => {
    render(
      <SpeechDemo
        activeProfile={null}
        activeProfileRaw={null}
        phraseProfiles={[]}
        isDevelopment={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "script error" }));
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.getByText(/no active profile is selected/)).toBeInTheDocument();
    expect(screen.getByLabelText("Phrase profile")).toBeDisabled();
    expect(screen.getByText(/No enabled phrase profiles are available/)).toBeInTheDocument();
  });

  it("explains an invalid stored profile and bounds the TTS field", () => {
    render(
      <SpeechDemo
        activeProfile={null}
        activeProfileRaw="Bad ID"
        phraseProfiles={[]}
        isDevelopment={true}
      />,
    );
    expect(screen.getByText(/stored active profile ID is invalid/)).toBeInTheDocument();
    expect(screen.getByLabelText("Text to speak")).toHaveAttribute("maxlength", "1000");
    expect(screen.getByText(/does not proxy/)).toBeInTheDocument();
  });
});
