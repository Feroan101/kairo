import { access, mkdtemp, readdir, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RuntimeError } from "../src/runtime/errors.ts";
import { WorkspaceManager } from "../src/workspace.ts";
import { IDS } from "./support.ts";

describe("WorkspaceManager", () => {
  let base: string;
  let root: string;
  let workspace: WorkspaceManager;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "kairo-workspace-test-"));
    root = join(base, "workspaces");
    workspace = new WorkspaceManager({
      root,
      containerUser: { uid: 20_001, gid: 20_001 },
    });
    await workspace.initialize();
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("creates private job workspaces under the managed root", async () => {
    const path = await workspace.create(IDS.job, 1);

    expect(path.startsWith(root)).toBe(true);
    expect((await stat(path)).mode & 0o777).toBe(0o700);
  });

  it("removes a managed workspace", async () => {
    const path = await workspace.create(IDS.job, 1);

    await workspace.cleanup(path);

    await expect(access(path)).rejects.toThrow();
  });

  it("rejects paths outside the managed root", async () => {
    await expect(workspace.cleanup(join(base, "outside"))).rejects.toMatchObject({
      code: "INVALID_WORKSPACE",
    });
  });

  it("rejects symlinks that escape the managed root", async () => {
    const outside = await mkdtemp(join(tmpdir(), "kairo-outside-"));
    const link = join(root, "escape");
    await symlink(outside, link);

    await expect(workspace.assertManagedPath(link)).rejects.toBeInstanceOf(RuntimeError);
    await rm(outside, { recursive: true, force: true });
  });

  it("removes orphaned workspaces while preserving active ones", async () => {
    const active = await workspace.create(IDS.job, 1);
    await workspace.create(IDS.otherJob, 1);

    const removed = await workspace.cleanupOrphans([active]);

    expect(removed).toBe(1);
    expect((await readdir(root)).length).toBe(1);
    expect((await stat(active)).isDirectory()).toBe(true);
  });
});
