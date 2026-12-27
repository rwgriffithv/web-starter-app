import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push }),
}));
vi.mock("@/app/admin/media/library/actions", () => ({
  createLibraryTagAction: vi.fn(),
  deleteLibraryTagAction: vi.fn(),
  listLibraryTagsAction: vi.fn(),
  renameLibraryTagAction: vi.fn(),
  setLibraryItemTagsAction: vi.fn(),
}));

import {
  createLibraryTagAction,
  deleteLibraryTagAction,
  listLibraryTagsAction,
  renameLibraryTagAction,
  setLibraryItemTagsAction,
} from "@/app/admin/media/library/actions";
import type { MediaTagView } from "@/lib/media-admin-types";
import {
  MediaTagAssignment,
  MediaTagEditor,
  MediaTagFilter,
} from "./media-tag-editor";

const TAG = "a".repeat(64);
const OTHER = "b".repeat(64);
const ASSET = "c".repeat(64);

const mockCreate = vi.mocked(createLibraryTagAction);
const mockDelete = vi.mocked(deleteLibraryTagAction);
const mockList = vi.mocked(listLibraryTagsAction);
const mockRename = vi.mocked(renameLibraryTagAction);
const mockSetTags = vi.mocked(setLibraryItemTagsAction);

function tagView(overrides: Partial<MediaTagView> = {}): MediaTagView {
  return {
    id: TAG,
    namespace: "web-starter-app",
    name: "Hero",
    referenceCount: 2,
    createdAt: "",
    updatedAt: "",
    ...overrides,
  };
}

function tagPage(items: MediaTagView[], overrides: Record<string, unknown> = {}) {
  return {
    success: true as const,
    data: {
      items,
      total: items.length,
      limit: 20,
      offset: 0,
      ...overrides,
    },
  };
}

let confirmSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  refresh.mockReset();
  push.mockReset();
  mockCreate.mockReset();
  mockDelete.mockReset();
  mockList.mockReset();
  mockRename.mockReset();
  mockSetTags.mockReset();
  confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  confirmSpy.mockRestore();
});

describe("MediaTagEditor", () => {
  it("renders namespace-wide counts, validates create input, and reports unavailable state", async () => {
    render(
      <MediaTagEditor initialTags={[tagView()]} initialTotal={1} />,
    );
    expect(screen.getByText("2 namespace-wide references")).toBeInTheDocument();
    expect(screen.getByText(/Counts include live references/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create tag" }));
    expect(await screen.findByText("Enter a tag name.")).toBeInTheDocument();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("creates a tag, reloads the applied search page, and refreshes", async () => {
    mockCreate.mockResolvedValueOnce({
      success: true,
      data: tagView({ id: OTHER, name: "New Tag", referenceCount: 0 }),
    });
    mockList.mockResolvedValueOnce(tagPage([tagView({ name: "New Tag", referenceCount: 0 })]));
    render(<MediaTagEditor initialTags={[]} initialTotal={0} />);
    fireEvent.change(screen.getByLabelText("New tag name"), { target: { value: "New Tag" } });
    fireEvent.click(screen.getByRole("button", { name: "Create tag" }));
    await waitFor(() => expect(mockCreate).toHaveBeenCalledWith({ name: "New Tag" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenCalledWith({ offset: 0, limit: 20 }),
    );
    expect(await screen.findByText("Tag created.")).toBeInTheDocument();
    expect(screen.getByLabelText("Rename tag New Tag")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("renames a tag and maps conflict errors from the action", async () => {
    mockRename.mockResolvedValueOnce({
      success: false,
      error: "A tag with that name already exists.",
    });
    const { rerender } = render(
      <MediaTagEditor initialTags={[tagView()]} initialTotal={1} />,
    );
    const renameInput = screen.getByLabelText("Rename tag Hero");
    fireEvent.change(renameInput, { target: { value: "Other" } });
    fireEvent.click(screen.getByRole("button", { name: "Save rename for Hero" }));
    expect(await screen.findByText("A tag with that name already exists.")).toBeInTheDocument();

    mockRename.mockResolvedValueOnce({
      success: true,
      data: tagView({ name: "Other" }),
    });
    mockList.mockResolvedValueOnce(tagPage([tagView({ name: "Other" })]));
    fireEvent.click(screen.getByRole("button", { name: "Save rename for Hero" }));
    await waitFor(() =>
      expect(mockRename).toHaveBeenCalledWith({ tagId: TAG, name: "Other" }),
    );
    expect(await screen.findByText("Tag renamed.")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
    rerender(<MediaTagEditor initialTags={[tagView()]} initialTotal={1} />);
  });

  it("deletes a tag only after confirmation and respects cancellation", async () => {
    confirmSpy.mockReturnValueOnce(false);
    mockDelete.mockResolvedValue({ success: true });
    mockList.mockResolvedValue(tagPage([]));
    render(<MediaTagEditor initialTags={[tagView()]} initialTotal={1} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete tag Hero" }));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(mockDelete).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete tag Hero" }));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith({ tagId: TAG }));
    expect(await screen.findByText("Tag deleted.")).toBeInTheDocument();
    expect(await screen.findByText("No tags yet.")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("searches and paginates tags and retries after unavailable loads", async () => {
    mockList.mockResolvedValueOnce({
      success: true,
      data: { items: [], total: 25, limit: 20, offset: 0 },
    });
    render(
      <MediaTagEditor
        initialTags={[tagView()]}
        initialTotal={25}
        unavailable={false}
      />,
    );
    fireEvent.change(screen.getByLabelText("Search tags"), { target: { value: "hero" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenCalledWith({ offset: 0, limit: 20, q: "hero" }),
    );
    expect(await screen.findByText("No tags match that search.")).toBeInTheDocument();
    expect(screen.getByText("Showing 0 of 25 tags")).toBeInTheDocument();

    mockList.mockResolvedValueOnce(tagPage([tagView({ id: OTHER, name: "Next" })], { total: 25, offset: 20 }));
    fireEvent.click(screen.getByRole("button", { name: "Next tags" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith({ offset: 20, limit: 20, q: "hero" }),
    );
    expect(await screen.findByText("Showing 21–21 of 25 tags")).toBeInTheDocument();
  });

  it("clamps back to a valid page when a rename empties the applied search page", async () => {
    mockList
      .mockResolvedValueOnce({
        success: true,
        data: { items: [tagView()], total: 21, limit: 20, offset: 0 },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { items: [tagView()], total: 21, limit: 20, offset: 20 },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { items: [], total: 20, limit: 20, offset: 20 },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { items: [tagView({ name: "Other" })], total: 20, limit: 20, offset: 0 },
      });
    mockRename.mockResolvedValueOnce({
      success: true,
      data: tagView({ name: "Other" }),
    });
    render(
      <MediaTagEditor initialTags={[tagView()]} initialTotal={21} />,
    );
    fireEvent.change(screen.getByLabelText("Search tags"), { target: { value: "hero" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith({ offset: 0, limit: 20, q: "hero" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next tags" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith({ offset: 20, limit: 20, q: "hero" }),
    );
    fireEvent.change(screen.getByLabelText("Rename tag Hero"), {
      target: { value: "Other" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save rename for Hero" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith({ offset: 0, limit: 20, q: "hero" }),
    );
    expect(await screen.findByText("Tag renamed.")).toBeInTheDocument();
    expect(screen.getByText("Showing 1–1 of 20 tags")).toBeInTheDocument();
  });

  it("syncs refreshed server props into local tag counts", () => {
    const { rerender } = render(
      <MediaTagEditor
        initialTags={[tagView({ referenceCount: 2 })]}
        initialTotal={1}
      />,
    );
    expect(screen.getByText("2 namespace-wide references")).toBeInTheDocument();
    rerender(
      <MediaTagEditor
        initialTags={[tagView({ referenceCount: 5 })]}
        initialTotal={1}
      />,
    );
    expect(screen.getByText("5 namespace-wide references")).toBeInTheDocument();
  });

  it("shows a local unavailable state and retry for the tag list", async () => {
    render(<MediaTagEditor initialTags={[]} initialTotal={0} unavailable />);
    expect(screen.getByText("Tags are unavailable right now.")).toBeInTheDocument();
    mockList.mockResolvedValueOnce(tagPage([tagView()]));
    fireEvent.click(screen.getByRole("button", { name: "Retry loading tags" }));
    expect(await screen.findByLabelText("Rename tag Hero")).toBeInTheDocument();
  });
});

describe("MediaTagFilter", () => {
  it("navigates with URL state when choosing, clearing, searching, and paginating tags", async () => {
    render(
      <MediaTagFilter
        visibility="public"
        q="hero"
        selectedTagId={TAG}
        initialTags={[tagView()]}
        initialTotal={25}
      />,
    );
    expect(
      screen.getByRole("button", { name: /Hero/ }),
    ).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /Clear tag filter/i }));
    expect(push).toHaveBeenCalledWith("/admin/media/library?visibility=public&q=hero");

    mockList.mockResolvedValueOnce({
      success: false,
      error: "Could not load tags.",
    });
    fireEvent.change(screen.getByLabelText("Search filter tags"), { target: { value: "miss" } });
    fireEvent.click(screen.getByRole("button", { name: "Search tags" }));
    expect(await screen.findByText("Could not load tags.")).toBeInTheDocument();

    mockList.mockResolvedValueOnce(
      tagPage([tagView({ id: OTHER, name: "Other" })], { total: 25, offset: 20 }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Next tags" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith({ offset: 20, limit: 20, q: "miss" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Other/ }));
    expect(push).toHaveBeenLastCalledWith(
      `/admin/media/library?visibility=public&q=hero&tag=${OTHER}`,
    );
  });

  it("shows local unavailable retry for tag options", async () => {
    render(
      <MediaTagFilter
        visibility="private"
        q=""
        selectedTagId=""
        initialTags={[]}
        initialTotal={0}
        unavailable
      />,
    );
    expect(screen.getByText("Tag options are unavailable right now.")).toBeInTheDocument();
    mockList.mockResolvedValueOnce(tagPage([tagView()]));
    fireEvent.click(screen.getByRole("button", { name: "Retry loading tags" }));
    expect(await screen.findByRole("button", { name: /Hero/ })).toBeInTheDocument();
  });
});

describe("MediaTagAssignment", () => {
  it("renders assigned tags and saves toggled selections for the selected reference", async () => {
    mockSetTags.mockResolvedValueOnce({
      success: true,
      data: { tags: [{ id: OTHER, name: "Other" }] },
    });
    render(
      <MediaTagAssignment
        mediaId={ASSET}
        label="Hero.png"
        assignedTags={[{ id: TAG, name: "Hero" }]}
        initialTags={[tagView(), tagView({ id: OTHER, name: "Other" })]}
        initialTotal={2}
      />,
    );
    expect(screen.getByLabelText("Tags for Hero.png")).toHaveTextContent("Hero");
    fireEvent.click(screen.getByRole("button", { name: "Edit tags for Hero.png" }));
    expect(screen.getByLabelText("Assign tag Hero")).toBeChecked();
    expect(screen.getByLabelText("Assign tag Other")).not.toBeChecked();

    fireEvent.click(screen.getByLabelText("Assign tag Hero"));
    fireEvent.click(screen.getByLabelText("Assign tag Other"));
    fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
    await waitFor(() =>
      expect(mockSetTags).toHaveBeenCalledWith({
        mediaId: ASSET,
        tagIds: [OTHER],
      }),
    );
    expect(screen.getByLabelText("Tags for Hero.png")).toHaveTextContent("Other");
    expect(screen.getByRole("button", { name: "Edit tags for Hero.png" })).toBeEnabled();
    expect(screen.queryByRole("group", { name: "Choose tags for Hero.png" })).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("shows empty state, cancels local selection, and surfaces save errors", async () => {
    mockSetTags.mockResolvedValueOnce({
      success: false,
      error: "That tag no longer exists.",
    });
    render(
      <MediaTagAssignment
        mediaId={ASSET}
        label="Plain.png"
        assignedTags={[]}
        initialTags={[tagView()]}
        initialTotal={1}
      />,
    );
    expect(screen.getByText("No tags")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit tags for Plain.png" }));
    fireEvent.click(screen.getByLabelText("Assign tag Hero"));
    expect(screen.getByLabelText("Assign tag Hero")).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
    expect(await screen.findByText("That tag no longer exists.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group", { name: "Choose tags for Plain.png" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Edit tags for Plain.png" }));
    expect(screen.getByLabelText("Assign tag Hero")).not.toBeChecked();
  });

  it("searches and paginates the assignment selector and syncs refreshed server props", async () => {
    confirmSpy.mockReturnValue(true);
    const { rerender } = render(
      <MediaTagAssignment
        mediaId={ASSET}
        label="Hero.png"
        assignedTags={[{ id: TAG, name: "Hero" }]}
        initialTags={[tagView()]}
        initialTotal={25}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit tags for Hero.png" }));
    mockList.mockResolvedValueOnce({
      success: true,
      data: { items: [tagView({ id: OTHER, name: "Second" })], total: 25, limit: 20, offset: 20 },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next tags" }));
    await waitFor(() =>
      expect(mockList).toHaveBeenCalledWith({ offset: 20, limit: 20 }),
    );
    expect(await screen.findByLabelText("Assign tag Second")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search tags for Hero.png"), {
      target: { value: "sec" },
    });
    mockList.mockResolvedValueOnce({
      success: true,
      data: { items: [tagView({ id: OTHER, name: "Second" })], total: 1, limit: 20, offset: 0 },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Search$/ }));
    await waitFor(() =>
      expect(mockList).toHaveBeenLastCalledWith({ offset: 0, limit: 20, q: "sec" }),
    );
    expect(await screen.findByText("Showing 1–1 of 1 tags")).toBeInTheDocument();

    // A fresh server render replaces local selector/search state and assigned chips.
    rerender(
      <MediaTagAssignment
        mediaId={ASSET}
        label="Hero.png"
        assignedTags={[{ id: OTHER, name: "Second" }]}
        initialTags={[tagView({ id: OTHER, name: "Second" })]}
        initialTotal={1}
      />,
    );
    expect(screen.getByLabelText("Tags for Hero.png")).toHaveTextContent("Second");
    expect(screen.getByLabelText("Assign tag Second")).toBeChecked();
  });
});
