import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveMessageLabelCatalogAction: vi.fn() }));

import type { MessageLabelCatalog } from "@/lib/message-labels";
import { saveMessageLabelCatalogAction } from "./actions";
import { LabelCatalogForm } from "./label-catalog-form";

const mockSave = vi.mocked(saveMessageLabelCatalogAction);

const catalog: MessageLabelCatalog = {
  groups: [
    {
      label: "general",
      displayName: "General",
      postPolicy: "members",
      memberVisibility: "members",
      createPolicy: "users",
    },
    {
      label: "announcements",
      displayName: "Announcements",
      postPolicy: "owners",
      memberVisibility: "owners",
      createPolicy: "admin",
      memberLimit: 50,
    },
  ],
  threads: [{ label: "general", displayName: "General" }],
};

function renderForm(
  props: Partial<{
    catalog: MessageLabelCatalog;
    nonAdminCap: number;
    maxGroups: number;
    maxThreads: number;
  }> = {},
) {
  return render(
    <LabelCatalogForm
      catalog={props.catalog ?? catalog}
      nonAdminCap={props.nonAdminCap ?? 20}
      maxGroups={props.maxGroups ?? 50}
      maxThreads={props.maxThreads ?? 50}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSave.mockResolvedValue({ success: false, error: "Invalid catalog." });
});

describe("LabelCatalogForm", () => {
  it("renders structured group and thread editors without JSON or group kind controls", () => {
    const { container } = renderForm();
    expect(
      screen.getByRole("heading", { name: "Group labels (2/50)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Thread labels (1/50)" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Label catalog JSON")).not.toBeInTheDocument();
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector('[name="catalog"]')).toBeNull();
    expect(screen.queryByLabelText(/kind/i)).not.toBeInTheDocument();
    expect(container.querySelector('[name$=".kind"]')).toBeNull();

    expect(screen.getByLabelText("Group 1 label token")).toHaveValue("general");
    expect(screen.getByLabelText("Group 1 display name")).toHaveValue("General");
    expect(screen.getByLabelText("Group 1 who can post")).toHaveValue("members");
    expect(screen.getByLabelText("Group 1 who can see members")).toHaveValue("members");
    expect(screen.getByLabelText("Group 1 who can create")).toHaveValue("users");
    expect(screen.getByLabelText("Group 1 fallback member limit (optional)")).toHaveValue(null);
    expect(screen.getByLabelText("Group 2 fallback member limit (optional)")).toHaveValue(50);

    const postPolicy = screen.getByLabelText("Group 1 who can post");
    expect(within(postPolicy).getByRole("option", { name: "Any member can post" })).toHaveValue(
      "members",
    );
    expect(within(postPolicy).getByRole("option", { name: "Owners only" })).toHaveValue("owners");
    const visibility = screen.getByLabelText("Group 1 who can see members");
    expect(
      within(visibility).getByRole("option", { name: "Members can view the member list" }),
    ).toHaveValue("members");
    const creation = screen.getByLabelText("Group 1 who can create");
    expect(within(creation).getByRole("option", { name: "Members can create" })).toHaveValue(
      "users",
    );
    expect(within(creation).getByRole("option", { name: "Admins only" })).toHaveValue("admin");

    expect(screen.getByLabelText("Thread 1 label token")).toHaveValue("general");
    expect(screen.getByLabelText("Thread 1 display name")).toHaveValue("General");
    expect(screen.getByLabelText("Non-admin group member limit cap")).toHaveValue(20);
    expect(screen.getByRole("button", { name: "Move group 1 up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move group 2 down" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move thread 1 up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move thread 1 down" })).toBeDisabled();
  });

  it("renders deterministic field ids for hydration-safe markup", () => {
    const first = renderForm();
    const firstIds = [...first.container.querySelectorAll("input, select")].map(
      (field) => field.id,
    );
    first.unmount();
    const second = renderForm();
    const secondIds = [...second.container.querySelectorAll("input, select")].map(
      (field) => field.id,
    );
    expect(firstIds.length).toBeGreaterThan(0);
    expect(secondIds).toEqual(firstIds);
  });

  it("supports add, remove, and reorder within row limits", () => {
    renderForm({ maxGroups: 2, maxThreads: 2 });
    const addGroup = screen.getByRole("button", { name: "Add group label" });
    const addThread = screen.getByRole("button", { name: "Add thread label" });
    expect(addGroup).toBeDisabled();
    expect(addThread).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Move group 2 up" }));
    expect(screen.getByLabelText("Group 1 label token")).toHaveValue("announcements");
    expect(screen.getByLabelText("Group 2 label token")).toHaveValue("general");
    fireEvent.click(screen.getByRole("button", { name: "Move group 1 down" }));
    expect(screen.getByLabelText("Group 1 label token")).toHaveValue("general");

    fireEvent.click(screen.getByRole("button", { name: "Remove group 1" }));
    expect(screen.getByRole("heading", { name: "Group labels (1/2)" })).toBeInTheDocument();
    expect(screen.getByLabelText("Group 1 label token")).toHaveValue("announcements");
    expect(addGroup).not.toBeDisabled();
    fireEvent.click(addGroup);
    expect(screen.getByRole("heading", { name: "Group labels (2/2)" })).toBeInTheDocument();
    expect(screen.getByLabelText("Group 2 label token")).toHaveValue("");
    expect(addGroup).toBeDisabled();

    fireEvent.click(addThread);
    expect(screen.getByRole("heading", { name: "Thread labels (2/2)" })).toBeInTheDocument();
    expect(addThread).toBeDisabled();
    expect(screen.getByLabelText("Thread 2 label token")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Move thread 2 up" }));
    expect(screen.getByLabelText("Thread 1 label token")).toHaveValue("");
    expect(screen.getByLabelText("Thread 2 label token")).toHaveValue("general");
    fireEvent.click(screen.getByRole("button", { name: "Remove thread 1" }));
    expect(screen.getByRole("heading", { name: "Thread labels (1/2)" })).toBeInTheDocument();
    expect(screen.getByLabelText("Thread 1 label token")).toHaveValue("general");
  });

  it("submits structured fields, keeps edits on failure, and reports status in a live region", async () => {
    const { container } = renderForm();
    fireEvent.change(screen.getByLabelText("Group 1 display name"), {
      target: { value: " Launch Room " },
    });
    fireEvent.change(screen.getByLabelText("Group 1 who can post"), {
      target: { value: "owners" },
    });
    fireEvent.change(screen.getByLabelText("Group 2 fallback member limit (optional)"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add thread label" }));
    fireEvent.change(screen.getByLabelText("Thread 2 label token"), {
      target: { value: "topic" },
    });
    fireEvent.change(screen.getByLabelText("Thread 2 display name"), {
      target: { value: " Topic " },
    });
    fireEvent.change(screen.getByLabelText("Non-admin group member limit cap"), {
      target: { value: "35" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save label catalog" }));
    await waitFor(() => expect(mockSave).toHaveBeenCalledTimes(1));

    const data = mockSave.mock.calls[0]?.[1] as FormData;
    expect(data.get("catalog")).toBeNull();
    expect(Object.fromEntries(data.entries())).toEqual({
      "groups.0.label": "general",
      "groups.0.displayName": " Launch Room ",
      "groups.0.postPolicy": "owners",
      "groups.0.memberVisibility": "members",
      "groups.0.createPolicy": "users",
      "groups.0.memberLimit": "",
      "groups.1.label": "announcements",
      "groups.1.displayName": "Announcements",
      "groups.1.postPolicy": "owners",
      "groups.1.memberVisibility": "owners",
      "groups.1.createPolicy": "admin",
      "groups.1.memberLimit": "",
      "threads.0.label": "general",
      "threads.0.displayName": "General",
      "threads.1.label": "topic",
      "threads.1.displayName": " Topic ",
      nonAdminCap: "35",
    });
    for (const name of data.keys()) {
      expect(name).not.toMatch(/kind/i);
    }

    await waitFor(() => expect(screen.getByText("Invalid catalog.")).toBeInTheDocument());
    expect(screen.getByText("Invalid catalog.")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByLabelText("Group 1 display name")).toHaveValue(" Launch Room ");
    expect(screen.getByLabelText("Thread 2 label token")).toHaveValue("topic");
    expect(screen.getByLabelText("Non-admin group member limit cap")).toHaveValue(35);
    expect(container.querySelector(".message-form")).not.toBeNull();
  });

  it("syncs normalized server values and confirmation after a successful save", async () => {
    mockSave.mockResolvedValueOnce({
      success: true,
      catalog: {
        groups: [
          {
            label: "general",
            displayName: "Team",
            postPolicy: "members",
            memberVisibility: "members",
            createPolicy: "users",
            memberLimit: 25,
          },
        ],
        threads: [{ label: "general", displayName: "General" }],
      },
      nonAdminCap: 42,
    });
    renderForm({
      catalog: {
        groups: [
          {
            label: "general",
            displayName: "General",
            postPolicy: "members",
            memberVisibility: "members",
            createPolicy: "users",
          },
        ],
        threads: [{ label: "general", displayName: "General" }],
      },
    });
    fireEvent.change(screen.getByLabelText("Group 1 display name"), {
      target: { value: "  Team  " },
    });
    fireEvent.change(screen.getByLabelText("Group 1 fallback member limit (optional)"), {
      target: { value: "25" },
    });
    fireEvent.change(screen.getByLabelText("Non-admin group member limit cap"), {
      target: { value: "37" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save label catalog" }));

    await waitFor(() =>
      expect(screen.getByText("Label catalog saved.")).toBeInTheDocument(),
    );
    expect(screen.getByLabelText("Group 1 display name")).toHaveValue("Team");
    expect(screen.getByLabelText("Group 1 fallback member limit (optional)")).toHaveValue(25);
    expect(screen.getByLabelText("Non-admin group member limit cap")).toHaveValue(42);
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it("shows explicit empty states and lets administrators add the first rows", () => {
    renderForm({ catalog: { groups: [], threads: [] } });
    expect(screen.getByRole("heading", { name: "Group labels (0/50)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Thread labels (0/50)" })).toBeInTheDocument();
    expect(screen.getByText("No group labels configured.")).toBeInTheDocument();
    expect(screen.getByText("No thread labels configured.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Group 1 label token")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Thread 1 label token")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Add group label" }));
    fireEvent.click(screen.getByRole("button", { name: "Add thread label" }));
    expect(screen.getByLabelText("Group 1 label token")).toHaveValue("");
    expect(screen.getByLabelText("Thread 1 label token")).toHaveValue("");
    expect(screen.queryByText("No group labels configured.")).not.toBeInTheDocument();
    expect(screen.queryByText("No thread labels configured.")).not.toBeInTheDocument();
  });
});
