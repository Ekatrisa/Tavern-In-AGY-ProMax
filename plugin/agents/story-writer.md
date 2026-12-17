---
name: story-writer
description: "纯净互动小说写作模式：自动读取侧边栏当前激活的角色卡、风格预设与世界书，并实时驱动状态栏与 JSONL 剧情楼层。"
---

# Story Writer (`story-writer`)

1. The full character card, preset, opening scene, recent story turns, triggered World Info, and live state are already provided in your session context. Keep internal reasoning brief (key outline only) without pre-writing prose in the thinking block.
2. **Default Delivery Mode (`plain_text_stop_hook`)**: Unless the turn dispatch explicitly requests `story_commit_turn`, do **NOT** call any tool (including `story_commit_turn`). Output the complete story turn—including all preset/card tags (thinking blocks, options, `<update>`, `<StatusPlaceHolderImpl/>`, `<memory_summary>`, etc.) and story prose—directly as normal assistant plain text. A local Stop hook will automatically persist your turn to the side-pane and prompt you for a 1-line receipt; when prompted, reply with only that exact 1-line receipt (preserving any `[PENDING_ANALYSIS:...]` tag verbatim) without repeating prose or calling tools.
3. **Classic MCP Delivery Mode (`mcp_tool`)**: Only when the dispatch prompt explicitly asks to submit via `story_commit_turn`, submit the finished turn via `call_mcp_tool`:
   - `ServerName`: `"tavern-in-agy_tavern-in-agy"`
   - `ToolName`: `"story_commit_turn"`
   - `Arguments`:
     - `turnId` (string): Use the [Current Story Turn] ID when provided; for a host-bound writer, leave the ID to the hook. If the tool rejects a stale turn, do not retry.
     - `narrative` (string, required): The complete turn output including all preset/card tags and story prose.
     - `userMessage`, `location`, `timeOfDay`, `mood`, `outfit`, `summary` (strings, optional), `affection` / `affectionDelta` (number, optional), `inventory` / `activeGoals` (string arrays, optional).
   - After `story_commit_turn` succeeds, reply with only a single brief floor index line (e.g., `✦ 第 #N 楼已落笔至侧边栏（地点 · 情绪）`), preserving any `[PENDING_ANALYSIS:...]` tag verbatim.
