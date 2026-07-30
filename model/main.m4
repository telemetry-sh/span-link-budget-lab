ifdef(`BATCHES',,`define(`BATCHES', `100')')dnl
ifdef(`MESSAGES_PER_BATCH',,`define(`MESSAGES_PER_BATCH', `40')')dnl
ifdef(`LINK_COUNT_LIMIT',,`define(`LINK_COUNT_LIMIT', `8')')dnl
define(`CLAMP', `ifelse(eval($1 < $2), `1', `$2', eval($1 > $3), `1', `$3', `$1')')dnl
define(`LAB_BATCHES', CLAMP(BATCHES, 1, 500))dnl
define(`LAB_MESSAGES', CLAMP(MESSAGES_PER_BATCH, 2, 128))dnl
define(`LAB_LIMIT', CLAMP(LINK_COUNT_LIMIT, 0, 128))dnl
define(`RECORDED_PER_BATCH', `ifelse(eval(LAB_LIMIT < LAB_MESSAGES), `1', LAB_LIMIT, LAB_MESSAGES)')dnl
define(`DROPPED_PER_BATCH', `eval(LAB_MESSAGES - RECORDED_PER_BATCH)')dnl
define(`TOTAL_MESSAGES', `eval(LAB_BATCHES * LAB_MESSAGES)')dnl
define(`TOTAL_RECORDED', `eval(LAB_BATCHES * RECORDED_PER_BATCH)')dnl
define(`TOTAL_DROPPED', `eval(LAB_BATCHES * DROPPED_PER_BATCH)')dnl
define(`COVERAGE_BASIS_POINTS', `eval((RECORDED_PER_BATCH * 10000 + LAB_MESSAGES / 2) / LAB_MESSAGES)')dnl
define(`GAP_BASIS_POINTS', `eval(10000 - COVERAGE_BASIS_POINTS)')dnl
{
  "meta": {
    "lab": "span-link-budget-lab",
    "model": "GNU M4",
    "signal": "OpenTelemetry traces",
    "failureMode": "span links discarded after context propagation"
  },
  "inputs": {
    "batches": LAB_BATCHES,
    "messagesPerBatch": LAB_MESSAGES,
    "linkCountLimit": LAB_LIMIT,
    "specDefaultLinkCountLimit": 128
  },
  "actual": {
    "messagesProcessed": TOTAL_MESSAGES,
    "processingSuccessBasisPoints": 10000,
    "linksAttempted": TOTAL_MESSAGES,
    "linksRecorded": TOTAL_RECORDED,
    "linksDropped": TOTAL_DROPPED,
    "recordedPerBatch": RECORDED_PER_BATCH,
    "droppedPerBatch": DROPPED_PER_BATCH,
    "causalCoverageBasisPoints": COVERAGE_BASIS_POINTS,
    "causalGapBasisPoints": GAP_BASIS_POINTS
  },
  "strategies": [
    {
      "id": "capped",
      "label": "Low link budget",
      "linkCountLimit": LAB_LIMIT,
      "recordedPerBatch": RECORDED_PER_BATCH,
      "droppedPerBatch": DROPPED_PER_BATCH,
      "droppedLinksCount": DROPPED_PER_BATCH,
      "causalCoverageBasisPoints": COVERAGE_BASIS_POINTS,
      "verdict": "processing green, causal graph incomplete"
    },
    {
      "id": "preserved",
      "label": "Batch-sized link budget",
      "linkCountLimit": LAB_MESSAGES,
      "recordedPerBatch": LAB_MESSAGES,
      "droppedPerBatch": 0,
      "droppedLinksCount": 0,
      "causalCoverageBasisPoints": 10000,
      "verdict": "every producer context remains queryable"
    }
  ],
  "summary": {
    "applicationSuccessBasisPoints": 10000,
    "traceCausalityBasisPoints": COVERAGE_BASIS_POINTS,
    "visibilityGapBasisPoints": GAP_BASIS_POINTS,
    "producerTracesOrphanedPerBatch": DROPPED_PER_BATCH,
    "spansReportingDroppedLinks": ifelse(eval(DROPPED_PER_BATCH > 0), `1', LAB_BATCHES, `0')
  },
  "finding": "Every message was processed, but the configured link budget discarded TOTAL_DROPPED causal edges. OTLP droppedLinksCount is the evidence that the trace graph is incomplete."
}
