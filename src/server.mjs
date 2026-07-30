import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODEL_PATH = join(ROOT, "model", "main.m4");
const PUBLIC_PATH = join(ROOT, "public");
const DEFAULTS = Object.freeze({
  batches: 100,
  messagesPerBatch: 40,
  linkCountLimit: 8,
});
const FIXED_TIME_UNIX_NANO = "1785283200000000000";

let runtimeCache;

function finiteInteger(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function normalizedInputs(raw = {}) {
  return {
    batches: finiteInteger(raw.batches, DEFAULTS.batches),
    messagesPerBatch: finiteInteger(
      raw.messagesPerBatch ?? raw.messages_per_batch,
      DEFAULTS.messagesPerBatch,
    ),
    linkCountLimit: finiteInteger(
      raw.linkCountLimit ?? raw.link_count_limit,
      DEFAULTS.linkCountLimit,
    ),
  };
}

function m4Binary() {
  return process.env.M4_BIN || "m4";
}

function runtimeProof(binary) {
  if (runtimeCache?.binary === binary) return runtimeCache.value;

  const result = spawnSync(binary, ["--version"], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(
      `GNU M4 runtime not found. ${result.stderr || "Install m4."}`,
    );
  }

  const value = {
    engine: "GNU M4",
    version: result.stdout.trim().split("\n")[0],
    platform: `${process.platform}/${process.arch}`,
    modelPath: "model/main.m4",
    modelSha256: createHash("sha256")
      .update(readFileSync(MODEL_PATH))
      .digest("hex"),
  };
  runtimeCache = { binary, value };
  return value;
}

export function runModel(raw = {}) {
  const input = normalizedInputs(raw);
  const binary = m4Binary();
  const result = spawnSync(
    binary,
    [
      `-DBATCHES=${input.batches}`,
      `-DMESSAGES_PER_BATCH=${input.messagesPerBatch}`,
      `-DLINK_COUNT_LIMIT=${input.linkCountLimit}`,
      MODEL_PATH,
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
    },
  );

  if (result.status !== 0) {
    throw new Error(result.stderr || "GNU M4 model evaluation failed.");
  }

  const model = JSON.parse(result.stdout);
  model.runtime = runtimeProof(binary);
  return model;
}

function attribute(key, value) {
  let wrapped;
  if (typeof value === "boolean") wrapped = { boolValue: value };
  else if (typeof value === "number" && Number.isInteger(value)) {
    wrapped = { intValue: String(value) };
  } else if (typeof value === "number") wrapped = { doubleValue: value };
  else wrapped = { stringValue: String(value) };
  return { key, value: wrapped };
}

function resourceAttributes(model) {
  return [
    attribute("service.name", "invoice-batch-consumer"),
    attribute("service.version", "2026.7.0"),
    attribute("deployment.environment.name", "lab"),
    attribute("telemetry.sdk.language", "m4"),
    attribute("lab.name", model.meta.lab),
  ];
}

function intPoint(value, attrs = []) {
  return {
    attributes: attrs,
    timeUnixNano: FIXED_TIME_UNIX_NANO,
    asInt: String(value),
  };
}

function doublePoint(value, attrs = []) {
  return {
    attributes: attrs,
    timeUnixNano: FIXED_TIME_UNIX_NANO,
    asDouble: value,
  };
}

function sumMetric(name, description, points) {
  return {
    name,
    description,
    unit: "{item}",
    sum: {
      aggregationTemporality: 2,
      isMonotonic: true,
      dataPoints: points,
    },
  };
}

function gaugeMetric(name, description, unit, points) {
  return {
    name,
    description,
    unit,
    gauge: { dataPoints: points },
  };
}

function metricPayload(model) {
  const capped = [attribute("lab.link.strategy", "capped")];
  const preserved = [attribute("lab.link.strategy", "preserved")];
  const metrics = [
    sumMetric(
      "lab.span_link.messages.processed",
      "Messages successfully processed by batch consumers.",
      [intPoint(model.actual.messagesProcessed)],
    ),
    sumMetric(
      "lab.span_link.links.attempted",
      "Producer contexts offered as links.",
      [intPoint(model.actual.linksAttempted, capped)],
    ),
    sumMetric(
      "lab.span_link.links.recorded",
      "Producer contexts retained as span links.",
      [
        intPoint(model.actual.linksRecorded, capped),
        intPoint(model.actual.linksAttempted, preserved),
      ],
    ),
    sumMetric(
      "lab.span_link.links.dropped",
      "Span links discarded after LinkCountLimit was enforced.",
      [
        intPoint(model.actual.linksDropped, capped),
        intPoint(0, preserved),
      ],
    ),
    sumMetric(
      "lab.span_link.spans_with_drops",
      "Consumer spans reporting a non-zero droppedLinksCount.",
      [intPoint(model.summary.spansReportingDroppedLinks, capped)],
    ),
    gaugeMetric(
      "lab.span_link.causal_coverage",
      "Recorded links divided by attempted links.",
      "1",
      [
        doublePoint(
          model.actual.causalCoverageBasisPoints / 10_000,
          capped,
        ),
        doublePoint(1, preserved),
      ],
    ),
    gaugeMetric(
      "lab.span_link.application_success",
      "Successfully processed messages divided by consumed messages.",
      "1",
      [doublePoint(1)],
    ),
  ];

  return {
    resourceMetrics: [
      {
        resource: { attributes: resourceAttributes(model) },
        scopeMetrics: [
          {
            scope: {
              name: "telemetry.sh/span-link-budget-lab",
              version: "1.0.0",
            },
            metrics,
          },
        ],
      },
    ],
  };
}

function hexId(value, width) {
  return value.toString(16).padStart(width, "0").slice(-width);
}

function producerTraceId(index) {
  return hexId(index + 1, 32);
}

function producerSpanId(index) {
  return hexId(index + 1, 16);
}

function link(index) {
  return {
    traceId: producerTraceId(index),
    spanId: producerSpanId(index),
    traceState: "",
    attributes: [
      attribute("messaging.message.id", `msg-${String(index + 1).padStart(3, "0")}`),
    ],
    droppedAttributesCount: 0,
  };
}

function producerSpan(index) {
  return {
    traceId: producerTraceId(index),
    spanId: producerSpanId(index),
    name: "send invoices",
    kind: 4,
    startTimeUnixNano: "1785283199700000000",
    endTimeUnixNano: "1785283199800000000",
    attributes: [
      attribute("messaging.system", "kafka"),
      attribute("messaging.destination.name", "invoices"),
      attribute("messaging.operation.type", "send"),
      attribute("messaging.message.id", `msg-${String(index + 1).padStart(3, "0")}`),
    ],
    status: { code: 0 },
  };
}

function consumerSpan(model, strategy) {
  const capped = strategy === "capped";
  const recorded = capped
    ? model.actual.recordedPerBatch
    : model.inputs.messagesPerBatch;
  const dropped = capped ? model.actual.droppedPerBatch : 0;
  const links = Array.from({ length: recorded }, (_, index) => link(index));

  return {
    traceId: capped
      ? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
      : "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    spanId: capped ? "aaaaaaaaaaaaaaaa" : "bbbbbbbbbbbbbbbb",
    name: "process invoices batch",
    kind: 5,
    startTimeUnixNano: "1785283199900000000",
    endTimeUnixNano: FIXED_TIME_UNIX_NANO,
    attributes: [
      attribute("lab.link.strategy", strategy),
      attribute("messaging.system", "kafka"),
      attribute("messaging.destination.name", "invoices"),
      attribute("messaging.operation.type", "process"),
      attribute(
        "messaging.batch.message_count",
        model.inputs.messagesPerBatch,
      ),
      attribute(
        "otel.span.link_count_limit",
        capped ? model.inputs.linkCountLimit : model.inputs.messagesPerBatch,
      ),
    ],
    links,
    droppedLinksCount: dropped,
    status: { code: 1 },
  };
}

function tracePayload(model) {
  const producers = Array.from(
    { length: model.inputs.messagesPerBatch },
    (_, index) => producerSpan(index),
  );

  return {
    resourceSpans: [
      {
        resource: { attributes: resourceAttributes(model) },
        scopeSpans: [
          {
            scope: {
              name: "telemetry.sh/batch-messaging-instrumentation",
              version: "1.0.0",
            },
            spans: [
              ...producers,
              consumerSpan(model, "capped"),
              consumerSpan(model, "preserved"),
            ],
          },
        ],
      },
    ],
  };
}

function logPayload(model) {
  const logRecords = [
    {
      timeUnixNano: FIXED_TIME_UNIX_NANO,
      observedTimeUnixNano: FIXED_TIME_UNIX_NANO,
      severityNumber: 9,
      severityText: "INFO",
      body: { stringValue: "batch processing completed successfully" },
      attributes: [
        attribute("messaging.batch.message_count", model.inputs.messagesPerBatch),
        attribute("messages.processed", model.inputs.messagesPerBatch),
      ],
    },
  ];

  if (model.actual.droppedPerBatch > 0) {
    logRecords.push({
      timeUnixNano: FIXED_TIME_UNIX_NANO,
      observedTimeUnixNano: FIXED_TIME_UNIX_NANO,
      severityNumber: 13,
      severityText: "WARN",
      body: { stringValue: "span links discarded by LinkCountLimit" },
      attributes: [
        attribute("otel.span.link_count_limit", model.inputs.linkCountLimit),
        attribute(
          "otel.span.dropped_links_count",
          model.actual.droppedPerBatch,
        ),
        attribute("lab.link.strategy", "capped"),
      ],
    });
  }

  return {
    resourceLogs: [
      {
        resource: { attributes: resourceAttributes(model) },
        scopeLogs: [
          {
            scope: {
              name: "telemetry.sh/span-limit-monitor",
              version: "1.0.0",
            },
            logRecords,
          },
        ],
      },
    ],
  };
}

export function buildTelemetry(raw = {}) {
  const model = runModel(raw);
  return {
    generatedAt: "2026-07-29T00:00:00.000Z",
    model,
    metrics: metricPayload(model),
    traces: tracePayload(model),
    logs: logPayload(model),
  };
}

function inputsFromSearch(searchParams) {
  return {
    batches: searchParams.get("batches"),
    messagesPerBatch: searchParams.get("messagesPerBatch"),
    linkCountLimit: searchParams.get("linkCountLimit"),
  };
}

function sendJson(response, status, value) {
  const body = `${JSON.stringify(value, null, 2)}\n`;
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
}

function sendFile(response, path) {
  const types = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
  };
  const body = readFileSync(path);
  response.writeHead(200, {
    "content-type": types[extname(path)] || "application/octet-stream",
    "content-length": body.length,
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "content-security-policy":
      "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'",
  });
  response.end(body);
}

export function createServer() {
  return createHttpServer((request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      if (request.method !== "GET") {
        sendJson(response, 405, { error: "method_not_allowed" });
        return;
      }

      if (url.pathname === "/healthz") {
        const model = runModel();
        sendJson(response, 200, {
          ok: true,
          lab: model.meta.lab,
          runtime: model.runtime,
        });
        return;
      }

      if (url.pathname === "/api/simulate") {
        sendJson(response, 200, runModel(inputsFromSearch(url.searchParams)));
        return;
      }

      if (url.pathname === "/api/telemetry") {
        sendJson(
          response,
          200,
          buildTelemetry(inputsFromSearch(url.searchParams)),
        );
        return;
      }

      const staticFiles = {
        "/": "index.html",
        "/index.html": "index.html",
        "/app.js": "app.js",
        "/styles.css": "styles.css",
      };
      const file = staticFiles[url.pathname];
      if (!file) {
        sendJson(response, 404, { error: "not_found" });
        return;
      }
      sendFile(response, join(PUBLIC_PATH, file));
    } catch (error) {
      sendJson(response, 500, {
        error: "lab_failure",
        message: error.message,
      });
    }
  });
}

function cliInputs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index + 1];
    if (argv[index] === "--batches") result.batches = value;
    if (argv[index] === "--messages-per-batch") {
      result.messagesPerBatch = value;
    }
    if (argv[index] === "--link-count-limit") {
      result.linkCountLimit = value;
    }
  }
  return result;
}

async function main() {
  const command = process.argv[2] || "serve";
  const input = cliInputs(process.argv.slice(3));

  if (command === "simulate") {
    process.stdout.write(`${JSON.stringify(runModel(input), null, 2)}\n`);
    return;
  }
  if (command === "telemetry") {
    process.stdout.write(`${JSON.stringify(buildTelemetry(input), null, 2)}\n`);
    return;
  }
  if (command === "validate") {
    const result = runModel();
    if (
      result.meta.lab !== "span-link-budget-lab" ||
      result.actual.messagesProcessed <= 0
    ) {
      throw new Error("GNU M4 model returned an invalid result.");
    }
    process.stdout.write(
      `GNU M4 model valid: ${result.runtime.version}; ` +
        `${result.actual.linksDropped} dropped links\n`,
    );
    return;
  }
  if (command !== "serve") throw new Error(`Unknown command: ${command}`);

  const port = finiteInteger(process.env.PORT, 8080);
  const server = createServer();
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(
      `span-link-budget-lab listening on http://0.0.0.0:${port}\n`,
    );
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}
