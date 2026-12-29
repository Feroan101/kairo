import { chmod, chown, mkdir, mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import type { ContainerUser } from "./config.ts";
import { RuntimeError } from "./runtime/errors.ts";

const WORKSPACE_NAME_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-\d+-[A-Za-z0-9]{6}$/i;
const CONTROL_ORPHAN_PATTERN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-\d+-[A-Za-z0-9]{6})\.(control|control-out|ipc)$/i;

export interface WorkspaceManagerOptions {
  root: string;
  containerUser: ContainerUser;
}

export class WorkspaceManager {
  readonly root: string;
  private resolvedRoot: string | undefined;
  private readonly containerUser: ContainerUser;

  constructor(options: WorkspaceManagerOptions) {
    if (!isAbsolute(options.root)) {
      throw new RuntimeError("INVALID_WORKSPACE", "Workspace root must be absolute");
    }
    this.root = resolve(options.root);
    this.containerUser = options.containerUser;
  }

  async initialize(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await chmod(this.root, 0o700);
    this.resolvedRoot = await realpath(this.root);
  }

  async create(jobId: string, attempt: number): Promise<string> {
    await this.ensureInitialized();
    const path = await mkdtemp(join(this.resolvedRoot ?? this.root, `${jobId}-${attempt}-`));
    if (
      process.getuid?.() === 0 &&
      (this.containerUser.uid !== 0 || this.containerUser.gid !== 0)
    ) {
      await chown(path, this.containerUser.uid, this.containerUser.gid);
    }
    await chmod(path, 0o2770);
    return this.assertManagedPath(path);
  }

  async cleanup(path: string): Promise<void> {
    const managed = await this.assertManagedPath(path);
    await rm(managed, { recursive: true, force: true, maxRetries: 2 });
    await rm(`${managed}.control`, { recursive: true, force: true, maxRetries: 2 });
    await rm(`${managed}.control-out`, { recursive: true, force: true, maxRetries: 2 });
    await rm(`${managed}.ipc`, { recursive: true, force: true, maxRetries: 2 });
  }

  async cleanupOrphans(activePaths: Iterable<string>): Promise<number> {
    await this.ensureInitialized();
    const root = this.resolvedRoot ?? this.root;
    const active = new Set<string>();
    for (const path of activePaths) {
      try {
        active.add(await this.assertManagedPath(path));
      } catch {
        active.delete(path);
      }
    }

    const entries = await readdir(root, { withFileTypes: true });
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const path = join(root, entry.name);
      if (WORKSPACE_NAME_PATTERN.test(entry.name)) {
        if (active.has(path)) {
          continue;
        }
        await rm(path, { recursive: true, force: true, maxRetries: 2 });
        await rm(`${path}.control`, { recursive: true, force: true, maxRetries: 2 });
        await rm(`${path}.control-out`, { recursive: true, force: true, maxRetries: 2 });
        await rm(`${path}.ipc`, { recursive: true, force: true, maxRetries: 2 });
        removed += 1;
        continue;
      }
      const control = CONTROL_ORPHAN_PATTERN.exec(entry.name);
      if (control && !active.has(join(root, control[1] ?? ""))) {
        await rm(path, { recursive: true, force: true, maxRetries: 2 });
      }
    }
    return removed;
  }

  private async ensureInitialized(): Promise<void> {
    if (this.resolvedRoot === undefined) {
      await this.initialize();
    }
  }

  async assertManagedPath(path: string): Promise<string> {
    if (!isAbsolute(path) || path.includes("\0")) {
      throw new RuntimeError("INVALID_WORKSPACE", "Workspace path is not valid");
    }
    const lexical = resolve(path);
    const root = this.resolvedRoot ?? this.root;
    if (lexical === root || !lexical.startsWith(`${root}${sep}`)) {
      throw new RuntimeError("INVALID_WORKSPACE", "Workspace path is outside the managed root");
    }
    try {
      const info = await stat(lexical);
      if (!info.isDirectory()) {
        throw new RuntimeError("INVALID_WORKSPACE", "Workspace path is not a directory");
      }
      const actual = await realpath(lexical);
      if (actual === root || !actual.startsWith(`${root}${sep}`)) {
        throw new RuntimeError("INVALID_WORKSPACE", "Workspace path escapes the managed root");
      }
      return actual;
    } catch (error) {
      if (error instanceof RuntimeError) {
        throw error;
      }
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return lexical;
      }
      throw new RuntimeError("INVALID_WORKSPACE", "Workspace path could not be validated", {
        cause: error,
      });
    }
  }
}
