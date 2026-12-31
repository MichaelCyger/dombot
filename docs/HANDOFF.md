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

Details: [mcp-tools.md](mcp-tools.md).

## Log

### 2026-12-31 — cloud

- **Changed:** MCP `portfolio_add` and `domain_delete`; this handoff doc.
- **Ref:** [PR #1](https://github.com/MichaelCyger/dombot/pull/1) on
  `cursor/mcp-manual-domain-add-6732` (MCP tools in `e5a9473`; handoff in
  `5df2b4a`).
- **Rebuilt / installed locally:** no (cloud agent).
- **Verified:** `npm run typecheck`, `npm run lint`, `npm test` passed.
  GitHub CI `test` and Worker build passed. Claude review failed: this fork
  has no Anthropic API credentials.
