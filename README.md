# Server Console

A responsive server inventory dashboard with a GraphQL API served by Node.js and Express. Add, edit, remove, search, and filter server records, review recent changes, and monitor the dashboard host's CPU, memory, and uptime.

## Run locally

Requires Node.js 22 or later and npm. From the extracted `server-console` directory:

```sh
npm ci
npm start
```

Open http://127.0.0.1:3000. The inventory starts empty. To seed four example records on the first run, launch with `SEED_DEMO=1 npm start` on macOS/Linux, or run `$env:SEED_DEMO = '1'; npm start` in PowerShell.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `BIND_HOST` | `127.0.0.1` | Interface to listen on |
| `ADMIN_TOKEN` | Unset | Optional bearer token on loopback, required when binding to other interfaces |
| `DATA_DIR` | `data` next to server.js | Directory containing the persistent state |
| `SEED_DEMO` | Unset | Set to `1` to seed a new state file |

Inventory changes and the last 100 activity entries are written to `state.json`. Run one app process per data directory. Back up that file to preserve the inventory and change history.

Set a strong `ADMIN_TOKEN` and use an HTTPS reverse proxy for network access. Enter the token through **API access** in the dashboard. The browser holds it in memory until you refresh or close the page.

## GraphQL

Send JSON POST requests to `/graphql`. With token authentication enabled, include `Authorization: Bearer YOUR_TOKEN`.

```sh
curl http://127.0.0.1:3000/graphql \
  -H 'Content-Type: application/json' \
  --data '{"query":"{ servers { id name address environment status } hostMetrics { cpu memory uptimeSeconds } }"}'
```

Queries include `servers`, `activity`, and `hostMetrics`. Mutations include `addServer`, `updateServer`, and `removeServer`. See `schema.graphql` for inputs and return fields.

Server addresses are inventory fields. Operators set each server's status manually. The dashboard samples CPU usage once a second and refreshes the local machine's metrics every five seconds. Remote monitoring and remote start, stop, or restart controls are outside this project.
