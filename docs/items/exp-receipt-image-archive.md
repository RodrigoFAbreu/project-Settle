# exp-receipt-image-archive

Idea: keep every receipt image in object storage, as test data and for training

**Not to be done now.** Recorded on 2026-12-14 at the owner's request. It builds on the deployment (`ss-14`) and
overlaps `exp-gpu-receipt-reader`.

## Idea

Every receipt that is read is stored automatically (the image, and what the reader returned), in object storage
of the S3 kind that the homelab hosts (for example MinIO on `amd64-node-01`), so that:

- each receipt becomes a test case for the reader: the real receipts that failed, such as the 2026-12-13 Lidl
  photo, are the best regression tests, and today they live only on one machine;
- the reader's results can be compared over time, and improved against real photos from the real cameras;
- when a model reads the images on the GPU (`exp-gpu-receipt-reader`), the stored images and their corrected
  results are the training and evaluation data, so it can be trained to beat the current reader.

## Questions to answer first

- **Consent and privacy.** Today a receipt never leaves the device (M5.5 rule). Storing images is a change of that
  rule: opt-in, a plain-language note in the app, a way to delete one receipt or all of them, and nothing stored
  for a household that did not agree. A receipt can carry personal data (the customer's tax number, the last
  digits of a card), which has to be removed or kept out of any training set. Authentication does not exist yet,
  so the endpoint is private-network only.
- **The corrected result.** An image is only useful as a test case with the right answer next to it. The
  household's edits (the review screen, the saved bill) are the corrected result; store them with the image and
  the reader's original output.
- **Storage.** The S3-compatible service, its disk and its place in the backup standard (7 daily, 4 weekly and
  3 monthly copies, three on-site sites); images are bulky, so the retention for images may differ.
- **How the corpus is used.** An export of chosen receipts into the git-ignored local fixtures folder, never into
  Git unless a redacted copy is approved; a command to score the reader over the whole archive.
