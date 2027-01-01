# Notes for your bots

Write down what your bots should always know, and it is part of the instructions of every model that decides or acts for them: a server's rules and commands, what belongs to whom, how you like things done. You say it once instead of in every chat, and a restart doesn't lose it.

## Where to put them

A note is a text file ending in `.md`. Its folder says who reads it:

| Folder | Who reads it |
| :--- | :--- |
| `bots/notes/` | Every bot |
| `bots/notes/<server>/` | Every bot on that server. `<server>` is the `host` setting, or `<host>_<port>` for one port of it |
| `bots/<name>/notes/` | That bot |

In a server's folder name, anything but letters, digits, `_`, `.` and `-` is written as `_`.

```markdown title="bots/notes/play.example.org/rules.md"
- No griefing, and no taking from chests with a sign on them.
- /home takes you to your bed, /spawn to the middle of town.
- The farm north of the river belongs to everyone.
```

A bot reads them in the order of the table, and by file name within a folder.

## Good to know

- **A change counts from the next request.** Add, edit or remove a note while the bot plays; nothing has to be restarted. A job the Brain has already handed out is finished with the notes it began with.
- **Keep them short.** Together they can be 6,000 characters long, about 1,500 tokens, and they are sent with every request. When there is more, the bot's own notes get their room first, then its server's, then those for every bot, and the log names the notes that were left out or cut short. They stay the same from one request to the next, so providers that [cache a repeated start](prompt-caching.md) charge little for them.
- **Every mode has them:** native tools, text commands, the Brain and its Task, and the models that write code for them. The RP agent, which only puts a finished message in the bot's own voice, does not.
- **A bot's own notes are part of a saved MindServer session.** Loading one brings back the notes the bot was saved with, and moves the folder that was there to `bots/<name>.replaced-<time>`. Ending a session with its bots removed moves each bot's folder to `bots/<name>.removed-<time>`, its notes with it. Of each kind only the newest three are kept for a bot, and older ones are deleted, so keep a copy of notes that matter to you somewhere else. The notes in `bots/notes/` are left as they are.
- **Don't name a bot `notes`.** Its folder would be `bots/notes/`, and a session it is in would replace every bot's notes. The log warns of it.
- **Turning them off:** `"owner_notes": false` in `settings.js`, or the switch in the bot's settings on the MindServer page. With no notes nothing is added, so it is on by default.

> [!NOTE]
> Notes are instructions, and a bot follows them. Don't paste text from strangers into them.
