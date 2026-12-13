# receipt-read-followups

Receipt reading follow-ups

Small gaps left by the 2026-12-13 reading fix (`fix: read item lines with lost separators, column order and show-through noise`):

- **The date's last digit.** OCR can drop it (`2026-12-1` for `2026-12-13`); the parser reads a date that
  is wrong without a warning. Consider flagging a date whose day has one digit at the end of its line, or
  taking the date from the fiscal QR code when it is read.
- **A weighed line's detail under its item.** `BIFE DE FRANGO` followed by `0,598 kg × 6,99 EUR/kg` keeps
  quantity 1 and the right total; the detail line is not attached to the item.
- **Noise that looks like a word.** Show-through text read as an ordinary-looking uppercase word stays in
  the name (the row is not flagged).
