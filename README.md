# Slack channel for Claude Code

Send prompts to the Claude Code session on your own computer from Slack, for example from your phone. Claude answers in Slack. When it needs permission to run something, you get **Allow** and **Deny** buttons.

```
 you, in Slack ──► Slack ──► server.ts on your computer ──► Claude Code
      ▲                      (only your user ID,                  │
      │                       only one channel)                   │
      └──────────── answers and permission questions ◄────────────┘
```

Your computer opens the connection to Slack (Socket Mode), so you need no public address and no server. It is about 450 lines of TypeScript with two dependencies: the MCP SDK and Zod.

> It uses the [Claude Code channels protocol](https://code.claude.com/docs/en/channels-reference), which is a research preview and can change.

## Security

Whoever can write to this channel can control your computer through Claude Code. So the server is strict:

- **One user, one channel.** It drops every message and button press that does not come from your Slack user ID in your channel. There is no pairing step and no list to extend from a chat.
- **Off by default.** It connects to Slack only when you start it with `bin/claude-slack`, and only one session at a time can run.
- **Tokens stay outside the project,** in `~/.claude/channels/slack/.env`.
- **Permission rules still apply.** Claude asks in Slack before it runs something that your settings do not allow.

What remains: if someone takes over your Slack account, they have this access too. Use a private channel and two-factor sign-in.

## Set up

You need [Bun](https://bun.sh), Claude Code, and a Slack workspace where you can install apps.

1. Run `bun install`.
2. On [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then **From a manifest**. Paste `slack-app-manifest.yaml`.
3. Under **Basic Information → App-Level Tokens**, create a token with the scope `connections:write`. It starts with `xapp-`.
4. Under **Install App**, install it in your workspace. Copy the bot token. It starts with `xoxb-`.
5. Create a private channel and type `/invite @claude-local` in it.
6. Copy `.env.example` to `~/.claude/channels/slack/.env` and run `chmod 600` on it. Fill in the two tokens, the channel ID (channel name → **About**) and your user ID (your profile → **⋮** → **Copy member ID**).

Start a session in a project folder:

```bash
bin/claude-slack ~/code/my-project
```

Claude Code asks you once in the terminal to confirm the development channel. Slack then shows that the session is online.

## Use

- Write in the channel, or in a thread to keep the answers together.
- Answer a permission question with a button, or type `yes abcde` or `no abcde` with the code from the question.
- The session runs while the terminal is open and the computer is awake. On a Mac, the launcher prevents idle sleep. A closed lid still stops it.

## Development

```bash
bun test
```

The tests start the real server against a fake Slack and a client that plays the role of Claude Code. They check that strangers, other channels and repeated messages are dropped, and that a stranger cannot answer a permission question.

## License

[MIT](LICENSE). This is an independent project, not a product of Anthropic or Slack.
