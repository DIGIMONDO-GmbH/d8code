import { EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as LinearAgentStore from "./LinearAgentStore.ts";

const MACHINES_KEY = "machines";
const decodeMachineIds = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

/** The linked environments the user lets take chats; this host always does. */
export const readMachineIds = (store: LinearAgentStore.LinearAgentStore["Service"]) =>
  store
    .getConfig(MACHINES_KEY)
    .pipe(
      Effect.map((raw) =>
        raw === null
          ? []
          : Option.getOrElse(decodeMachineIds(raw), () => []).map((id) => EnvironmentId.make(id)),
      ),
    );

export const writeMachineIds = (
  store: LinearAgentStore.LinearAgentStore["Service"],
  ids: ReadonlyArray<EnvironmentId>,
) => store.setConfig(MACHINES_KEY, ids.length === 0 ? null : JSON.stringify([...new Set(ids)]));
