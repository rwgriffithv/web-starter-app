import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SpeechPhraseProfile } from "@/lib/speech-contract";
import { PhraseProfileEditor } from "./phrase-profile-editor";

vi.mock("./actions", () => ({
  saveOrDeleteSpeechProfile: vi.fn(async () => ({ success: true })),
}));

function profile(overrides: Partial<SpeechPhraseProfile> = {}): SpeechPhraseProfile {
  return {
    id: "interrupt",
    label: "Interrupt",
    enabled: true,
    phrases: ["stop the music", "cancel"],
    ...overrides,
  };
}

function formPhrases(container: HTMLElement): string[] {
  const form = container.querySelector("form");
  if (!form) throw new Error("form not found");
  return new FormData(form)
    .getAll("phrases")
    .filter((value): value is string => typeof value === "string");
}

describe("PhraseProfileEditor", () => {
  it("renders one row per stored phrase with counts and an active badge", () => {
    render(<PhraseProfileEditor profile={profile()} activeId="interrupt" />);
    expect(screen.getByLabelText("Phrase 1")).toHaveValue("stop the music");
    expect(screen.getByLabelText("Phrase 2")).toHaveValue("cancel");
    expect(screen.getByText("Phrases (2/32)")).toBeInTheDocument();
    expect(screen.getByLabelText("Phrase 1 character count")).toHaveTextContent("14/64");
    expect(screen.getByText("Active for new sessions")).toBeInTheDocument();
  });

  it("adds, removes, and reorders rows without submitting", () => {
    const { container } = render(<PhraseProfileEditor profile={profile()} />);
    const save = container.querySelector('form button[type="submit"]');
    expect(save).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add phrase" }));
    fireEvent.change(screen.getByLabelText("Phrase 3"), { target: { value: "never mind" } });
    expect(formPhrases(container)).toEqual(["stop the music", "cancel", "never mind"]);

    fireEvent.click(screen.getByRole("button", { name: "Move phrase 3 up" }));
    expect(formPhrases(container)).toEqual(["stop the music", "never mind", "cancel"]);

    fireEvent.click(screen.getByRole("button", { name: "Remove phrase 2" }));
    expect(formPhrases(container)).toEqual(["stop the music", "cancel"]);
  });

  it("appends suggested phrases once and disables duplicates", () => {
    const { container } = render(
      <PhraseProfileEditor profile={profile({ phrases: ["stop"] })} />,
    );
    const stopSuggestion = screen.getByRole("button", {
      name: 'Add suggested phrase "stop"',
    });
    expect(stopSuggestion).toBeDisabled();

    fireEvent.click(
      screen.getByRole("button", { name: 'Add suggested phrase "stop the music"' }),
    );
    expect(formPhrases(container)).toEqual(["stop", "stop the music"]);
    expect(
      screen.getByRole("button", { name: 'Add suggested phrase "stop the music"' }),
    ).toBeDisabled();
  });

  it("shows an advisory hint for duplicate or equivalent phrases", () => {
    render(
      <PhraseProfileEditor
        profile={profile({ phrases: ["stop now", " stop-now ", "STOP   NOW"] })}
      />,
    );
    expect(screen.getByText(/Duplicate or equivalent phrases are present/)).toBeInTheDocument();
  });

  it("keeps zero-phrase disabled drafts editable and counts code points", () => {
    const { container } = render(
      <PhraseProfileEditor profile={profile({ enabled: false, phrases: [] })} />,
    );
    expect(screen.getByLabelText("Phrase 1")).toHaveValue("");
    expect(screen.getByText("Phrases (0/32)")).toBeInTheDocument();
    expect(formPhrases(container)).toEqual([""]);

    fireEvent.change(screen.getByLabelText("Phrase 1"), { target: { value: "🙂🙂" } });
    expect(screen.getByLabelText("Phrase 1 character count")).toHaveTextContent("2/64");
  });

  it("stops adding rows at 32", () => {
    render(
      <PhraseProfileEditor
        profile={profile({ phrases: Array.from({ length: 32 }, (_, index) => `p${index}`) })}
      />,
    );
    expect(screen.getByRole("button", { name: "Add phrase" })).toBeDisabled();
  });

  it("keeps a single empty row when the last row is removed", () => {
    render(<PhraseProfileEditor profile={profile({ phrases: ["only"] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove phrase 1" }));
    expect(screen.getByLabelText("Phrase 1")).toHaveValue("");
  });

  it("uses the stored profiles for the new editor and limits phrase length by code point", () => {
    render(<PhraseProfileEditor />);
    expect(screen.getByLabelText("ID")).toHaveValue("");
    const input = screen.getByLabelText("Phrase 1");
    fireEvent.change(input, { target: { value: "😀".repeat(65) } });
    expect(Array.from((input as HTMLInputElement).value)).toHaveLength(64);
    expect(screen.getByLabelText("Phrase 1 character count")).toHaveTextContent("64/64");
  });

  it("resets the new editor after a successful create", async () => {
    const { container } = render(<PhraseProfileEditor />);
    fireEvent.change(screen.getByLabelText("ID"), { target: { value: "created" } });
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Created" } });
    fireEvent.change(screen.getByLabelText("Phrase 1"), { target: { value: "stop" } });

    const form = container.querySelector("form");
    if (!form) throw new Error("form not found");
    fireEvent.submit(form);

    await waitFor(() => expect(screen.getByLabelText("ID")).toHaveValue(""));
    expect(screen.getByLabelText("Label")).toHaveValue("");
    expect(screen.getByLabelText("Phrase 1")).toHaveValue("");
  });
});
