[Русский](README.md) · [**English**](README.en.md)

<p align="center"><img src="public/img/nexus-logo-512.png" alt="Nexus Panel" width="132"></p>

# Nexus Panel

Unified control for 3x-ui and Remnawave nodes: clients, subscriptions, quotas, traffic, routing, Telegram and backups.

## Installation

```sh
curl -fsSL https://raw.githubusercontent.com/dagmagnat/Nexus-Panel/main/bootstrap.sh -o /tmp/nexus-bootstrap.sh && sudo bash /tmp/nexus-bootstrap.sh
```

Run on your own server/router with the required privileges. Review the downloaded script before running it.

## Main commands

```sh
agg
agg update
agg settings export /root/nexus-settings.nxsettings
agg clients export /root/nexus-clients.json
```

## Operation and limits

Requires a Linux VPS, installer dependencies and access to managed panels. Settings and client exports are separate operations, not a full server backup. Back up before updates. Subscription URLs and archives can contain secrets.

Use the detailed project guide for removal/recovery; no unverified generic uninstall command is provided here.

[Detailed guide (Russian)](GUIDE.ru.md) · [Releases](https://github.com/dagmagnat/Nexus-Panel/releases)
