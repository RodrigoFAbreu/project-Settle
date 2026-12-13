# exp-gpu-receipt-reader

Experiment: a small model on the Nitro GPU reads receipts

An **experiment**, not committed scope. It depends on the deployment (`ss-14`): the Settle server then runs on
`amd64-node-01`, which has the GPU.

## Idea

An optional "enhanced reading" that sends the receipt (an image, a PDF or another file) to the Settle server,
where a small vision or document model on the Nitro's GPU returns the structured lines. The built-in reader
(PaddleOCR in the browser, the rule parser) stays the default and the fallback.

## Questions to answer first

- Which model fits the GPU's memory (about 6 GB) and reads Portuguese receipts better than the built-in
  reader on the local real receipts? Measure it with the existing accuracy harness before any product work.
- Opt-in only: the image leaves the device for the user's own server, which breaks "receipt reading stays in
  the browser" (M5.5). That needs the owner's decision and a plain-language note in the app.
- HEIC and PDF conversion stay in the browser so the Content-Security-Policy does not change.
- Authentication does not exist yet: the endpoint is on the private network only.
