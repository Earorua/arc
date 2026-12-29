# Reconcile a failed Research charge

A failed result can incur a real charge. Retain the immutable receipt, run, quota ledger and validation decision. An external settlement changes only the funding reservation, its original UTC day and month buckets and a separate evidence record. No public reconciliation route exists.

## Normal processing

The private executor uses full provider usage when available. If validation fails and only a credible positive cost is known, it adds that charge to all completed stages and signs a failed receipt with `billedMicros`. Neither the price nor the billing lookup can supply missing search counts, sources or course content.

If cost is missing and the response supplied an eligible generation ID, the executor can make one read-only [generation lookup](https://openrouter.ai/docs/api/api-reference/generations/get-request-%26-usage-metadata-for-a-generation) within three seconds and the original deadline. It checks the returned ID, model, billing mode, cancellation flag and cost. No completion is replayed. IDs stay in the executor during the lookup. The `cost-only` warning indicates a charge was established. A `billing-unresolved` warning calls for reconciliation. A zero-price tool parent alone cannot prove that its children were free.

## Resolve an outstanding hold

1. Check that the run failed with a completed phase-five body import, unknown cost and no separate recovery. Verify the reservation, original period keys, current bucket versions, execution window, model and receipt hash. Exclude overlapping requests before attributing any bill by time. Stop if the evidence is ambiguous.
2. Obtain the complete, isolated provider activity export for that attempt, including tool and model rows. Keep it private. Parse the CSV with a CSV reader preserving strings. Pass the rows and the verified key name, model slug and UTC millisecond window to `verifiedOpenRouterSpend` from [the operator script](../../scripts/reconcile-research-hold.ts). It rejects duplicate generation IDs, unconfirmed charges and out-of-window rows. Sum the exported totals once, including any zero-cost parent, and round the sum up to whole microdollars only at settlement.
3. Supply the returned fields plus the receipt hash, SHA-256 of the private evidence, model slug, reservation creation and last-update millisecond timestamps, maximum in micros and the two bucket versions to `reconciliationSql`. The script is offline. Check the private SQL against one matching row. Run the entire result as one atomic D1 batch only with authority for that specific adjustment. A row-count assertion failure must roll back all statements. Never submit individual statements, edit journal JSON or reuse a different receipt.
4. Read the database again, even after a timeout. Expect exactly one `research-bill-v1` record tied to the original owner and reservation, a settled amount matching the verified cost, and a decrease of the full reservation in both original buckets. Each bucket increases settled spend by the same charge. Check current admission capacity separately. Preserve failure status and never run an inference to test a balance.

Deploy the backward-compatible site reader before the executor starts emitting cost-only receipts. During rollback, revert the executor first and retain the compatible site reader for any stored new receipts and reconciled imports.
