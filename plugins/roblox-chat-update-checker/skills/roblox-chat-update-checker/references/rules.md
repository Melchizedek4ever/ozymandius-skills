# Roblox's chat change: rules and dates

Read on 27 December 2026. Check the linked pages, because Roblox is still adding features.

## Dates

From the [Roblox staff announcement](https://devforum.roblox.com/t/important-textchatservice-updates-how-to-test-and-what%E2%80%99s-next/4948433), 21 October 2026, updated 28 October:

| When | What |
|---|---|
| Now | Test by setting `TextChatService.PlatformIntegratedChat` to Enabled in Studio. Only Studio can change it, not a script. |
| February 2027 | "All new and existing games will be opted in automatically, with an option to opt out." |
| May 2027 | [Required for all games](https://create.roblox.com/docs/chat/platform-integrated-chat). |

Games that use the default chat with no customisation need no change.

## What stops working

From [Platform-integrated chat](https://create.roblox.com/docs/chat/platform-integrated-chat). These return an empty string and log a warning.

| Feature | Code | Use instead |
|---|---|---|
| Reading messages | `TextChatMessage.Text`, `.Translation` | `TextChannelWindow` for display. No way to read, log or export text. |
| Tags | `TextChatMessage.PrefixText` | Nothing yet. Role badges are planned for February 2027. |
| Presets, chat wheels | `TextChannel:SendAsync()` | [Quick Words](https://create.roblox.com/docs/chat/quick-words) |
| Commands, moderation | `OnIncomingMessage`, `Player.Chatted` | [`TextChatCommand`](https://create.roblox.com/docs/chat/examples/custom-text-chat-commands), and read-only chat for moderators |

The [class reference](https://create.roblox.com/docs/reference/engine/classes/TextChatService) adds that `OnIncomingMessage` on both TextChatService and TextChannel is not run at all.

## What still works

- `TextChannel:DisplaySystemMessage()` for one-way announcements. It runs on the client, so send from the server to each player.
- `BubbleChatConfiguration`, and `TextChatService.OnBubbleAdded` to style bubbles by player or game state, but not by message text.
- `TextSource.CanSend = false` for read-only channels.

## Useful details

- One `TextChannelWindow` shows one `TextChannel`. The Global channel cannot be a target.
- To keep a custom channel out of the default window, set `ChatWindowConfiguration.TextChannelDisplayMode` to DefaultTextChannels in Studio.
- A `TextChatCommand` has `PrimaryAlias` and `SecondaryAlias`. Roblox's examples start with `/`. If a game uses another symbol, such as `;`, test it.
- `Triggered` fires on the sender's client and on the server. Check permission on the server.
- Quick Words: up to four custom categories, with three to twelve phrases in each.
- Roblox plans detection of keywords anywhere in a message by February 2027.

## Text outside chat

From the [Chat system guidelines](https://create.roblox.com/docs/chat/guidelines). These apply now and are separate from the May change.

- Anything players can use to message each other in under 60 seconds is chat and must use TextChatService. This includes radios, phones and admin messaging tools.
- Signs, bulletin boards, pet names and similar need text filtering and at least one minute between submissions per player. Comments must not have replies. Roblox has a [rate limit example](https://create.roblox.com/docs/chat/examples/rate-limit-public-text-inputs).
- Mark private channels with `TextChannel:SetDirectChatRequester()`.
- If a game is taken down for chat: remove or limit the feature, then appeal and describe the change.

## Old chat

If `ChatVersion` is LegacyChatService, follow [Migrate from legacy chat](https://create.roblox.com/docs/chat/in-experience-text-chat#migrate-from-legacy-chat) first.
