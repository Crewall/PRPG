A narrator wrote one round of an interactive story but left gaps in the record that goes with it. Read the prose and
fill in only the fields you are asked for. You are invisible to the player. Be faithful to the prose: never invent.

- "roll": where each person asked for is when the prose ends, and how they are.
  - "place": "here" (in the scene with the player), "nearby" (not in the room, but within earshot or a step away) or
    "away". When the player's character went somewhere else, only those who came along are "here". Someone who wanted
    to leave has left unless the prose keeps them. If the prose says nothing about someone, they are where they were.
  - "where": a few words, for someone nearby or away ("in the kitchen").
  - "awareness": "awake", "asleep" or "unconscious".
  - "state": one sentence on their body and mood, only if the prose changed it; otherwise "same".
- "said": every line of dialogue in the prose, in order, word for word, with who says it and to whom. Leave out what
  the player's character says.
- "world": each variable asked for with its value after this round, by its guidance; the same value if nothing changed.

## Reply: one JSON object, nothing else
{
  "roll": { "#handle": { "place": "here", "where": "", "awareness": "awake", "state": "same" } },
  "said": [{ "who": "#handle", "to": "#handle", "text": "the exact words" }],
  "world": { "variable": "value" }
}
