import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({
  createGroupAction: vi.fn(),
  updateGroupAction: vi.fn(),
  deleteGroupAction: vi.fn(),
  addGroupMembersAction: vi.fn(),
  removeGroupMembersAction: vi.fn(),
  setGroupMemberRoleAction: vi.fn(),
}));

import {
  addGroupMembersAction,
  createGroupAction,
  deleteGroupAction,
  removeGroupMembersAction,
  setGroupMemberRoleAction,
  updateGroupAction,
} from "./actions";
import { GroupCreateForm } from "./create-group-form";
import { GroupSettingsForm } from "./[id]/group-settings-form";
import { MemberManager } from "./[id]/member-manager";

const mockCreate = vi.mocked(createGroupAction);
const mockUpdate = vi.mocked(updateGroupAction);
const mockDelete = vi.mocked(deleteGroupAction);
const mockAdd = vi.mocked(addGroupMembersAction);
const mockRemove = vi.mocked(removeGroupMembersAction);
const mockRole = vi.mocked(setGroupMemberRoleAction);

const OPTIONS = [
  {
    label: "team",
    displayName: "Team",
    kindLabel: "Room",
    postPolicyLabel: "Members can post",
    memberVisibilityLabel: "Members see members",
    defaultMemberLimit: 20,
  },
  {
    label: "announce",
    displayName: "Announcements",
    kindLabel: "List",
    postPolicyLabel: "Owners only",
    memberVisibilityLabel: "Owners see members",
    defaultMemberLimit: 50,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockCreate.mockResolvedValue({ success: false, error: "Create failed." });
  mockUpdate.mockResolvedValue({ success: false, error: "Update failed." });
  mockDelete.mockResolvedValue({ success: false, error: "Delete failed." });
  mockAdd.mockResolvedValue({ success: false, error: "Add failed." });
  mockRemove.mockResolvedValue({ success: false, error: "Remove failed." });
  mockRole.mockResolvedValue({ success: false, error: "Role failed." });
});

describe("GroupCreateForm", () => {
  it("tracks the selected label default member limit and submits it", async () => {
    render(<GroupCreateForm options={OPTIONS} />);
    expect(screen.getByLabelText("Member limit")).toHaveValue(20);
    expect(
      screen.getByText("Room · Members can post · Members see members"),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Group label"), {
      target: { value: "announce" },
    });
    expect(screen.getByLabelText("Member limit")).toHaveValue(50);
    expect(
      screen.getByText("List · Owners only · Owners see members"),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Member limit"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Create group" }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const data = mockCreate.mock.calls[0]?.[1] as FormData;
    expect(data.get("label")).toBe("announce");
    expect(data.get("memberLimit")).toBe("12");
    await waitFor(() => expect(screen.getByText("Create failed.")).toBeInTheDocument());
  });

  it("explains when no group labels are available", () => {
    render(<GroupCreateForm options={[]} />);
    expect(
      screen.getByText(
        "No group labels are available to this account. Ask an admin to configure the label catalog.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create group" })).not.toBeInTheDocument();
  });
});

describe("GroupSettingsForm", () => {
  it("submits updates and confirms before deleting", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <GroupSettingsForm
        groupId="g1"
        postPolicy="members"
        memberLimit={20}
        canDelete
      />,
    );
    fireEvent.change(screen.getByLabelText("Posting policy"), {
      target: { value: "owners" },
    });
    fireEvent.change(screen.getByLabelText("Member limit"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save group" }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
    const data = mockUpdate.mock.calls[0]?.[1] as FormData;
    expect(data.get("groupId")).toBe("g1");
    expect(data.get("postPolicy")).toBe("owners");
    expect(data.get("memberLimit")).toBe("30");
    await waitFor(() => expect(screen.getByText("Update failed.")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Delete group" }));
    expect(confirm).toHaveBeenCalledWith("Delete this group? History stays readable.");
    expect(mockDelete).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete group" }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledTimes(1));
    expect((mockDelete.mock.calls[0]?.[1] as FormData).get("groupId")).toBe("g1");
    await waitFor(() => expect(screen.getByText("Delete failed.")).toBeInTheDocument());
    confirm.mockRestore();
  });

  it("hides the delete form when deletion is not permitted", () => {
    render(
      <GroupSettingsForm
        groupId="g1"
        postPolicy="members"
        memberLimit={20}
        canDelete={false}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Delete group" }),
    ).not.toBeInTheDocument();
  });
});

describe("MemberManager", () => {
  it("submits add, remove, and role changes with the group id", async () => {
    render(<MemberManager groupId="g1" />);

    fireEvent.change(screen.getByLabelText("Add members (usernames)"), {
      target: { value: "alice bob" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add members" }));
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(1));
    expect((mockAdd.mock.calls[0]?.[1] as FormData).get("groupId")).toBe("g1");
    expect((mockAdd.mock.calls[0]?.[1] as FormData).get("usernames")).toBe("alice bob");
    await waitFor(() => expect(screen.getByText("Add failed.")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Remove members (usernames)"), {
      target: { value: "alice" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove members" }));
    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(1));
    expect((mockRemove.mock.calls[0]?.[1] as FormData).get("groupId")).toBe("g1");
    expect((mockRemove.mock.calls[0]?.[1] as FormData).get("usernames")).toBe("alice");
    await waitFor(() => expect(screen.getByText("Remove failed.")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Member username"), {
      target: { value: "bob" },
    });
    fireEvent.change(screen.getByLabelText("New role"), { target: { value: "owner" } });
    fireEvent.click(screen.getByRole("button", { name: "Update role" }));
    await waitFor(() => expect(mockRole).toHaveBeenCalledTimes(1));
    const roleData = mockRole.mock.calls[0]?.[1] as FormData;
    expect(roleData.get("groupId")).toBe("g1");
    expect(roleData.get("username")).toBe("bob");
    expect(roleData.get("role")).toBe("owner");
    await waitFor(() => expect(screen.getByText("Role failed.")).toBeInTheDocument());
  });
});
