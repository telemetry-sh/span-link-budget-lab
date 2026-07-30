import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  buildTelemetry,
  createServer,
  runModel,
} from "../src/server.mjs";

let server;
let baseUrl;

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (!server) return;
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

test("default batches process every message but lose 80% of causal links", () => {
  const result = runModel();

  assert.equal(result.inputs.batches, 100);
  assert.equal(result.inputs.messagesPerBatch, 40);
  assert.equal(result.inputs.linkCountLimit, 8);
  assert.equal(result.actual.messagesProcessed, 4_000);
  assert.equal(result.actual.linksRecorded, 800);
  assert.equal(result.actual.linksDropped, 3_200);
  assert.equal(result.actual.causalCoverageBasisPoints, 2_000);
  assert.equal(result.actual.processingSuccessBasisPoints, 10_000);
});

test("a batch-sized link budget preserves every producer context", () => {
  const result = runModel({
    batches: 12,
    messagesPerBatch: 25,
    linkCountLimit: 25,
  });

  assert.equal(result.actual.linksDropped, 0);
  assert.equal(result.actual.causalCoverageBasisPoints, 10_000);
  assert.equal(result.summary.spansReportingDroppedLinks, 0);
  assert.equal(result.strategies[0].droppedLinksCount, 0);
});

test("a zero link budget keeps processing green while erasing causality", () => {
  const result = runModel({
    batches: 3,
    messagesPerBatch: 10,
    linkCountLimit: 0,
  });

  assert.equal(result.actual.messagesProcessed, 30);
  assert.equal(result.actual.linksRecorded, 0);
  assert.equal(result.actual.linksDropped, 30);
  assert.equal(result.summary.visibilityGapBasisPoints, 10_000);
});

test("the M4 model clamps hostile or oversized inputs", () => {
  const result = runModel({
    batches: -50,
    messagesPerBatch: 999,
    linkCountLimit: 999,
  });

  assert.equal(result.inputs.batches, 1);
  assert.equal(result.inputs.messagesPerBatch, 128);
  assert.equal(result.inputs.linkCountLimit, 128);
  assert.equal(result.actual.linksDropped, 0);
});

test("OTLP consumer spans expose recorded links and droppedLinksCount", () => {
  const telemetry = buildTelemetry();
  const spans = telemetry.traces.resourceSpans[0].scopeSpans[0].spans;
  const capped = spans.find((span) =>
    span.attributes?.some(
      (item) =>
        item.key === "lab.link.strategy" &&
        item.value.stringValue === "capped",
    )
  );
  const preserved = spans.find((span) =>
    span.attributes?.some(
      (item) =>
        item.key === "lab.link.strategy" &&
        item.value.stringValue === "preserved",
    )
  );

  assert.equal(capped.links.length, 8);
  assert.equal(capped.droppedLinksCount, 32);
  assert.equal(preserved.links.length, 40);
  assert.equal(preserved.droppedLinksCount, 0);
  assert.equal(capped.links[0].attributes[0].key, "messaging.message.id");
});

test("OTLP metrics separate processing success from causal coverage", () => {
  const telemetry = buildTelemetry();
  const metrics =
    telemetry.metrics.resourceMetrics[0].scopeMetrics[0].metrics;
  const processed = metrics.find(
    (metric) => metric.name === "lab.span_link.messages.processed",
  );
  const dropped = metrics.find(
    (metric) => metric.name === "lab.span_link.links.dropped",
  );
  const coverage = metrics.find(
    (metric) => metric.name === "lab.span_link.causal_coverage",
  );

  assert.equal(processed.sum.dataPoints[0].asInt, "4000");
  assert.equal(dropped.sum.dataPoints[0].asInt, "3200");
  assert.equal(coverage.gauge.dataPoints[0].asDouble, 0.2);
  assert.equal(coverage.gauge.dataPoints[1].asDouble, 1);
});

test("runtime proof and warning logs preserve the drop evidence", () => {
  const telemetry = buildTelemetry();
  const logs =
    telemetry.logs.resourceLogs[0].scopeLogs[0].logRecords;

  assert.equal(telemetry.model.runtime.engine, "GNU M4");
  assert.match(telemetry.model.runtime.version, /GNU M4/i);
  assert.match(telemetry.model.runtime.modelSha256, /^[a-f0-9]{64}$/);
  assert.equal(logs.length, 2);
  assert.equal(logs[1].severityText, "WARN");
  assert.equal(
    logs[1].attributes.find(
      (item) => item.key === "otel.span.dropped_links_count",
    ).value.intValue,
    "32",
  );
});

test("HTTP endpoints expose the UI, model, telemetry, and health", async () => {
  const [page, model, telemetry, health, missing] = await Promise.all([
    fetch(`${baseUrl}/`),
    fetch(
      `${baseUrl}/api/simulate?batches=12&messagesPerBatch=25&linkCountLimit=6`,
    ),
    fetch(`${baseUrl}/api/telemetry`),
    fetch(`${baseUrl}/healthz`),
    fetch(`${baseUrl}/missing`),
  ]);

  assert.equal(page.status, 200);
  assert.match(
    await page.text(),
    /id="hero-messages">40<\/strong> messages/,
  );

  const modelBody = await model.json();
  assert.equal(modelBody.actual.messagesProcessed, 300);
  assert.equal(modelBody.actual.linksRecorded, 72);
  assert.equal(modelBody.actual.linksDropped, 228);

  const telemetryBody = await telemetry.json();
  assert.equal(telemetryBody.model.actual.linksDropped, 3_200);

  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.lab, "span-link-budget-lab");
  assert.equal(missing.status, 404);
});
