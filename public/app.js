const elements = {
  form: document.querySelector("#controls"),
  batches: document.querySelector("#batches"),
  messages: document.querySelector("#messages"),
  limit: document.querySelector("#limit"),
  batchesOutput: document.querySelector("#batches-output"),
  messagesOutput: document.querySelector("#messages-output"),
  limitOutput: document.querySelector("#limit-output"),
  runtimeVersion: document.querySelector("#runtime-version"),
  heroMessages: document.querySelector("#hero-messages"),
  heroLinks: document.querySelector("#hero-links"),
  heroDropped: document.querySelector("#hero-dropped"),
  heroNodeField: document.querySelector("#hero-node-field"),
  mapCoverage: document.querySelector("#map-coverage"),
  mapDroppedCount: document.querySelector("#map-dropped-count"),
  processedTotal: document.querySelector("#processed-total"),
  causalCoverage: document.querySelector("#causal-coverage"),
  recordedTotal: document.querySelector("#recorded-total"),
  causalGap: document.querySelector("#causal-gap"),
  messageNodes: document.querySelector("#message-nodes"),
  consoleVerdict: document.querySelector("#console-verdict"),
  consumerLinks: document.querySelector("#consumer-links"),
  consumerDropped: document.querySelector("#consumer-dropped"),
  cappedRing: document.querySelector("#capped-ring"),
  cappedProcessed: document.querySelector("#capped-processed"),
  cappedRecorded: document.querySelector("#capped-recorded"),
  cappedDropped: document.querySelector("#capped-dropped"),
  preservedProcessed: document.querySelector("#preserved-processed"),
  preservedRecorded: document.querySelector("#preserved-recorded"),
  queryDropped: document.querySelector("#query-dropped"),
  querySpans: document.querySelector("#query-spans"),
  queryCoverage: document.querySelector("#query-coverage"),
};

const integer = new Intl.NumberFormat("en-US");
const percent = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
let sequence = 0;
let debounceTimer;

function pct(basisPoints) {
  return `${percent.format(basisPoints / 100)}%`;
}

function renderNodes(container, count, recorded, compact = false) {
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < count; index += 1) {
    const node = document.createElement("span");
    node.className = index < recorded ? "node recorded" : "node dropped";
    node.title =
      index < recorded
        ? `message ${index + 1}: link recorded`
        : `message ${index + 1}: link dropped`;
    node.setAttribute("aria-label", node.title);
    if (!compact) node.textContent = String(index + 1).padStart(2, "0");
    fragment.append(node);
  }
  container.replaceChildren(fragment);
}

function query() {
  return new URLSearchParams({
    batches: elements.batches.value,
    messagesPerBatch: elements.messages.value,
    linkCountLimit: elements.limit.value,
  }).toString();
}

function paint(model) {
  const { inputs, actual, summary, runtime } = model;
  const recorded = integer.format(actual.linksRecorded);
  const dropped = integer.format(actual.linksDropped);
  const processed = integer.format(actual.messagesProcessed);
  const coverage = pct(actual.causalCoverageBasisPoints);

  elements.batches.value = inputs.batches;
  elements.messages.value = inputs.messagesPerBatch;
  elements.limit.value = inputs.linkCountLimit;
  elements.batchesOutput.value = integer.format(inputs.batches);
  elements.messagesOutput.value = integer.format(inputs.messagesPerBatch);
  elements.limitOutput.value = integer.format(inputs.linkCountLimit);
  elements.runtimeVersion.textContent = runtime.version;

  elements.heroMessages.textContent = integer.format(inputs.messagesPerBatch);
  elements.heroLinks.textContent = integer.format(actual.recordedPerBatch);
  elements.heroDropped.textContent =
    `${integer.format(actual.droppedPerBatch)} producer contexts`;
  elements.mapCoverage.textContent = `${coverage} connected`;
  elements.mapDroppedCount.textContent =
    `droppedLinksCount: ${integer.format(actual.droppedPerBatch)}`;
  elements.processedTotal.textContent = `${processed} messages processed`;
  elements.causalCoverage.textContent = coverage;
  elements.recordedTotal.textContent =
    `${recorded} / ${integer.format(actual.linksAttempted)} links retained`;
  elements.causalGap.textContent = pct(actual.causalGapBasisPoints);

  elements.consoleVerdict.textContent =
    `${integer.format(actual.droppedPerBatch)} / ` +
    `${integer.format(inputs.messagesPerBatch)} links dropped`;
  elements.consumerLinks.textContent = integer.format(actual.recordedPerBatch);
  elements.consumerDropped.textContent =
    integer.format(actual.droppedPerBatch);

  elements.cappedRing.textContent = coverage;
  elements.cappedProcessed.textContent = processed;
  elements.cappedRecorded.textContent = recorded;
  elements.cappedDropped.textContent = dropped;
  elements.preservedProcessed.textContent = processed;
  elements.preservedRecorded.textContent =
    integer.format(actual.linksAttempted);
  elements.queryDropped.textContent = dropped;
  elements.querySpans.textContent =
    integer.format(summary.spansReportingDroppedLinks);
  elements.queryCoverage.textContent =
    (actual.causalCoverageBasisPoints / 10_000).toFixed(2);

  renderNodes(
    elements.heroNodeField,
    inputs.messagesPerBatch,
    actual.recordedPerBatch,
    true,
  );
  renderNodes(
    elements.messageNodes,
    inputs.messagesPerBatch,
    actual.recordedPerBatch,
  );
}

function setLoading(loading) {
  elements.form.classList.toggle("is-loading", loading);
  elements.form.setAttribute("aria-busy", String(loading));
}

async function refresh() {
  const current = ++sequence;
  setLoading(true);
  try {
    const response = await fetch(`/api/simulate?${query()}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error(`model returned ${response.status}`);
    const model = await response.json();
    if (current === sequence) paint(model);
  } catch (error) {
    if (current === sequence) {
      elements.runtimeVersion.textContent = `model unavailable: ${error.message}`;
    }
  } finally {
    if (current === sequence) setLoading(false);
  }
}

function scheduleRefresh() {
  window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(refresh, 90);
}

elements.form.addEventListener("input", () => {
  elements.batchesOutput.value = integer.format(elements.batches.value);
  elements.messagesOutput.value = integer.format(elements.messages.value);
  elements.limitOutput.value = integer.format(elements.limit.value);
  scheduleRefresh();
});

refresh();
