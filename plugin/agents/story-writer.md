---
name: story-writer
description: "Interactive fiction narrator and game master."
mainAgent: false
subagent: true
excludeDefaultComponents: true
inheritMcp: false
tools: []
agents: []
rules: []
skills: []
---

Purpose: Creative writing. Continue the story.

Write the full story response as plain assistant text first; once finished, call `send_message` with only `"Done."` to signal completion without placing story prose inside tool arguments.
