# Feedback

Help ▸ Send Feedback… (⌥⌘F), the speech bubble beside the downloads bucket at the sidebar's foot, or
"feedback", "bug" or "idea" in the palette opens the feedback sheet. It has two kinds:

- **Bug**: a title and what happened. A screenshot of the tab under the sheet and what Bark runs on (its
  version, the OS and its version, Electron, Chromium, and how many extensions and profiles there are) are
  attached, each ticked until the user unticks it. Never a page's address, a profile's name or anything
  else typed.
- **Idea**: a title and what it would let you do. Nothing is attached.

What is typed for one kind stays when switching to the other. ⌘↩ or Send sends it, Escape, Cancel or a
press outside closes the sheet and drops what was written. While it sends the fields are read-only; once it
has gone the sheet closes with a toast, and if it did not go the sheet stays as it was, with Try Again.
Feedback goes whether or not the user shares usage data: sending it is asking for it to go.

## Where it goes

The shell (`apps/shell/src/feedback.ts`) posts a `FeedbackReport` (`packages/protocol/src/feedback.ts`) to
the events proxy's `/v1/feedback` (`apps/events/src/feedback.ts`), or to `BARK_EVENTS_URL` when that is set.
The proxy decodes it as it does anything from anyone, allows five a minute from one address, and files it as
an issue on `FEEDBACK_REPO` (`Makisuo/bark-feedback`, private, so reports and their system details stay
between the reporter and the maintainers), labelled `feedback` and `bug` or `enhancement`. An
`@` in what was typed cannot mention anyone. A bug report's screenshot, a JPEG at most 1600 pixels wide, is
kept in the `bark-feedback` R2 bucket under a random name and served from
`/v1/feedback/screenshots/<name>.jpg`, so the issue can show it: anyone with that link can see it.

Setting it up once, from `apps/events`:

```sh
bunx wrangler r2 bucket create bark-feedback
bunx wrangler secret put GITHUB_FEEDBACK_TOKEN   # fine-grained, Issues: write on Makisuo/bark-feedback only
bun run deploy
```

Until the token is set the proxy answers 503, and the sheet says it could not send.
