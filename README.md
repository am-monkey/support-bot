# Support Bot (Node.js / grammY)

Node.js/TypeScript port of the aiogram support bot, built on [grammY](https://grammy.dev).
A user writes the bot in private; the bot opens a forum topic in the support group and
relays messages both ways. Supports ban/silent modes, subscription info (Supabase),
media groups, instant newsletter broadcast, throttling, and en/ru localization.

## Run locally

```bash
cd node
cp .env.example .env   # fill in real values
npm install
npm run dev            # watch mode
```

## Build & run

```bash
npm run build
npm start
```

## Docker

```bash
docker compose up --build
```

Uses Redis (sessions + user storage, schema-compatible with the Python bot:
`users` hash and `users_index_*` hashes) and Supabase (read-only subscription lookup).

## Newsletter

Admin-only. Send `/newsletter your text` or reply to a message with `/newsletter`;
the bot broadcasts it to all known users immediately (no scheduling).

## TSPU check on connection complaints

When the AI marks a message as a connection complaint (`internet_issue`), the
bot runs a TSPU check of the RU entry in the background: krugvpn-bot's
`ops/tspu-watch/tspu_watch.py --bot`, over SSH on the tspu-watch host (NL-1).
At most one check per `TSPU_CHECK_COOLDOWN_MINUTES`; the same block is posted
once per hour. On a block it posts the report to the infra topic. When moving
helps (entry or partial block, the standby passes from Russia) the post has a
button «🔀 Перенести на резерв»; after a confirm tap it starts `failover.sh` on
the host, and tspu-watch posts the result to the same topic. Anyone who can tap
buttons in that chat can start it.

Setup:

1. Make a key: `ssh-keygen -t ed25519 -N '' -f tspu_bot -C support-bot`.
2. On the host, add `tspu_bot.pub` to `/root/.ssh/authorized_keys` with the
   `from=`/`command=` options shown in the docstring of `tspu_watch.py`.
3. Set `TSPU_SSH_HOST`, `TSPU_SSH_KEY_B64` (`base64 -w0 < tspu_bot`),
   `TSPU_SSH_KNOWN_HOSTS` (`ssh-keyscan -t ed25519 <host>`) and
   `TSPU_INFRA_TOPIC_ID`. Unset `TSPU_SSH_HOST` turns the feature off.
