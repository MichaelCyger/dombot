# Handoff

Shared state for the owner's local Claude Code (Mac) and remote assistants.
Read this before working. After you finish, append a Log entry (newest first).

## Repos and paths

- Fork: [MichaelCyger/dombot](https://github.com/MichaelCyger/dombot)
- Upstream: [aoxborrow/dombot](https://github.com/aoxborrow/dombot)
- Working branch: `manual-archive` (PRs land here, not `main`)
- Local checkout: `~/Library/CloudStorage/Dropbox/Websites/Domains`
- Installed app: `~/Applications/DomBot.app`
- App data (Electron `userData`): `~/Library/Application Support/DomBot`

## Rebuild and install (macOS)

Use Node 22 from `~/.local/node22` (`package.json` wants `>=22.13.0`).

`npm run package` writes `out/DomBot-darwin-<arch>/DomBot.app` (`arm64` or
`x64`). Forge ad-hoc signs that bundle when Apple credentials are unset.

1. Quit DomBot.
2. Back up app data:
   ```bash
   mkdir -p ~/Library/CloudStorage/Dropbox/Websites/DomBot\ Backup
   rsync -a ~/Library/Application\ Support/DomBot/ \
     ~/Library/CloudStorage/Dropbox/Websites/DomBot\ Backup/
   ```
3. Keep the current install:
   ```bash
   rm -rf ~/Applications/DomBot-previous.app
   mv ~/Applications/DomBot.app ~/Applications/DomBot-previous.app
   ```
4. Build and install:
   ```bash
   export PATH=~/.local/node22/bin:$PATH
   cd ~/Library/CloudStorage/Dropbox/Websites/Domains
   git checkout manual-archive && git pull
   npm ci
   npm run package
   ARCH=$(uname -m); [ "$ARCH" = "x86_64" ] && ARCH=x64
   cp -R "out/DomBot-darwin-${ARCH}/DomBot.app" ~/Applications/DomBot.app
   open ~/Applications/DomBot.app
   ```

## Verify

- The app launches and the Domains table loads.
- MCP tool list includes `portfolio_add` and `domain_delete`. With the app
  running (the stdio shim talks to it):

  ```bash
  printf '%s\n' \
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"handoff","version":"0"}}}' \
    '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
    '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
    | ~/Applications/DomBot.app/Contents/MacOS/DomBot --mcp-stdio
  ```

  Expect `portfolio_add` and `domain_delete` in the `tools/list` result.
  HTTP MCP is `http://127.0.0.1:4123/mcp`.

## MCP tools added on this fork

Beyond upstream:

- **`portfolio_add`** — add one or more names as imported domains (same path
  as Import domains). Re-adding a name already in the portfolio is a no-op.
- **`domain_delete`** — Delete for imported and Archive names only (names no
  connected account holds).
- **`portfolio_lookup`** — refresh public registration data for imported
  names (`domains?`, `refresh?`). RDAP first; WHOIS when the TLD has no
  RDAP server, or when RDAP fails without a definite answer.
  `portfolio_query` and `domain_get` show the looked-up registrar,
  nameservers, dates, status, lock, and DNSSEC with
  `registrationSource: lookup`, `lookupMethod` (`rdap` or `whois`), and
  `inAccount: false`.

Details: [mcp-tools.md](mcp-tools.md).

## Log

### 2026-12-31 — Grok Bot (remote check after PR #3)

- **Changed:** nothing in the code. This entry only records the check.
- **Verified:** through its own `dombot-stdio` connection (79 tools),
  `portfolio_query` shows blank.vc with `lookupMethod: whois`, registrar
  GrepApps Roy Inc., launch1/launch2.spaceship.net, expiring 2027-11-07, and no
  lookupError. All 7 imported names now have lookup data. PR #3 is done.

### 2026-12-31 — local Claude (PR #3)

- **Changed:** merged PR #3 into `manual-archive`; no code changes.
- **Ref:** merge commit `a26c7edaa05946f9cb6ad93b63adac000a12bb0a`. `test` and
  `Worker build (dry run)` passed before the merge. `Claude review` failed and
  was ignored as instructed.
- **Rebuilt / installed / relaunched locally:** yes / yes / yes (x64, Node
  22.23.4). The previous install is `~/Applications/DomBot-previous.app`.
- **Backup:**
  `~/Library/CloudStorage/Dropbox/Websites/DomBot Backup/appdata-20261231-160151`
  (matched the live app data when it was taken).
- **Verified:** `npm ci`, typecheck, `npm test` (1832 passed, 1 skipped) and
  `npm run package` passed. `--mcp-stdio` lists 79 tools, including
  `portfolio_lookup`, `portfolio_add` and `domain_delete`.
  `portfolio_lookup` looked up both names with no errors and none skipped, and
  `portfolio_query` then showed the same data for each, with
  `registrationSource: lookup`, `lookupError: null` and `inAccount: false`:

  | Name | lookupMethod | Registrar | Nameservers | Expires | Status |
  | --- | --- | --- | --- | --- | --- |
  | blank.vc | whois | GrepApps Roy Inc. | launch1/launch2.spaceship.net | 2027-11-07 | ok |
  | groundswell.app | rdap | GrepApps Technology Inc. | ns1/ns2.afternic.com | 2027-12-17 | active |

  This closes the blank.vc gap from the check after PR #2.
- **Failures:** none. MCP did not start until about 27 minutes after launch
  (16:03 to 16:30). macOS's SecurityAgent was running, so the app was most
  likely waiting on the "DomBot Safe Storage" Keychain prompt. It started with
  no other change.
- **Not verified:** nobody looked at the Domains table in the app window in
  this pass. The rows were only read through MCP.
- **Notes for next time:** the Grok Bot `--mcp-stdio` helper was left running
  and dates from before this rebuild. Grok Bot may need to reconnect to
  `dombot-stdio`.

### 2026-12-31 — cloud

- **Changed:** imported-name lookups fall back to WHOIS when IANA lists no
  RDAP server for the TLD, or when RDAP fails without a definite answer.
  Port-43 client lives in the Electron main process (`node:net`) and the
  Worker (`cloudflare:sockets`). TLD servers come from `whois.iana.org` and
  are cached in `whois-servers`. A thin registry answer follows
  `Registrar WHOIS Server`. `registrationSource` stays `lookup`;
  `lookupMethod` is `rdap` or `whois`. A clear WHOIS no-match marks the name
  unregistered. Rate limits and garbage stay unknown. A failed lookup still
  keeps previous good data and records `lookupError`.
- **Ref:** `61fcdaa` on `cursor/whois-fallback-lookup-6732`.
- **Rebuilt / installed locally:** no (cloud agent).
- **Verified:** `npm run typecheck`, `npm run lint`, `npm test` (1832
  passed, 1 skipped), security regression tests, and the Worker dry-run
  bundle. Live WHOIS was not called.
- **Local rebuild needs:** quit DomBot, pull `manual-archive` after merge,
  `npm ci`, `npm run package`, reinstall. Then `portfolio_lookup` on
  `blank.vc` should fill from WHOIS (`lookupMethod: whois`).

### 2026-12-31 — Grok Bot (remote check after PR #2)

- **Changed:** nothing in the code. This entry only records the check.
- **Verified:** after reconnecting, `dombot-stdio` lists 79 tools, including
  `portfolio_lookup`. `portfolio_query source:imported` returned 7 names. RDAP
  data filled in for 6 of them: groundswell.app (GrepApps, afternic),
  bainbridge.pro (Edomains), hike.app, incognito.id, brbmy.com, and
  bainbridgeyachtclub.com.
- **Gap:** blank.vc shows `lookupError: No RDAP server for .vc`. A WHOIS
  fallback would cover it, if that's wanted.

### 2026-12-31 — local Claude (PR #2)

- **Changed:** merged PR #2 into `manual-archive`; no code changes.
- **Ref:** merge commit `69b1237ce0f717a5fe371e30352063fa2dc99009`.
- **Rebuilt / installed / relaunched locally:** yes / yes / yes (x64, Node
  22.23.4). The previous install is `~/Applications/DomBot-previous.app`.
- **Backup:**
  `~/Library/CloudStorage/Dropbox/Websites/DomBot Backup/appdata-20261231-152218`
  (matched the live app data when it was taken).
- **Verified:** `npm ci`, typecheck, `npm test` (1825 passed, 1 skipped) and
  `npm run package` passed. `--mcp-stdio` lists 79 tools, including
  `portfolio_lookup`, `portfolio_add` and `domain_delete`.
  `portfolio_lookup` looked up both names with no errors and none skipped, and
  `portfolio_query` then showed the same data for each, with
  `registrationSource: lookup` and `inAccount: false`:

  | Name | Registrar | Nameservers | Expires | Status |
  | --- | --- | --- | --- | --- |
  | groundswell.app | GrepApps Technology Inc. | ns1/ns2.afternic.com | 2027-12-17 | active |
  | bainbridge.pro | Edomains LLC | ns1/ns2.park-my-domain.net | 2027-12-30 | add period |

- **Failures along the way (resolved):** the first `open` after installing did
  not start the app. A `--mcp-stdio` helper started by Grok Bot was still
  running, and macOS appears to have counted it as DomBot already open.
  `open -n ~/Applications/DomBot.app` started it, and MCP was up 18 seconds
  later.
- **Not verified:** the app window is open, but nobody looked at the Domains
  table in this pass. The rows were only read through MCP.
- **Notes for next time:**
  - If a `--mcp-stdio` helper is running, launch with `open -n`.
  - The Grok Bot helper was left running and dates from before this rebuild.
    Grok Bot may need to reconnect to `dombot-stdio` to see
    `portfolio_lookup`.

### 2026-12-31 — cloud

- **Changed:** imported names now get public RDAP data (IANA bootstrap,
  registrar RDAP when the registry answer is thin). Lookups run after
  import without blocking the add, and on `portfolio_sync`. New tool
  `portfolio_lookup`. No WHOIS client in the app, so ccTLDs with no RDAP
  stay unknown.
- **Ref:** `7049872` on `cursor/imported-rdap-lookup-6732`.
- **Rebuilt / installed locally:** no (cloud agent).
- **Verified:** `npm run typecheck`, `npm run lint`, `npm test` (1825
  passed, 1 skipped). Live RDAP was not called.

### 2026-12-31 — Grok Bot (remote check)

- **Changed:** nothing in the code. This entry only records the check.
- **Verified:** my `dombot-stdio` connection lists 78 tools, including
  `portfolio_add` and `domain_delete`, and both local Claude entries below are on
  `manual-archive` (commits 8589944 and baead2f). PR #1 is done end to end.

### 2026-12-31 — local Claude (live MCP test)

- **Changed:** nothing in the code. Called `portfolio_add` and `domain_delete`
  on the installed app with one throwaway name.
- **Ref:** app built from `985489797fa5b85b25835bbaf038fcaccd4527e3`.
- **Rebuilt / installed locally:** no (same install as the entry below).
- **Verified:**
  - `portfolio_add` stored the name with its note, purchase, renewal price and
    asking price. An invalid entry in the same call was listed in `errors`.
    Adding the name again put it in `alreadyPresent`, with no duplicate.
  - `domain_delete` removed the name. A second delete was refused because the
    name was no longer in the portfolio.
  - Portfolio rows matched before and after. The only data file that changed
    was `meta.json` (its revision counter).
- **Not tested live:** deleting a name a connected account holds, and adding a
  name with a folder.

### 2026-12-31 — local Claude

- **Changed:** merged PR #1 into `manual-archive`; no code changes.
- **Ref:** merge commit `985489797fa5b85b25835bbaf038fcaccd4527e3`.
- **Rebuilt / installed / relaunched locally:** yes / yes / yes (x64, Node
  22.23.4). The previous install is `~/Applications/DomBot-previous.app`.
- **Backup:**
  `~/Library/CloudStorage/Dropbox/Websites/DomBot Backup/appdata-20261231-144938`
  (matched the live app data when it was taken).
- **Verified:** `npm ci`, typecheck, `npm test` (1821 passed, 1 skipped) and
  `npm run package` passed. The app is running and the Domains table loads.
  `--mcp-stdio` lists 78 tools, including `portfolio_add` and `domain_delete`.
  Neither tool was called in this pass; see the live test above.
- **Failures along the way (resolved):** the first MCP check returned no
  tools. The rebuilt app was waiting on a macOS Keychain prompt for "DomBot
  Safe Storage" and doesn't start MCP until that is approved. The check passed
  once startup finished.
- **Notes for next time:**
  - Expect that Keychain prompt after a rebuild. Someone has to be at the Mac.
  - `tell application … to quit` can reach a `--mcp-stdio` helper instead of
    the app. Confirm the main process has exited before backing up.
  - `codesign --verify --strict` fails on a bundle built inside Dropbox because
    of Finder metadata. `codesign --verify --deep` passes.

### 2026-12-31 — cloud

- **Changed:** MCP `portfolio_add` and `domain_delete`; this handoff doc.
- **Ref:** [PR #1](https://github.com/MichaelCyger/dombot/pull/1) on
  `cursor/mcp-manual-domain-add-6732` (MCP tools in `e5a9473`; handoff in
  `5df2b4a`).
- **Rebuilt / installed locally:** no (cloud agent).
- **Verified:** `npm run typecheck`, `npm run lint`, `npm test` passed.
  GitHub CI `test` and Worker build passed. Claude review failed: this fork
  has no Anthropic API credentials.
