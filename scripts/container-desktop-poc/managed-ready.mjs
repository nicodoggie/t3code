import * as NodeFSP from "node:fs/promises";
import * as NodeChildProcess from "node:child_process";
import * as NodeTimersPromises from "node:timers/promises";
try {
  const deadline = Date.now() + 45000;
  while (true) {
    try {
      const response = await fetch("http://127.0.0.1:3773/.well-known/t3/environment", {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok && (await response.json()).environmentId === process.argv[2]) break;
    } catch {}
    if (Date.now() >= deadline) throw Error();
    await NodeTimersPromises.setTimeout(250);
  }
  const id = (
    await NodeFSP.readFile("/home/cua/.t3-desktop-poc/userdata/environment-id", "utf8")
  ).trim();
  if (id !== process.argv[2]) throw Error();
  const result = JSON.parse(
    NodeChildProcess.execFileSync(
      "node",
      [
        "/opt/t3/dist/bin.mjs",
        "auth",
        "pairing",
        "create",
        "--base-dir",
        "/home/cua/.t3-desktop-poc",
        "--peer-link",
        "--ttl",
        "2m",
        "--json",
      ],
      { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] },
    ),
  );
  if (!result.credential || result.purpose !== "peer-link") throw Error();
  process.stdout.write(result.credential);
} catch {
  process.stderr.write("Managed desktop readiness failed.\n");
  process.exitCode = 1;
}
