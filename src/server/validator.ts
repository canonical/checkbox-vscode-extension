/**
 * Client of scripts/validate_units.py, a long running Python process that
 * checks units with plainbox (like `manage.py validate`).
 */

import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import * as path from "path";
import { ValidationIssue } from "./validation";

export const VALIDATOR = path.join(__dirname, "..", "..", "..", "scripts", "validate_units.py");
const TIMEOUT_MS = 120_000;

export interface ValidationRequest {
  /** manage.py of every provider. */
  providers: string[];
  /** Unsaved contents of open files. */
  documents: Record<string, string>;
  /** Files to report issues for. */
  validate: string[];
  /** Files may have changed on disk. */
  reload?: boolean;
}

export class Validator {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (r: Record<string, ValidationIssue[]>) => void; reject: (e: Error) => void };
  private buffer = "";
  private stderr = "";

  constructor(
    readonly python: string,
    private readonly script = VALIDATOR,
  ) {}

  private start(): ChildProcessWithoutNullStreams {
    const child = spawn(this.python, [this.script], { stdio: ["pipe", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      const newline = this.buffer.indexOf("\n");
      if (newline !== -1 && this.pending) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        const { resolve, reject } = this.pending;
        this.pending = undefined;
        try {
          const response = JSON.parse(line);
          if (response.error !== undefined) {
            reject(new Error(response.error));
          } else {
            resolve(response.issues);
          }
        } catch (error) {
          reject(error as Error);
        }
      }
    });
    // Keep the end of stderr for error messages
    child.stderr.on("data", (chunk: string) => (this.stderr = (this.stderr + chunk).slice(-4000)));
    const fail = (error: Error) => {
      if (this.child === child) {
        this.child = undefined;
      }
      this.pending?.reject(error);
      this.pending = undefined;
    };
    child.on("error", fail);
    child.on("exit", (code) => fail(new Error(`exit code ${code}: ${this.stderr.trim()}`)));
    child.stdin.on("error", () => undefined);
    return child;
  }

  /** Issues by file. One request at a time; rejects if the process fails. */
  request(request: ValidationRequest): Promise<Record<string, ValidationIssue[]>> {
    if (this.pending) {
      return Promise.reject(new Error("a validation is already running"));
    }
    if (!this.child) {
      this.stderr = "";
      this.buffer = "";
      this.child = this.start();
      // A new process has no providers loaded yet
      request = { ...request, reload: true };
    }
    const child = this.child;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
      this.pending = {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
      child.stdin.write(JSON.stringify(request) + "\n");
    });
  }

  /** Whether the process is running (it is restarted by request()). */
  get alive(): boolean {
    return this.child !== undefined;
  }

  dispose() {
    this.child?.kill();
    this.child = undefined;
  }
}
