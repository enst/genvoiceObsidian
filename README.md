# Obsidian GenVoice Plugin

The GenVoice team's plugin for task notes in a shared Obsidian vault.

## What it does

| Feature | When | What changes |
| --- | --- | --- |
| Template picker | You create a new, empty note | The chosen template is written into that note, with `{{date}}` replaced by today and you added to `people` and `createdBy` |
| Last edit date | You edit a note | The `updatedDate:` line in the properties becomes today (once a day, not on every key) |
| Entry header | You start a new entry below the `+++` line of a task note | A separator line, today's date and your username are inserted above it |
| People clean-up | After you save a note that has both `people` and `assignedTo` | One name per line, lower case, no duplicates; everyone in `assignedTo` is also in `people` |
| Archiving | After you set `status: archived` | The note moves to `<top folder>/_Archived/<year>/<month>/<name>_<YYYYMMDDHHmm>.md` |
| **Status picker** (properties panel) | You click the value of `status` | A menu opens with the choices from `All/status.md`, in the order of that file; the one you pick becomes the `status` |
| **People picker** (properties panel) | You click the value of `people`, `assignedTo` or `createdBy` | A window lists the collaborators (the notes in `All/Collaborators/`) with a tick on those already there. In `people` and `assignedTo` the name you pick is added, or removed if it was ticked; in `createdBy` it replaces the name that was there |
| **Set Task Status** (editor menu, and a command you can bind to a hotkey) | You pick a status | The same choices, for the note you are in |
| **Assign Task To** (editor menu) | You pick a collaborator | `assignedTo` and `people`; choices are the notes in `All/Collaborators/` |
| **Validate People in Folder** (command) | You run it | People clean-up for every note in the active note's folder and its subfolders |
| **WeCom notifications** | You assign a task or change its status | Nothing in the vault: a message is posted to the team's WeCom group, see [below](#wecom-notifications) |
| **Desktop notifications** | Someone else assigns a task to you, or changes the status of one of yours, and the change reaches this computer | Nothing in the vault: a system notification on this computer; click it to open the note, see [below](#desktop-notifications) |

The folders and keywords can be changed in the plugin settings. Dashboards built on these properties need the Dataview plugin.

The status choices are whatever `All/status.md` lists, one per line. To type a status by hand all the same, hold Alt, Ctrl, ⌘ or Shift while clicking the value, or move to it with the keyboard.

Clicking the value of `people`, `assignedTo` or `createdBy` works the same way, with a window you can search instead of a menu: a list of collaborators is too long for a menu, which cannot scroll. Type a few letters to narrow the list, then pick a name with the mouse or with Enter. For `people` and `assignedTo` the window stays open so you can pick several; Esc or a click outside closes it.

- Someone you add to `assignedTo` is added to `people` as well, exactly as with **Assign Task To**. Picking a ticked name in `assignedTo` unassigns that person and leaves them in `people`.
- Someone who is assigned cannot be taken out of `people`; the window marks them `assigned` and tells you to unassign them first.
- `createdBy` holds one person: the name you pick replaces the one that was there, and the window closes. `people` is not touched.
- A name that is in the list but is not a collaborator (left over from earlier) is shown too, so that you can remove it.
- The × on a name still removes it, and holding Alt, Ctrl, ⌘ or Shift while clicking, or moving to the value with the keyboard, still lets you type a name by hand.

## Rules the plugin follows

**It only reacts to what you do on this computer.** Obsidian reports a change made by a sync tool exactly like a change you typed: the note is "modified", re-indexed, and reloaded into the editor if it is open. The plugin therefore checks, before every automatic change, that the editor holds text that is not on disk yet, or that the file was written just now while you were working on that note. A colleague's change that arrives by sync is left alone: their copy of the plugin has already handled it. Without this check every computer rewrites and moves the same note at the same moment, which is where conflict copies and duplicate archives come from.

**It changes only the property it means to change.** Properties are edited line by line. Dates (`2026-03-30`), empty values, comments, quotes and the order of the other properties stay exactly as they were. A property written in a form the plugin does not read (nested YAML, multi-line strings) is not touched.

**Just looking at a note never changes it.**

**Notes in `_Archived` and in the template folder are never moved.** A note at the vault root is not archived either, because there is no folder to archive it into; the plugin says so.

### With SyncHub

When the vault is synced by SyncHub, the plugin reads the two files SyncHub keeps in `.synchub/`:

- A note inside a personal folder (`个人/<name>/…`) is archived to `个人/<name>/_Archived/…`.
- A note you cannot write to gets no automatic changes, and the menus tell you it is read-only.
- If you cannot write to the archive folder, the note stays where it is and you are told.

In a vault without SyncHub nothing is restricted.

## WeCom notifications

When you assign a task to someone, or change the status of a task, the plugin posts one message to a WeCom (企业微信) group and mentions the people concerned. There is no server involved: the message is sent by the computer on which the change was made.

### Setting it up

1. In the WeCom group, add a message push (消息推送, formerly "group robot") and copy its webhook address.
2. In the vault, create the settings note `All/wecom.md` with these properties (the path can be changed in the plugin settings):

   ```yaml
   ---
   wecomKey: 00000000-0000-0000-0000-000000000000   # the key, or the whole webhook address
   notify: [assigned, status]   # optional. Both by default
   folders: [Web, Servers]      # optional. Only notes in these folders; every folder by default
   exclude: [Web/Private]       # optional. Notes in these folders are never announced
   skipStatus: [archived]       # optional. Statuses that are not announced; `archived` by default
   language: zh                 # optional. zh (default) or en
   ---
   ```

3. In each note in `All/Collaborators/`, add the property `wecom` with that person's WeCom account id (成员账号). Someone without it is named in the message but not mentioned.

Everyone who syncs the vault gets these settings; nobody configures anything on their own computer. To check the key, run the command **Send a WeCom test notification**. The test message mentions you, so it also tells you whether the account id in your own collaborator note is right.

### What is sent, and when

| You do | Message | Who is mentioned |
| --- | --- | --- |
| Add someone to `assignedTo` (menu, properties panel, or typing the name) | `mark 把《Fix login》指派给了 wang` | The people you added |
| Change `status` | `mark 把《Fix login》的状态从 open 改成了 closed` | Everyone in `assignedTo` and `createdBy` |

The text names people as they are named in the vault. The mention itself is added by WeCom at the end of the message (`@` and the person's WeCom name), for everyone whose collaborator note has a `wecom` account id: the plugin sends a text message with those ids in its `mentioned_list`.

- **Only your own changes on this computer send anything.** A change that arrives by sync never does, so each change is announced once, by the computer where it was made. This is the same rule the plugin follows for its automatic edits.
- **One message per note, after it has been quiet for 15 seconds.** Everything you changed in that time goes into one message, and a change you undid is not announced. You are never mentioned for your own change, and a change that concerns nobody but you sends nothing.
- A status that is filled in for the first time is not a change. `archived` is not announced unless `skipStatus` says otherwise.
- The message holds your username, the title and path of the note, the names and the two statuses. Never the text of the note.
- A message that cannot be delivered (you are offline) is kept on this computer and sent later; after a day it is dropped. When you quit Obsidian, whatever is still waiting is sent right away.
- In a SyncHub vault, a note you cannot write to sends nothing.
- **Send notifications from this computer** in the plugin settings turns it off for one computer.

Without a server there are no scheduled reminders (due dates, daily summaries) and no private messages: a WeCom webhook can only post to its group.

### Keeping the key safe

Anyone who has the key can post to the group. It belongs in the vault and nowhere public: not in this repository, not in an issue, not in a screenshot. The plugin only ever posts to WeCom's own address (`qyapi.weixin.qq.com`), whatever the settings note says, so editing that note cannot send the messages anywhere else. When someone leaves the team, replace the message push in the group and put the new key in the settings note.

## Desktop notifications

When a change made by someone else reaches your computer and concerns you, the plugin shows a system notification: top right on a Mac, bottom right on Windows. Click it and Obsidian comes to the front, restored if it was minimized, with the note open.

| A change synced from someone else | Notification |
| --- | --- |
| Adds you to `assignedTo` | **Fix login**<br>指派给了你<br>Web |
| Changes the `status` of a task assigned to you or created by you | **Fix login**<br>状态从 open 改成了 closed<br>Web |

The title is the note's, the last line its folder. It is the other side of the WeCom notifications: a WeCom message is sent by the computer where a change was made, while a desktop notification can only appear on your own screen, so it is shown by the computer the change arrives at. Nothing needs to be set up in the vault; the language follows `language` in the WeCom settings note (Chinese by default).

- **Only changes that come from elsewhere.** A file written on this computer, by you, by the plugin or by any other program, has the moment it was written as its modification time. A file written by a sync tool carries the time it was saved on the other computer, and syncing takes at least a few seconds. That is how the two are told apart.
- **Only while Obsidian is open.** Minimized or behind other windows is fine. With its window closed (on Windows, closing the window quits Obsidian) nothing is shown. A change saved more than 15 minutes before it arrives, because Obsidian was closed or the computer asleep, is not shown either.
- A new note is shown a couple of seconds after it arrives. A note that someone moved or renamed arrives as a new note followed by the deletion of the old one, and is not announced as new.
- At most three notifications a minute; anything beyond that is summed up in one.
- `archived` is not announced, nor are notes in `_Archived`, templates, the settings note and sync conflict copies. A status filled in for the first time is not a change.
- **It does not say who made the change**: the vault records when a note was last edited, not by whom. A change you made yourself on another of your computers is announced too.
- Your username in the plugin settings must be your name in `All/Collaborators/`. While it is `placeholder` nothing is shown.
- **Show desktop notifications on this computer** in the plugin settings turns it off for one computer. **Show a test notification** next to it (also the command **Show a test desktop notification**) shows one at once.
- **If the test notification does not appear, notifications for Obsidian are turned off in the system**: on a Mac, System Settings → Notifications → Obsidian → Allow notifications; on Windows, Settings → System → Notifications. The plugin cannot tell: Obsidian reports every notification as shown either way. A Mac asks once, the first time Obsidian sends a notification; if Obsidian was turned off there before, it shows nothing and does not ask again.
- The mobile app has no system notifications.

## Development

```
npm ci
npm run build   # type-check, then bundle main.ts into main.js
npm test        # unit tests, and the whole plugin against a fake Obsidian
npm run dev     # rebuild on change
```

- `main.ts` wires Obsidian's events to the features.
- `src/logic.ts`, `src/frontmatter.ts`, `src/people.ts`, `src/notify.ts` and `src/desktop.ts` hold the decisions, the text rewriting and the notification rules as plain code with no Obsidian imports. They are what the unit tests cover.
- `test/fake-obsidian.mjs` is the fake Obsidian. It fires events in the order the real application does (measured on Obsidian 1.15.1); `test/plugin.test.mjs` uses it to check what the plugin does when you type, and what it leaves alone when a change arrives by sync; `test/wecom.test.mjs` does the same for the WeCom notifications, with a fake network, and `test/desktop-plugin.test.mjs` for the desktop notifications, with a fake `Notification`.

`main.js` is committed: it is the file that gets installed. Rebuild it before committing a change to the source.

### Releasing

People get the plugin through BRAT, which installs from the releases of this repository.

Releases are numbered one after the other: 1.0.18, 1.0.19, 1.0.20, 1.0.21. Nearly everything described above came with 1.0.19, the first release after 1.0.18; picking `createdBy` came with 1.0.20; desktop notifications came with 1.0.21. (Between the two, the version in `manifest.json` was raised with every commit, up to 1.0.44, without anything being released; those numbers are not releases.)

1. Raise the version in `manifest.json`, `manifest-beta.json` and `package.json`, and add it to `versions.json`. `manifest-beta.json` is a copy of `manifest.json`: BRAT before 1.1.0 reads it on `main` to decide which release to install.
2. `npm run build`, `npm test`, commit to `main`.
3. Tag the commit with the version, and say in the message of the tag what changed; it becomes the text of the release:

   ```
   git tag -a 1.0.45 -m "What changed, in a few lines"
   git push origin main 1.0.45
   ```

Pushing the tag starts `.github/workflows/release.yml`, which checks that the tag is on `main` and equals the version in the two manifests, and publishes a release with `main.js`, `manifest.json` and `styles.css` as they are at that commit. Nothing else publishes a release: a push to `main` without a tag changes nothing for anyone.

Requires Obsidian 1.1.0 or later.
