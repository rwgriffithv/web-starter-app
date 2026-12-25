import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveAuthSettings: vi.fn() }));

import type { AuthSettings } from "@/lib/auth-client";
import { AuthSettingsForm } from "./auth-settings-form";

const authSettings: AuthSettings = {
  settings: {
    access_ttl_seconds: 900,
    password_min_length: 8,
    password_concurrency: 2,
    password_queue: 8,
  },
  definitions: [
    {
      key: "access_ttl_seconds",
      label: "Access token lifetime",
      default: 900,
      min: 300,
      max: 3600,
      unit: "seconds",
    },
    {
      key: "password_min_length",
      label: "Minimum password length",
      default: 8,
      min: 1,
      max: 128,
    },
    {
      key: "password_concurrency",
      label: "Password work concurrency",
      default: 2,
      min: 1,
      max: 16,
      unit: "slots",
    },
    {
      key: "password_queue",
      label: "Password work queue",
      default: 8,
      min: 0,
      max: 128,
      unit: "waiters",
    },
  ],
};

function fieldsetForLegend(legend: string): HTMLElement {
  const fieldset = screen.getByText(legend).closest("fieldset");
  if (!fieldset) {
    throw new Error(`missing fieldset for legend ${legend}`);
  }
  return fieldset;
}

describe("AuthSettingsForm grouping", () => {
  it("separates password work capacity from password creation/change policy", () => {
    render(<AuthSettingsForm authSettings={authSettings} />);

    const capacity = fieldsetForLegend("Password work capacity");
    expect(within(capacity).getByLabelText("Password work concurrency (slots)")).toHaveValue(2);
    expect(within(capacity).getByLabelText("Password work queue (waiters)")).toHaveValue(8);
    expect(within(capacity).queryByLabelText(/Minimum password length/)).toBeNull();
    expect(
      within(capacity).getByText(/Bounds concurrent password hashing and verification/),
    ).toBeInTheDocument();

    const policy = fieldsetForLegend("Password policy");
    expect(within(policy).getByLabelText("Minimum password length")).toHaveValue(8);
    expect(within(policy).queryByLabelText(/Password work concurrency/)).toBeNull();
    expect(within(policy).queryByLabelText(/Password work queue/)).toBeNull();
    expect(within(policy).getByText("Enforced on creation and password changes.")).toBeInTheDocument();
  });
});
