# Install tracking — what Wicked Clips does and does not do

## Shipped: public download counts (no tracking of people)

Settings → Updates shows installer download counts read from the public
GitHub Releases API for `Tone730/WickedKlipz`:

- Total installer downloads across all releases, latest-version downloads,
  and a per-version list. Only the `*Setup*.exe` asset counts — `latest.yml`
  and `.blockmap` are updater plumbing and are excluded.
- No account, no token, no telemetry. The app sends nothing about the user
  or their PC; it only reads a public number GitHub already publishes.
- Counts are cached for 10 minutes and manual refresh is throttled, to stay
  well inside GitHub's unauthenticated rate limit.
- Honest label in the UI: **downloads ≈ installs**. Updates and
  re-downloads count too, and one person can download more than once. It is
  a rough popularity number, never a count of people or active users.

## Not shipped: unique installs (design only, needs John's approval)

A true "how many PCs have it installed" number would require the app to
phone home. That is **not** in the app and will not be added silently.

If John ever wants it, the only acceptable shape is:

- An explicit opt-in toggle in Settings, **OFF by default**, plain label
  like "Share anonymous install count".
- When (and only when) on: one tiny ping per launch containing a random
  install ID generated locally (no name, no IP stored, no hardware IDs, no
  usage data), app version, and nothing else.
- A backend John owns and approves first (hosting, retention, deletion),
  with the endpoint and payload documented here before any code ships.
- Turning the toggle off stops pings immediately and deletes the local ID.

Until John approves a backend, download counts above are the whole tracker.
