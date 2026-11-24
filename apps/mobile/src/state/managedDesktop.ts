import { createManagedDesktopEnvironmentAtoms } from "@t3tools/client-runtime/state/managedDesktop";
import { connectionAtomRuntime } from "../connection/runtime";
export const managedDesktopEnvironment =
  createManagedDesktopEnvironmentAtoms(connectionAtomRuntime);
