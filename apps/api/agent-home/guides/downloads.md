# Downloads and scripts

- For public downloads, use `webfetch "<url>" "<output>" --type json|image|html|text|binary`.
  It follows redirects, decompresses responses, checks HTTP errors and validates the content
  before saving. Example: `webfetch "https://example.com/data.json" /tmp/data.json --type json`.
  Only parse or use the output after that command succeeds; chain dependent commands with `&&`
  or use `set -euo pipefail` in a script. Don't let a later successful command hide an earlier error.
- For custom curl requests, include `--fail --show-error --silent --location --compressed`
  and `--connect-timeout 10 --max-time 30`. Inspect the HTTP status and content type before
  treating the body as JSON, an image or a document. With Python, prefer stdlib
  `urllib.request`/`json`, or run `tools python web ...` for `requests`, `bs4` or `yaml`
  (always set a timeout and call `raise_for_status()`). A 200 response can still be a login or bot-check page.
- A 403, browser-verification page or JavaScript-only page needs the desktop browser or a
  supported integration. A 429 needs a wait or another source; don't repeatedly hit the same
  blocked endpoint. Use actual links from pages/APIs instead of inventing image or download URLs.
- Check the actual error before changing a script or installing packages: JSONDecodeError after
  a fetch often means the response wasn't JSON. Verify expected fields and file types first.
  Use `transcribe` for audio (`guide audio`). For OCR TSV output, use
  `csv.DictReader(..., delimiter="\t", quoting=csv.QUOTE_NONE)`; OCR text can contain literal quotes.
  Keep coverage checks so dropped images/rows are caught and corrected before delivery.
- Slack canvases aren't ordinary downloadable HTML files. If `slack download` fails for a
  canvas, use the canvas APIs or inspect it in the browser; don't keep retrying the download.
