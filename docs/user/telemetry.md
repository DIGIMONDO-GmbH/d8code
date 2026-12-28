# Product usage data and diagnostics

This build of T3 Code sends no product usage data or mobile crash
reports, and it does not include T3 Connect. **Settings → General → Privacy & telemetry** shows
telemetry as off and locked. `T3CODE_TELEMETRY_TIER`, `T3CODE_TELEMETRY_ENABLED` and managed-policy
telemetry settings have nothing left to turn off.

Agent feedback reports are still saved on your machine, but never sent. `t3 feedback list` shows
them. The mobile app keeps crash logs on the device under **Settings > About T3 Code >
Diagnostics** and does not upload them.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is separate from T3 Code telemetry, and Off does not stop it.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`T3CODE_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
