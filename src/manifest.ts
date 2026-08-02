import { readFile, writeFile } from "fs/promises";
import { join, relative } from "path";

const MANIFEST_FILENAME = ".fetch-manifest.json";
const MANIFEST_VERSION = 1;

interface ManifestData {
  version: number;
  completed: string[];
}

/**
 * Tracks which files have been fully written to disk so an interrupted run
 * can be resumed without re-downloading everything.
 *
 * Existence-on-disk alone isn't enough: a process killed mid-write leaves a
 * truncated PDF behind, which looks "done" to a simple fileExists() check.
 * A file is only treated as complete if it exists AND is recorded here, which
 * is written *after* the file is successfully closed.
 */
export default class Manifest {
  private readonly manifestPath: string;
  private readonly outputRoot: string;
  private readonly completed: Set<string>;
  private readonly enabled: boolean;
  // Serializes writes so concurrent markComplete() calls can't interleave
  // and corrupt the JSON file.
  private writeChain: Promise<void> = Promise.resolve();

  private constructor(
    outputRoot: string,
    completed: Set<string>,
    enabled: boolean
  ) {
    this.outputRoot = outputRoot;
    this.manifestPath = join(outputRoot, MANIFEST_FILENAME);
    this.completed = completed;
    this.enabled = enabled;
  }

  /**
   * Loads an existing manifest from the output directory, or starts a fresh
   * one. Pass enabled=false (via --noResume) to force a full re-download.
   */
  static async load(
    outputRoot: string,
    enabled: boolean = true
  ): Promise<Manifest> {
    if (!enabled) {
      console.log("Resume disabled: all files will be re-downloaded.");
      return new Manifest(outputRoot, new Set(), false);
    }

    try {
      const raw = await readFile(join(outputRoot, MANIFEST_FILENAME), {
        encoding: "utf-8",
      });
      const parsed = JSON.parse(raw) as ManifestData;

      if (parsed.version !== MANIFEST_VERSION || !Array.isArray(parsed.completed)) {
        console.warn(
          "Found a manifest file in an unrecognized format, ignoring it. " +
            "Everything will be re-downloaded."
        );
        return new Manifest(outputRoot, new Set(), true);
      }

      console.log(
        `Resuming: found ${parsed.completed.length} previously completed file(s). ` +
          "Pass --noResume to re-download everything."
      );
      return new Manifest(outputRoot, new Set(parsed.completed), true);
    } catch (e: any) {
      if (e.code !== "ENOENT") {
        console.warn(`Couldn't read the manifest file, starting fresh: ${e}`);
      }
      return new Manifest(outputRoot, new Set(), true);
    }
  }

  /**
   * Manifest keys are paths relative to the output root, so the output folder
   * can be moved or renamed without invalidating the manifest.
   */
  private keyFor(absolutePath: string): string {
    return relative(this.outputRoot, absolutePath);
  }

  /** True if this exact file was recorded as fully written on a previous run. */
  isComplete(absolutePath: string): boolean {
    if (!this.enabled) return false;
    return this.completed.has(this.keyFor(absolutePath));
  }

  /**
   * Logical-key variant, for work whose output filename isn't knowable until
   * after the content has been fetched (wiring SVGs take their title from a
   * header element inside the SVG itself). Skipping on a logical key avoids
   * the network request entirely rather than fetching and then discarding.
   */
  isCompleteKey(key: string): boolean {
    if (!this.enabled) return false;
    return this.completed.has(key);
  }

  /** Records a logical key as complete. See isCompleteKey(). */
  async markCompleteKey(key: string): Promise<void> {
    if (!this.enabled) return;
    this.completed.add(key);
    return this.persist();
  }

  /** Records a file as fully written and flushes the manifest to disk. */
  async markComplete(absolutePath: string): Promise<void> {
    if (!this.enabled) return;

    this.completed.add(this.keyFor(absolutePath));
    return this.persist();
  }

  /** Queues a serialized write of the manifest to disk. */
  private persist(): Promise<void> {
    this.writeChain = this.writeChain.then(async () => {
      const data: ManifestData = {
        version: MANIFEST_VERSION,
        completed: Array.from(this.completed),
      };
      try {
        await writeFile(this.manifestPath, JSON.stringify(data, null, 2));
      } catch (e) {
        // A manifest write failure shouldn't kill an otherwise-good download;
        // worst case is that those files get re-fetched on the next run.
        console.warn(`Couldn't update the manifest file: ${e}`);
      }
    });

    return this.writeChain;
  }

  /** Waits for any pending manifest writes to land. Call before exiting. */
  async flush(): Promise<void> {
    return this.writeChain;
  }
}
