/**
 * Vitest's global setup: one node for the run, built once and stopped after. Without the
 * snapshot or the program's build there is no node, and the tests skip (`missing`).
 */
import type { TestProject } from "vitest/node";
import { buildNode, missing, startNode } from "../src/node.js";

declare module "vitest" {
  export interface ProvidedContext {
    /** The node's address; `null` when it could not run here. */
    readonly forkRpc: string | null;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  if (missing().length > 0) {
    project.provide("forkRpc", null);
    return async () => {};
  }
  const node = await startNode(buildNode());
  project.provide("forkRpc", node.url);
  return () => node.stop();
}
