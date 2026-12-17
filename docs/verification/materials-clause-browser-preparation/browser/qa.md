# Local cross-check for the December 13 synthetic responses

Verify the current English controls in a local component harness. A simulated service supplies two recorded assistant messages, using current browser segment identifiers only. All document actions must use the actual UI and route handlers. No model, cloud account or persistent user store.

| Visible claim | Checks |
| --- | --- |
| Resume prefill | Gate the button on consent, change and restore the text, verify that consent resets. Use the original text, view its evidence and check the missing terms and required review. |
| User correction | Reject a non-source term and a duplicate. Add, remove and restore source terms. Refresh. Check that confirmation remains separate from ability adoption. |
| Plan preview | Check unconfirmed documents cannot enter a preview. Verify the corrected terms, their course associations, and remaining limitations. Add the saved JD. Try the manual supplementary path if available. Check browser and server state with no new analysis. |
| Layout | Inspect the initial desktop viewport and the dense review and preview states at a narrow width, including chip and confirmation visibility. Check viewport and local control clipping. |
| Off-path | Exercise an interrupted draft, invalid correction and removal of a material from the selection. Confirm absence of outgoing requests, leaked raw content in local web storage and console errors. |
