// node --import tsx --test docs/verification/materials-quality-next/kimi-v4/freeze-requests.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { qualificationInput } from "../../../../scripts/materials-qualification-inputs.ts";
import { buildDocumentAnalysisBody } from "../../../../worker/document-executor/provider-http.ts";
import { freezeRequests, rebuildHistoricalReview, verifyBody } from "./freeze-requests.mjs";

const readJson = url => JSON.parse(readFileSync(new URL(url, import.meta.url)));
const bindings = readJson("./request-bindings.json");
const previous = readJson("../modal-request-bindings.json");
const { config, qualification } = bindings.configurations["resume-jd"];
const fixture = readJson("../../../../tests/fixtures/documents/quality-corpus.json").documents[0];
const input = qualificationInput(fixture, config.providerPolicyId);
const wire = buildDocumentAnalysisBody(input, config, qualification);

test("rebuilds the unsigned, body-free 30-document manifest using the frozen application", async () => {
  const { manifest, reviewBytes } = await freezeRequests();
  assert.equal(JSON.stringify(manifest, null, 2) + "\n", readFileSync(new URL("./request-bindings.json", import.meta.url), "utf8"));
  assert.equal(reviewBytes.length, 6276);
  assert.equal(manifest.authorization, null);
  for (const c of Object.values(manifest.configurations)) assert.equal(c.qualification.qualified, false);
  assert.doesNotMatch(JSON.stringify(manifest), /"(?:messages|content|text|segments|goldFields|expectedReviewPoints|apiKey|credentialSha256)":/u);
  assert.equal(manifest.records[0].requestBodySha256, "a24c2f000795199826c2d970b5678ad54985a457dc4c7c560c3162636ac5836d");
  manifest.sources.corpora[0].sha256 = "0".repeat(64);
  assert.deepEqual((await freezeRequests()).manifest, bindings);
});

test("rejects transport, recipient, privacy, price and output changes even when the source message is identical", () => {
  const changes = [
    b => { b.tools = []; }, b => { b.plugins = []; }, b => { b.models = [b.model]; },
    b => { b.provider.allow_fallbacks = true; }, b => { b.provider.only = ["moonshotai/mxfp4"]; },
    b => { b.provider.order.push("another/provider"); }, b => { b.provider.zdr = false; },
    b => { b.provider.data_collection = "allow"; }, b => { b.provider.require_parameters = false; },
    b => { b.provider.max_price.completion = 11; }, b => { b.provider.max_price.request = 1; },
    b => { b.reasoning.effort = "medium"; }, b => { delete b.reasoning; }, b => { b.max_tokens = 8192; },
    b => { b.stream = true; }, b => { b.response_format.type = "text"; },
  ];
  for (const change of changes) {
    const body = JSON.parse(wire);
    change(body);
    assert.throws(() => verifyBody(JSON.stringify(body), input, config.providerPolicyId), /Unexpected request parameters/);
  }
});

test("rejects additions to the user data and modifications to either message", () => {
  for (const change of [
    b => { b.messages[0].content += " "; },
    b => { b.messages.push(b.messages[1]); },
    b => { b.messages[1].content = JSON.stringify({ ...JSON.parse(b.messages[1].content), reference: true }); },
  ]) {
    const body = JSON.parse(wire);
    change(body);
    assert.throws(() => verifyBody(JSON.stringify(body), input, config.providerPolicyId), /Unexpected request messages/);
  }
});

test("rejects missing, duplicated, reordered, or substituted commitments", () => {
  for (const [change, error] of [
    [rows => rows.pop(), /Incomplete/],
    [rows => { rows[0].documentId = rows[1].documentId; }, /Duplicate documentId/],
    [rows => { rows[0].requestBodySha256 = rows[1].requestBodySha256; }, /Duplicate requestBodySha256/],
    [rows => { [rows[0], rows[1]] = [rows[1], rows[0]]; }, /reordered/],
    [rows => { rows[0].v3RequestBodySha256 = "0".repeat(64); }, /Historical V3/],
    [rows => { rows[0].requestBodySha256 = "0".repeat(64); }, /Historical V4/],
    [rows => { rows[0].reservationMicroUsd++; }, /Historical V4/],
  ]) {
    const rows = structuredClone(bindings.records);
    change(rows);
    assert.throws(() => rebuildHistoricalReview(rows, previous.records), error);
  }
});
