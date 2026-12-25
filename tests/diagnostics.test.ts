import assert from "node:assert/strict";
import test from "node:test";
import {
  Int32, MongoNetworkError, MongoNetworkTimeoutError, MongoServerError, MongoServerSelectionError,
} from "mongodb";
import { classify, errorBody } from "../src/core/errors.js";
import { assertWriteResult } from "../src/core/engine.js";

function describeIssue(error: unknown, write = false) {
  const body = errorBody(classify(error, write));
  assert.doesNotMatch(JSON.stringify(body), /sensitive|mongodb:\/\/|private-field|stackTrace/);
  return body;
}

test("UX-013 MongoDB diagnostics use evidence and discard original messages and key values", () => {
  for (const [code, category] of [
    [2, "parameter"], [9, "syntax"], [18, "authentication"], [13, "authorization"],
    [26, "namespace"], [43, "cursor"], [50, "deadline"], [59, "unsupported"],
    [11000, "duplicate"], [121, "validation"], [251, "transaction"], [9999, "database"],
  ] as const) {
    const e = new MongoServerError({code:new Int32(code), errmsg:"sensitive", keyValue:{"private-field":1}});
    const d = describeIssue(e).error.diagnostic;
    assert.equal(d?.category, category);
    assert.equal(d?.mongo_code, code);
    assert.ok(d?.hint && d.reason);
  }
  const bad = new MongoServerError({code:2,errmsg:"unknown operator: $sensitive"});
  assert.equal(describeIssue(bad).error.diagnostic?.category, "operator");
  assert.equal(describeIssue(new MongoServerError({code:"private-field"})).error.diagnostic?.mongo_code,undefined);
});

test("UX-013 selection, nested DNS and TLS errors do not disclose server names", () => {
  for (const [code, expected] of [["ENOTFOUND","dns"],["ECONNREFUSED","refused"],["CERT_HAS_EXPIRED","certificateExpired"],["UNABLE_TO_VERIFY_LEAF_SIGNATURE","tls"]]) {
    const cause = Object.assign(new Error("mongodb://sensitive"), {code});
    const network = new MongoNetworkError("sensitive", {cause});
    const selection = new MongoServerSelectionError("sensitive",{servers:new Map([["sensitive", {error:network}]])} as never);
    assert.equal(describeIssue(selection).error.diagnostic?.category,expected);
    assert.equal(describeIssue(network, true).outcome,"unknown");
  }
  assert.equal(describeIssue(new MongoServerSelectionError("sensitive",{} as never)).error.diagnostic?.category,"selection");
});

test("UX-013 uncertain writes never receive a retry hint or a definite failure", () => {
  const commit = new MongoServerError({code:251,errmsg:"sensitive"});
  commit.addErrorLabel("UnknownTransactionCommitResult");
  for (const failure of [commit, new MongoServerError({code:50,errmsg:"sensitive"}), new MongoNetworkTimeoutError("sensitive")]) {
    const body = describeIssue(failure,true);
    assert.equal(body.outcome,"unknown");
    assert.match(body.error.diagnostic!.hint,/核对/);
    assert.doesNotMatch(body.error.diagnostic!.hint,/重试|重新执行/);
  }
  assert.equal(describeIssue(new MongoNetworkTimeoutError("sensitive")).outcome,"failed");
});

test("UX-013 a single rejected insert and a mixed result retain accurate counts and safe causes", () => {
  for (const n of [0,1]) {
    const issue = {code:11000,index:n,op:{sensitive:true},errmsg:"sensitive"};
    assert.throws(()=>assertWriteResult({n,writeErrors:[issue]}, {insert:"items",documents:Array(n+1).fill({})}),e=>{
      const body=describeIssue(e,true);
      assert.equal(body.outcome,n?"partial":"failed");
      const details=body.error.details as {writeErrors:{errmsg:string}[]};
      assert.match(details.writeErrors[0].errmsg,/唯一索引/);
      assert.equal(body.error.diagnostic?.category,n?"batch":"duplicate");
      return true;
    });
  }
});
