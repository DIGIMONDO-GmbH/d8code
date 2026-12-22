import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Whether this process serves as a team's hub. Read once when it starts, from the database that
 * only `t3 hub on|off` writes: no client setting or MCP tool reaches it.
 */
export const HubMode = Context.Reference<boolean>("t3/hub/HubMode", {
  defaultValue: () => false,
});

export const readSavedHubMode = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ enabled: number }>`SELECT enabled FROM hub_settings WHERE id = 1`;
  return rows[0]?.enabled === 1;
});

export const layerFromDatabase = Layer.effect(HubMode, readSavedHubMode);

export const HUB_NO_PROVIDER_MESSAGE =
  "This server is a hub, so it never runs an agent or a provider. Do this on your own machine.";

export const HUB_NO_OUTGOING_LINKS_MESSAGE =
  "This server is a hub, so it makes no links to other environments.";
