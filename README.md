# Better Remote Commander (BRC)

English | [简体中文](README_zh.md)

BRC lets you operate your computer directly from an AI chat window. Connect a chat client that supports remote MCP, then use it to manage files, run terminal commands, and check system status. For example, connect Gemini to BRC and ask it to organize a folder or run a command.

BRC derives from [shahidx0x/better-remote-commander](https://github.com/shahidx0x/better-remote-commander) and supports Windows, Linux, and macOS.

## What it does

- Read, write, search, and organize files and folders on your computer.
- Run terminal commands and manage running processes.
- Check system information and service status.
- Authorize access through your chat client while you control the public entry point and local permissions.

## How it works

BRC runs three services on your computer. Relay handles accounts, OAuth authorization, and device pairing. Traefik receives requests forwarded by the public entry point. Agent performs the local operations.

You provide the public HTTPS entry point, such as Tailscale Funnel or Cloudflare Tunnel. The entry point forwards HTTPS and WebSocket traffic to `http://127.0.0.1:13001` on this computer. BRC does not create or manage public tunnels, and the Agent does not listen on a public port.

## Requirements

- Windows 10/11 x64, Linux x64/arm64, or macOS x64/Apple Silicon.
- Node.js 22.15.0 or newer, with pnpm or npm.
- A public HTTPS entry point that you control.
- Network access to GitHub during setup to download Traefik and check its checksum.

## Quick Start

### Install BRC

Install the package globally with pnpm:

```sh
pnpm add -g @inoceanlee/brc
```

Or use npm:

```sh
npm install -g @inoceanlee/brc
```

### Initialize

```sh
brc setup
```

Choose an administrator name (default: `admin`) and a password of at least 8 characters. Setup creates the local configuration and downloads Traefik.

### Configure the public URL

Prepare your public entry point, then tell BRC its address:

```sh
brc config set services.publicUrl https://your-domain.example
```

Provide the HTTPS origin only. Do not append `/mcp`.

### Start and pair the device

```sh
brc start
```

On first start, the terminal shows the device verification page and pairing code. Open the page, approve the pairing, then run `brc status` to check the Agent is online.

### Connect your AI chat client

Add the remote MCP server `https://your-domain.example/mcp` in your chat client, then complete OAuth authorization when prompted.

## Common Commands

| Command | Purpose |
| --- | --- |
| `brc help` | Show all commands and help |
| `brc start` | Start the services |
| `brc stop` | Stop the services |
| `brc restart` | Restart the services |
| `brc status` | Show service status |
| `brc logs [relay\|agent\|traefik\|cli]` | Show component logs |
| `brc config show` | Show the current configuration |
| `brc config set <key> <value>` | Change and save a setting |
| `brc config path` | Show the configuration file path |
| `brc update traefik` | Check for and install a Traefik update |
| `brc clean` | Delete expired temporary files, logs, and old data |
| `brc uninstall --confirm <data-root>` | Stop services, delete BRC data, and uninstall the package |

Run `brc help` to see other commands such as `brc version`, `brc completion`, and `brc diagnose`.

## Update BRC

```sh
pnpm up -g @inoceanlee/brc --latest
# or
npm update -g @inoceanlee/brc
```

## Configuration and Data

BRC stores configuration and data in these locations by default:

- Windows: `%LOCALAPPDATA%\BRC\`
- Linux: `$XDG_DATA_HOME/brc` or `~/.local/share/brc`
- macOS: `~/Library/Application Support/brc`

Set `BRC_DATA_ROOT` to use another data root. The configuration file is `config/brc.yaml` under the data root, and `brc config path` prints its exact path. Service logs live in `logs/`, and diagnostic data lives in `data/brc-diagnostics.sqlite`. Logs and diagnostic data expire after 7 days by default, and logs have a 50 MiB total limit. BRC deletes expired data automatically.

## Troubleshooting

- **Agent awaits pairing:** Run `brc start` to show the verification page and pairing code again. Approve the pairing, then run `brc status` to check the Agent is online.
- **Chat client cannot connect:** Run `brc status` to check the services, then check that your public entry point forwards to `http://127.0.0.1:13001` and supports WebSocket. The MCP URL must be `https://your-domain.example/mcp`.
- **`/mcp` returns HTTP 401:** An unauthenticated request receives 401 as expected. Complete OAuth authorization in your chat client. Do not disable Relay authentication.
- **Services fail to start:** Check `brc logs relay`, `brc logs traefik`, and `brc logs agent`. See [SECURITY.md](SECURITY.md) for trust boundaries.

## Uninstall

**Keep configuration and data:** Stop the services, then uninstall the package with the package manager used for installation.

pnpm:

```sh
brc stop
pnpm remove -g @inoceanlee/brc
```

npm:

```sh
brc stop
npm uninstall -g @inoceanlee/brc
```

**Delete BRC completely:** This stops the services and permanently deletes the configuration, databases, logs, diagnostic data, and temporary files under the data root. It then deletes the global package. Run `brc uninstall --preview` first to see what will be deleted.

```sh
brc uninstall --confirm <data-root>
```

Set `<data-root>` to the data root listed above, or to the path in `BRC_DATA_ROOT`. On Windows, the package uninstall completes after the BRC command exits. If the uninstall fails, check the report path printed by BRC or uninstall the package with the package manager you used to install it. If BRC cannot identify the installation manager, it stops before deleting any data.

## License and Security

See [SECURITY.md](SECURITY.md) for security guidelines, [LICENSE](LICENSE) for the open-source license, [NOTICE](NOTICE) for third-party attributions, and [docs/architecture.md](docs/architecture.md) for the technical architecture.
