import { createDesktopEnvironmentAtoms } from "@t3tools/client-runtime/state/desktop";
import { connectionAtomRuntime } from "../connection/runtime";
export const desktopEnvironment = createDesktopEnvironmentAtoms(connectionAtomRuntime);
