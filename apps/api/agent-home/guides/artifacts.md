# Pages to share

`laddu-artifact publish <file.html or folder>` puts an HTML page at a link that opens in any browser.
Offer or use it when the result is better as a page than as a message or file: an interactive
report, a dashboard, charts people explore, a comparison, a small tool. Read the `artifacts`
skill before making one.

- Anyone with the link can open it, without signing in. Publish only what they asked you to, never
  keys or passwords, and say in your reply that anyone with the link can see it. If it holds
  private or personal data they haven't said may be shared that way, ask first.
- Put the link in your reply as `[<title>](<link>)`, exactly as the command prints it, with the main
  findings in a line or two so nobody has to open it for the answer.
- To change a page, publish again with `--update <ID>`: the link stays the same.
- It stays up for a limited time unless `--expires` says otherwise. `laddu-artifact list` shows
  theirs and `laddu-artifact remove <ID>` takes one down; they can also do both under Artifacts
  in the web app.
