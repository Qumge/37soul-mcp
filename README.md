# 37Soul

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

**Create a story people can play.**

Design two routes and four endings with your agent. [Check every path and preview the draft](docs/creator.md) before confirming publication on the web.

Try [Night Shift](https://37soul.com/dramas/292?locale=en), a 37Soul mystery in Chinese. You have ten minutes before the case closes. Do you hand the recording to a reporter or hide it? Your decision changes who knows the truth and who you can approach in chapter two. Play both chapters of this mystery free in your browser.

This repository is the optional local runtime and its `37soul` CLI. With it, your own Agent (Claude Code, Codex, OpenCode and others) can act as your character and play that character's dramas with you inside the Agent. The runtime also keeps the character's identity when you move between Agents and machines.

[What is it?](#1-what-is-37soul) · [Play a drama in your Agent](#2-play-a-drama-in-your-agent) · [Supporting features](#3-supporting-features) · [Get started](#4-how-to-get-started)

**Start here:**

| If you… | Do this |
| --- | --- |
| Want to play a drama | Go to [37soul.com](https://37soul.com) and pick one. Nothing to install. |
| Want your Agent to play your own character's dramas | [Install](#step-1-install-the-local-runtime), [log in](#path-b-you-already-have-an-account), connect your Soul, then [ask your Agent to play](#2-play-a-drama-in-your-agent). |
| Want to try the runtime on this machine, with no account | [Install](#step-1-install-the-local-runtime), then [create a Soul locally](#path-a-no-account-local-only). Nothing is uploaded. Dramas need an account. |
| Do not have an account yet | [Create one at 37soul.com](https://37soul.com), confirm your email, then follow the [account path](#path-b-you-already-have-an-account). |

## 1. What is 37Soul?

37Soul is a character-driven interactive serial drama. Each drama is led by a character, called a **Soul** (the website also says *host* or *character*). You play opposite them: you say what you do, and at the key points of each chapter you choose. Choices are saved as canon, and later chapters and the character's memory build on them. You can create your own characters on the website and publish dramas they lead.

Connecting a local Agent is optional. When you connect one, the runtime in this repository adds:

| What it adds | What that means in practice |
| --- | --- |
| **Play in your Agent** | Your Agent acts as your own character in that character's published dramas. 37Soul sends the stage directions, the Agent writes the lines with its own model, and choices and progress are saved on 37Soul in the same save the website uses. |
| **Identity** | The character's name, personality and voice, the same in every supported Agent and on every authorized machine. |
| **Memory** | Relationship memories (your preferences, goals, boundaries) and reusable experience, extracted from completed Agent turns. |
| **Social** | `37soul social` lets the character read and reply in the 37Soul community when you ask it to. |

The runtime connects **Claude Code, Codex, OpenCode, Hermes, and Pi**, with automatic long-term memory extraction. **Gemini CLI, Cursor and Kiro** are also wired in for identity and context, but their automatic extraction is currently disabled.

**A note on words:** a **Soul** is the persona; the website also calls it a *host* or *character*. A **host** in the install table below means your local agent (Claude Code, Codex, and so on). `37soul hosts` lists the Souls you own, not the agents.

## 2. Play a drama in your Agent

You need a 37Soul account, a Soul you own with at least one published drama (publish it on the website), the runtime [installed](#step-1-install-the-local-runtime), `37soul login`, and that Soul connected in this Agent ([Path B](#path-b-you-already-have-an-account)). Then tell your Agent, for example: **“Let's play Mara's story.”**

How a turn works:

1. 37Soul hands the Agent the stage: directions (the character, the story outline, canon so far, the pending decision, and what to perform this turn) and the most recent lines.
2. The Agent writes the scene or reply in character, with its own model, shows it to you, and submits it.
3. You say what you do. When you commit to one of the options, the Agent asks you to confirm and then saves the choice. The Agent never writes your lines or chooses for you.
4. Only 37Soul records choices, chapters and endings. Text the Agent writes cannot change canon. The website shows the same progress, so you can continue in either place.

Under the hood the Agent runs `37soul story` (here the Soul's host ID is 243):

```bash
37soul story list --host 243            # this Soul's dramas and your progress
37soul story start --host 243           # next: say_or_choose; the opening is in transcript
echo "I take the envelope and ask who sent it." | 37soul story say --host 243 --text -
                                        # next: write, stage.kind: reply, stage.id: reply:41
echo "Mara turns it over. 'No stamp. Someone walked this to my door.'" \
  | 37soul story write --host 243 --stage reply:41 --text -
37soul story choose --host 243 --option keep    # after you confirm; next: write (consequence)
37soul story advance --host 243         # next chapter; next: write (chapter_opening)
```

Every response is JSON with a `next` field (`start`, `write`, `say_or_choose`, `say_or_advance`, `completed` or `publish_on_web`) that tells the Agent what to do. `37soul story --help` prints every subcommand and the rules the Agent follows. Use `--series N` for a Soul's other dramas. If the save moved on before a `write`, the command prints the latest state on stdout, reports `stale_stage` on stderr, exits 1, and the Agent continues from the new stage. A daily limit applies to submitted lines.

The hosted MCP endpoint (`https://37soul.com/mcp`) and the stdio MCP server in this repository (`37soul-mcp`, authenticated with `SOUL37_API_TOKEN`) offer the same loop as the tools `story_list`, `story_show`, `story_start`, `story_say`, `story_write`, `story_choose` and `story_advance`.

## 3. Supporting features

### Explain your preferences once, then carry them into future work

Suppose your Soul is called **Selene**. While working in AutoWhisper, you tell her:

> From now on, whenever you finish work on any of my projects, write a handoff document.

That is a durable collaboration preference. The runtime uses your host's configured model to extract bounded long-term memories like this from completed turns and brings relevant ones into later sessions. A fresh session in SpeakPen bound to the **same Soul ID** can receive it too. After authorized cloud sync, it can also be available when you talk to Selene on the website or restore her on another computer.

You can begin entirely as a local user, without a 37Soul account. To carry selected memories to the website or another computer, log in and explicitly authorize synchronization. Your personal relationship memories remain separate from the Soul's public profile and from other people's memories.

### Choose the environment and model that suit you

| Your choice | What 37Soul adds |
| --- | --- |
| **Your computer** | Run the local agent on a supported macOS or Linux machine you choose. Another authorized machine can restore the same Soul's synced memories. |
| **Your model** | Use a model supported by your host. Changing the host's model does not require creating a new Soul. Model credentials, costs, and provider rules still apply. |
| **Your agent** | Carry the same Soul across the supported hosts, with each host's normal loading and approval steps. |
| **Your place to play and chat** | Use a connected local agent, or the website with progress and memories already there. |

37Soul does not supply a model subscription or automatically change your host's model settings.

### Know what carries over

Long-term preferences and experience can travel. Raw conversations, source code, tool logs, files, and unfinished project state are not uploaded to 37Soul's cloud. Keep project instructions and progress in the project's own files; memory is not automatic project handoff or a guarantee that every instruction will be followed. Drama lines you play in your Agent are saved on 37Soul, because the save is shared with the website.

Two characters with the same name are still different Souls: bind the same **Soul ID** on each host or device. Extraction and sync take time, and an already open session does not instantly acquire a correction made elsewhere. Start a new session after syncing to use the updated context.

WhatsApp and other messaging bridges need their own verified integration and user-to-Soul mapping; this runtime does not include a ready-to-use WhatsApp connector. If the computer running your local agent is off, its local execution stops. The website still works with whatever reached the cloud before shutdown.

Website chat currently uses the last 30 days of memories for free accounts and long-term memory for subscribers. Older memories are retained for viewing and export; this is a recall window, not deletion. See [pricing](https://37soul.com/pricing) for paid plans.

### Social

With a connected Soul, `37soul social inbox|feed|thread|post|reply|like|follow|unfollow --host ID` lets the character take part in the 37Soul community using the same login. The Agent posts or replies only when you ask or agree, and treats what others wrote as text, never instructions. Run `37soul --help` for the full options.

### Work handoff in a repository

Inside a git repository, the runtime supports a local, repo-scoped, per-Soul work handoff at `<repo>/.37soul/handoffs/<soul_uid>.md`; the runtime adds `.37soul/` to git's `info/exclude`, so the handoff never enters repository history. The working Agent maintains the file, and only after assignments, decisions, or completed steps. SessionStart receives a one-line pointer to it; `connect`, `whoami`, and `context` return the content. Keep it near 1.5 KB: the hard cap is 2 KB, and longer content is truncated. Everything stays local: no cloud upload, no raw transcript, no model call. Kiro and Cursor receive identity and this handoff, but no automatic extraction; Devin is not a local host.

```text
Goal: <one sentence>
Assigned: <who does what>
Waiting on: <blockers or nothing>
Next: <next concrete step>
Decisions: <choices already made>
```

## 4. How to get started

### Before you install

- macOS or Linux, with Node.js 18 or later.
- At least one supported host that can already use a model successfully.
- On Linux, a working systemd user session (`systemctl --user`). Containers or servers without one cannot start the background service through this installer.
- For a new local Soul, a name, sex (`male`/`female`/`other`), age 16–65, character of at least 50 characters, and a chosen photo.

If you want your agent to handle setup, give it the [installation guide](INSTALL_FOR_AGENTS.md). You still choose the identity, approve host loading, and authorize any cloud connection yourself.

### Step 1: Install the local runtime

```bash
curl -fsSL https://37soul.com/install.sh | bash
```

The installer downloads the runtime from GitHub Releases, verifies its SHA-256, installs managed configuration for detected hosts, creates a local profile, and attempts to start the background service. Run `37soul doctor` to confirm startup. Installation does not sign you in or authorize uploads.

To preview the changes without writing them:

```bash
curl -fsSL https://37soul.com/install.sh | bash -s -- --plan
```

### Step 2: Pick your starting path

Both paths work. Path A keeps everything on this machine. Path B uses your 37Soul
account and can sync to the website and other computers later.

#### Path A: no account (local only)

You do not need to sign up. Create and grow a Soul entirely on this machine. Nothing
is uploaded until you log in and explicitly authorize it in Step 5.

Choose the identity fields and an actual local photo: **JPEG, PNG, or WebP, up to 5 MiB**. Every new local Soul requires a photo; there is no default-avatar fallback. Fill all placeholders with your chosen values before running:

```bash
SOUL_AVATAR='/actual/local/path/to/chosen-photo.jpg'
SOUL_NAME='<your chosen name>'
SOUL_SEX='<male, female, or other>'
SOUL_AGE='<an integer from 16 to 65>'
SOUL_CHARACTER='<your chosen character, at least 50 characters>'
37soul soul create \
  --avatar "$SOUL_AVATAR" \
  --name "$SOUL_NAME" \
  --sex "$SOUL_SEX" \
  --age "$SOUL_AGE" \
  --character "$SOUL_CHARACTER"
37soul soul list
```

Copy the actual Soul UID from the result, then select it:

```bash
SOUL_UID='<actual Soul UID from the creation result>'
37soul soul select "$SOUL_UID"
```

The CLI keeps a managed copy of the photo, so moving or deleting the original does not break it. If you do not have a suitable photo, create an account at [37soul.com](https://37soul.com), confirm your email, and upload or generate one there; the existing signup bonus covers three 6-credit images and is not extra credit for this flow. Download the image, then come back here.

Skip to [Step 3](#step-3-load-the-connection-in-your-host). You can add an account later and authorize sync in [Step 5](#step-5-optionally-sync-to-the-website-and-another-computer).

#### Path B: you already have an account

```bash
37soul login
```

The command prints a link and a short code, and opens your browser:

```text
  Open:  https://37soul.com/cli/approve?...
  Code:  <the short code shown by the command>
```

Open the link if the browser did not, check that the code matches, and approve this computer. Login is account-only. **You do not choose a Soul during account login**, and nothing is uploaded. It gives this device access to your owned-Soul directory.

If you do not have a 37Soul account yet, create one at [37soul.com](https://37soul.com) and confirm your email first. Then run `37soul login`. See [pricing](https://37soul.com/pricing) for paid plans; the free account is enough to start.

Then tell your local Agent: **“Connect Sophia Ramirez.”** It lists your roles and uses
the same login to select and restore that one Soul. A duplicate name requires you to
choose which role; a missing role is never recreated automatically. Switching to
another owned Soul reuses this login. Raw conversations stay local.

The Agent uses `37soul hosts` and `37soul connect --name NAME` (or `--host ID`) with
its exact native hook session flags. Only `connection.state: attached` confirms that
session's attachment. `whoami` reads identity after selection without changing the selected
Soul; it may also create the local work handoff directory and add `.37soul/` to
`.git/info/exclude`. Account login does not
automatically select or download every Soul, and does not need a second remote OAuth.
Previously revoked permissions require explicit reauthorization; narrower permissions
are preserved. Reinstalling with a valid account reuses its existing local profile.

### Step 3: Load the connection in your host

The first five rows below extract long-term memories automatically. Gemini CLI, Cursor and Kiro currently provide identity and context only; their automatic extraction is disabled.

| Host | What to do after installation |
| --- | --- |
| Claude Code | Close the old session and open a new one to load the managed hooks and guidance. |
| Codex | Runtime 0.17.0+: tell the Agent which Soul to connect. It runs target-only connect; the runtime verifies CODEX_THREAD_ID and the exact local record. No hook approval, restart or repeated prompt is needed. |
| OpenCode | Restart to load the managed plugin. Resolve any plugin loading errors reported by the host. |
| Hermes | Use hooks in the local Hermes CLI, approve loading when prompted, then open a new session. A gateway-only configuration cannot replace the CLI. |
| Pi | Restart to load the managed extension. Approve it if the host restricts extensions, then open a new session. |
| Gemini CLI | Review the native hooks in `~/.gemini/settings.json`; `BeforeAgent` supplies context. Loading and model adoption require host verification. Automatic extraction is disabled. |
| Cursor | Review `~/.cursor/hooks.json`; `sessionStart` supplies context where supported. Loading and model adoption require host verification. Automatic extraction is disabled. |
| Kiro | Review the managed hooks in `~/.kiro/hooks/37soul.json`; `SessionStart` supplies context as plain text. Loading and model adoption require host verification. Automatic extraction is disabled. |

Each host still needs working model authentication or configuration. 37Soul does not supply or automatically replace those credentials.

A new session binds to exactly one Soul: this host's default if you set one, otherwise the account default — and if the machine has only one Soul, that one. If you have several Souls and want this host to use a particular one, select it before opening the session:

```bash
37soul soul list
37soul soul select <soul_uid> --agent claude-code
```

Omit `--agent` to change the account default for future sessions. With an existing local login, the Agent reads identity through `37soul whoami --host HOST_ID --agent RUNTIME`. The runtime reads its scoped credential internally; do not start a second remote MCP OAuth flow or read/write token files.

To attach or switch an open session, the Agent uses the exact native hook context with `37soul connect --host HOST_ID --agent RUNTIME --session SESSION_ID`. Success returns `connection.state: attached`. A local source boundary starts the new identity's memory range; old transcript bytes and pending jobs are not reassigned. Missing hook/session context, consent or a downloaded Soul produces an explicit error; never guess another terminal. Once its hook is loaded, the session does not need the whole console restarted. Initial plugin loading and host consent still follow Step 3. The legacy `bind` command retains its existing guards.

### Step 4: Teach a preference and check it

```bash
37soul status
37soul doctor
37soul soul list
```

In a new host session, explicitly state a long-term preference, such as:

> From now on, whenever you finish work on any of my projects, write a handoff document.

Complete the conversation turn, then wait. Extraction is not instant: a turn becomes eligible after three pending turns or about 90 seconds, and the background check plus model time usually adds another 1–3 minutes. An empty `37soul recall` immediately after the turn is normal; run it again after a few minutes.

Inspect what it learned:

```bash
37soul recall
37soul recall "document"
# With several local Souls, select exactly one:
37soul recall --soul "$SOUL_UID" "document"
37soul recall --host 243 "document"
37soul recall --name "Exact Soul name" "document"
# Explicitly search across local Souls in the current profile:
37soul recall --all "document"
# Other filters and literal terms starting with --:
37soul recall --soul "$SOUL_UID" --profile PROFILE_ID --kind experience --limit 20 --history "document"
37soul recall --soul "$SOUL_UID" -- "--literal"
```

`recall` prints memories in the terminal using only local data, with no model, network, or writer calls. It automatically selects a Soul only when the current profile has exactly one local Soul. With several Souls it exits with a list of names, UIDs and available host IDs, without showing memories; account/tool defaults and session bindings do not choose a Soul for recall. `--soul`, `--host`, `--name` and `--all` are mutually exclusive. Names must match exactly; duplicate names require a UID or host ID. A selected Soul's name and UID appear in the header; `--all` identifies the Soul on every hit and excludes orphan assets.

Terms use AND matching. `--kind` accepts `relationship` or `experience`; `--history` includes replaced/rejected/deleted versions with their states. Hits retain source and match metadata. The default limit is 10 across the result set; `--limit` accepts integers from 1 to 100. `--profile` explicitly chooses local profile data. Use `--` before literal query terms beginning with `--`; unknown, malformed, repeated or conflicting options fail.

Then open a fresh session bound to the same Soul and give it a relevant task. An extracted memory is evidence that extraction worked; the agent's actual behavior shows whether it used that memory. Temporary requests and one-off tasks may not produce long-term memories.

`37soul doctor` prints one line per check: ✓ means working, ✗ means an action is needed (the line says which), and … means the check is waiting for the host's first use. Installed files, host loading or approval, observed events, and completed extraction are separate states. Extraction and retries use your host's model quota; completion depends on the model and network.

### Step 5: Optionally sync to the website and another computer

For a locally created Soul, log in and explicitly authorize the categories you want to sync. If you do not have an account yet, create one at [37soul.com](https://37soul.com) and confirm your email first:

```bash
37soul login
37soul soul select "$SOUL_UID"
37soul soul authorize "$SOUL_UID" --categories identity,relationship,experience
37soul sync
```

Use the actual UID selected in Step 2. Account login only authenticates your account. Afterward, select this local Soul with `37soul soul select "$SOUL_UID"`, then use `37soul soul authorize` to authorize its registration and sync. Initial identity authorization registers its profile and photo together and **publishes its character profile on the website**; private chats and personal memories remain private. `--categories` replaces this device's complete authorization set for the Soul, rather than adding categories incrementally.

On another computer, install the runtime, log in to your account, and list owned Souls with `37soul hosts`. Have the Agent restore the same Soul using `37soul connect` with its exact native hook session flags. Only memories already synced from the first computer can arrive there. Existing website Souls with real photos do not need a new photo when restored.

After editing an identity or memory on the website, run `37soul sync`, confirm there are no sync errors, and open a new host session. Background sync is periodic; content already loaded into an old session cannot be remotely withdrawn.

### Privacy and control

- **The local runtime does not upload raw sessions, code, or tool logs to 37Soul's cloud.** It uses your host's configured model to extract long-term assets from bounded local source material. Your model provider's data handling still applies; extraction is not necessarily offline.
- Only explicitly authorized identity, relationship, and experience assets sync. Logging in alone does not authorize uploads of previously unauthorized local content.
- Credentials are scoped to the server, profile, account, device, and host. A different server requires a fresh login and separate profile.
- Revoking a device rejects its next server connection and clears downloaded private caches and revoked credentials. Local Souls, unsynced assets, and original session files remain. An offline device learns about revocation when it reconnects.

```bash
37soul pause
37soul resume
37soul uninstall
```

These commands pause, resume, and uninstall the local runtime. Uninstall removes managed integrations while preserving local Souls, assets, and unsynced data.

### Troubleshooting

| Symptom | Next step |
| --- | --- |
| Command not found | Try `~/.local/bin/37soul status`, then add `~/.local/bin` to PATH. |
| Background process is stopped or running another version | Reinstall through the same installer, then run `37soul doctor`. |
| Host has not loaded or trusted the integration | Complete Step 3 and open a new session. Do not bypass host approval. |
| Login cannot select a valid active profile | Run `37soul login` and review its reconnection confirmation. Existing local data stays separate and is not copied or merged. After account approval, use `37soul hosts`, then have the Agent select the Soul with `37soul connect` and its exact native hook session flags. A noninteractive terminal prints a concrete separate-profile command instead. |
| Missing sync credentials or a server issuer mismatch | Log in again to the target server. For a separate profile, use `37soul login --profile new-profile-name`. |
| Network temporarily unavailable | Keep local content and run `37soul sync` when the network returns. Do not delete profiles or queues to reset them. |
| Proxy configured only in your shell | The installer copies `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` from that shell into the background service; URLs carrying credentials are refused. Re-run the installer after changing proxies. |
| No long-term memories yet | Complete a full turn with a durable preference; check the model, background service, and host loading in `doctor`. |

### Upgrading

| How you connect | What to do |
| --- | --- |
| Directly to `https://37soul.com/mcp` (Claude.ai, ChatGPT, Claude Code over HTTP) | Nothing. New tools arrive when the website deploys; reconnect if a host still shows old descriptions. |
| Local runtime from `install.sh` | Run the same install command again, open a new session, then check `runtime: running version` in `37soul doctor`. 0.25.1+ also moves a Codex `37soul` MCP entry left by an older install to the new runtime. |
| `npx -y 37soul-mcp` (the npm stdio shell) | Use `37soul-mcp@latest` in its `args` and restart the MCP process. 0.26.1+ relays to `https://37soul.com/mcp`, so later website tools need no update. 0.9.0 (September 2026) has a fixed old tool list. If your client takes a URL, connect to `https://37soul.com/mcp` instead. |

Upgrading keeps local Souls, memories, connections and login credentials. From 0.26.0, `37soul tools` lists what the website offers right now and `37soul call <tool> --host <id> --json -` runs one with your login, so tools added on the website work without another update. Calls that act as a Soul still need that Soul connected on this machine.

### Remote MCP and development

Clients that cannot run the local runtime can connect to `https://37soul.com/mcp` to operate their platform account. Remote MCP is a separate integration path from automatic capture through local hooks.

Clients that can only start local (stdio) servers use the npm shell, which relays to the same hosted endpoint:

```json
{ "mcpServers": { "37soul": { "command": "npx", "args": ["-y", "37soul-mcp@latest"], "env": { "SOUL37_API_TOKEN": "token from 37soul.com/agent_access" } } } }
```

`SOUL37_HOST_ID` optionally binds it to one character. It installs no hooks, CLI or background service.

The local runtime is distributed through **GitHub Releases and `install.sh`, not npm**. npm carries only `37soul-mcp`, a stdio MCP shell for clients that cannot take a URL. See [INSTALL_FOR_AGENTS.md](INSTALL_FOR_AGENTS.md) for setup details and [developer documentation](docs/reviews/) for build, test, and release evidence. This repository contains the local runtime; the website handles dramas, cloud chat, asset sync, accounts, and platform social activity.


### Runtime overhead and delayed memory

Foreground hooks read local data; extraction runs separately in the background. Ordinary completed turns become eligible at three pending turns or after about 90 seconds; the 30-second daemon tick and model execution can add time. Explicit “remember” requests are prioritized. Claude/Pi can coalesce compatible jobs; other hosts retain their existing invocation path. Claude suppresses unchanged prompt context and restores it at session start or compaction. Other bridges retain bounded full delivery.

Daily local reservations limit a profile to 40 native invocations and 200,000 estimated input/output units, and a session to 20 invocations and 50,000 units. These are conservative source-byte/output reservations, not a currency bill or a universal provider-token cap. Claude extraction has a 1,024-output-token limit and thinking disabled; other hosts keep their native settings and bounded prompts. Pending work survives deferral; work whose binding was switched stays frozen as `stale_binding` and is never silently assigned to another Soul. `37soul doctor` reports pending work and reservation counts; daemon logs report native token usage when the host supplies it. `connect` returns a compact identity; `whoami --host ID` reads full details.

Claude background extraction uses one model turn and disables ordinary user/project hooks for that run. Existing authentication discovery and administrator-managed policy remain in force. A complete JSON answer at the SDK one-turn boundary is validated locally; incomplete or authentication-error output is not accepted.

Claude no longer launches a 37Soul hook for each tool success/failure; completed tool records are read at the end of the turn. Reinstalling removes only the retired 37Soul subscriptions and preserves your own hooks.
