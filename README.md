# Pin Commenter (pincommenter)

A flexible moderation app built on the Devvit Web platform. It can schedule a standard top-level comment on a new post and, when a rule matches, a comment for the first matching keyword or regex rule. With `matchBehavior` set to `both` and standard comments enabled, it posts both; otherwise a rule match posts only the rule-specific comment. Comment stickying and locking are controlled by separate settings.

## 💻 Source Code & Contributions

The source code for this project is fully open-source. You can view the code, report issues, or contribute directly on GitHub:
**[chi-os/pincommenter](https://github.com/chi-os/pincommenter)**. The program logic is also available as a [graph](https://github.com/chi-os/pincommenter/blob/main/logicgraph.html).

---

## How It Works

The app operates through an automated trigger-and-scheduler pipeline backed by Redis state:

1. **Post submission and exclusions:** The app checks the post's author and flair. Posts by moderators or approved users are skipped only when the corresponding setting is enabled. Flair text is trimmed and compared exactly, without regard to case, against the comma-separated exclusion list.
2. **Rule evaluation:** Enabled keyword rules are checked against the post title and body, in order; the first matching rule is used. Keywords are case-insensitive substrings, and regular expressions use case-insensitive matching. If no keyword rule matches, the standard comment is used when enabled.
3. **Scheduled comments:** When at least one comment is selected, the app schedules a job after the configured delay. Invalid delays or values below one second fall back to 60 seconds. Before posting, the app checks that the post still exists and its flair is not excluded. If a rule matches and `matchBehavior` is `both` while standard comments are enabled, the standard comment is posted first, followed by the rule-specific comment. A detected rate-limit error is retried once after six seconds.
4. **Flair changes:** The app checks flair exclusions on post submission and again before posting. When a post-flair update results in an excluded flair, the app cancels its pending job and removes tracked comments from that post.

---

## Key Features

- **📌 Auto-Sticky:** Optionally marks generated comments as distinguished and sticky.
- **⚡ Configurable Delay:** Set a delay before the scheduled comment job runs.
- **🔍 Regex & Keyword Matching:** Define granular rules with the `=>` delimiter to route specific topics to tailored guidance.
- **🛡️ Rate-Limit Retry:** Retries a comment once after a six-second pause when a rate-limit error is detected.
- **🔀 Flexible Output Modes:** Control whether a keyword match posts only the keyword response or both the standard and keyword comments.
- **🎛️ Case-Insensitive Flair Exclusions:** Skip matching posts at submission and before commenting; remove tracked comments when a post-flair update makes the flair excluded.
- **👤 Dynamic Personalization:** Use the `{{author}}` placeholder in any comment string to address the creator directly.

---

## Configuration

Settings are fully integrated into Reddit's native Mod Tools (**Mod Tools -> Apps -> pincommenter**). The interface is structured into three distinct sections:

### 1. General Setup & Exceptions

- **Ignore Moderators:** Skip posts created by subreddit moderators.
- **Ignore Approved Users:** Skip posts submitted by approved community members.
- **Pin Bot Comment (Sticky):** Automatically sticky bot comments.
- **Lock Bot Comment:** Lock generated comments after posting.
- **Ignored Post Flairs:** Comma-separated list of exact post flairs to ignore (case-insensitive).
- **Wait Time:** Delay in seconds before the scheduled comment job runs. Invalid values or values below one second fall back to 60 seconds.

### 2. Standard Comment Setup

- **Enable Standard Comment:** Toggle the default community comment.
- **Standard Comment Text:** The fallback template (supports `{{author}}` and `\n` for line breaks).

### 3. Keyword Triggered Setup

- **Enable Keyword Comments:** Toggle topic-specific rule evaluation.
- **Keyword Rules:** Use `keyword => comment` or `regex:pattern => comment`. Separate rules with `;;` or, when not using `;;`, put one rule on each line. If `;;` appears, it is used as the rule separator, so use it when a comment contains line breaks. The parser also accepts the legacy `condition ::: comment` and `condition | comment` delimiters.
  - `keyword => Your custom comment`
  - `regex:\b(help|question)\b => Your regex-triggered comment`

- **Match Behavior:** Choose whether a keyword match posts only the rule-specific comment or both it and the standard comment.
  - `Only post keyword comment (Skip standard)`
  - `Post both (Standard + Keyword comment)`

### Moderator cleanup menu

The comment context menu includes **Mop Comment Thread**, and the post context menu includes **Mop Post Comments**. These actions require the moderator to have `posts` or `all` permissions. They can lock and/or remove the selected comment and its replies, or all comments on a post. The optional distinguished-comment setting skips each distinguished comment individually; replies to a skipped comment are still processed. If some actions fail, the app reports a partial failure.

The app stores the IDs of successfully posted comments and monitors their posts for excluded flair changes for up to 30 days.

---

## Changelog

### 0.2.3

- Updated Devvit to 0.15.7

### 0.2.2

- Updated Devvit
- Cleared Readme

### 0.2.1

- Updated Devvit

### 0.2.0

- Added sticky-option
- Added Linebreaks

### 0.1.0

- Initial release on the Devvit Web platform.
- Event-driven `onPostSubmit` and `onPostFlairUpdate` trigger pipeline.
- Configurable delayed comments through the Devvit Scheduler.
- Support for regex and plain-text keyword matching using the `=>` rule delimiter.
- Sticky comment functionality.
- Case-insensitive flair exclusion and dynamic comment retraction upon flair update.
- Anti-spam rate-limit recovery mechanisms.
