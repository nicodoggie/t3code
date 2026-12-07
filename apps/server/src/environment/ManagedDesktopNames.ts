import { EnvironmentId, type EnvironmentId as EnvironmentIdType } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";

const decode = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      ownerEnvironmentId: Schema.String,
      childEnvironmentId: Schema.String,
      state: Schema.String,
      name: Schema.optionalKey(Schema.String),
    }),
  ),
);

export const managedDesktopNames = Effect.fn("ManagedDesktopNames.list")(function* (
  fs: FileSystem.FileSystem,
  stateDirectory: string,
  owner: EnvironmentIdType,
) {
  const names = new Map<EnvironmentIdType, string>();
  const directory = `${stateDirectory}/managed-desktops`;
  const files = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
  for (const file of files) {
    if (!/^[a-f0-9-]{36}\.json$/u.test(file)) continue;
    const record = yield* fs.readFileString(`${directory}/${file}`).pipe(
      Effect.flatMap(decode),
      Effect.orElseSucceed(() => null),
    );
    if (record?.ownerEnvironmentId === owner && record.state !== "deleted" && record.name)
      names.set(EnvironmentId.make(record.childEnvironmentId), record.name);
  }
  return names;
});
