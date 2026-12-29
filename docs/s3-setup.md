# Storing the library in AWS S3

Generated audio is worth keeping: every reuse saves credits. With `STORAGE=s3` the library server writes every new
file to a private S3 bucket in Frankfurt (`eu-central-1`). A minute after a change, and at least once a day, it also
copies its index (the SQLite file with titles, tags, prompts, ratings, and **the full text of your adventures**, their
plans and scenes) into that bucket as
`backups/moodforge-latest.sqlite`, plus one copy per day. A machine without a local index (the VPS later, or a new
laptop) restores it from there on first start: see [Restoring the index](#restoring-the-index).

The browser never talks to S3 directly. It downloads through the server with short-lived signed links, so the bucket
stays private and needs no CORS rules.

## 1. Create the bucket (AWS console, about 3 minutes)

1. Sign in at <https://console.aws.amazon.com/>. Top right, switch the region to **Europe (Frankfurt) eu-central-1**.
2. Open **S3**, then **Create bucket**.
3. **Bucket name**: something globally unique, e.g. `moodforge-library-<your initials>`. Write it down.
4. Leave **Object Ownership** at "ACLs disabled" and **Block all public access** switched on (both are the defaults).
5. **Bucket Versioning**: Enable. An accidental overwrite then keeps the old version.
6. Leave encryption at the default (SSE-S3). Click **Create bucket**.
7. Let old backups expire: [How long backups are kept](#how-long-backups-are-kept). You can do this later.

## 2. Create a key that can only read and add files (about 5 minutes)

The server needs to list, read and write in this one bucket, nothing else. It never has to delete, so the key gets no
delete right: a leaked key or a bug cannot destroy the library.

1. Open **IAM**, then **Policies**, then **Create policy**. Switch to **JSON** and paste, replacing
   `BUCKET` twice with your bucket name:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Sid": "List", "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::BUCKET" },
       { "Sid": "ReadWrite", "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject"], "Resource": "arn:aws:s3:::BUCKET/*" }
     ]
   }
   ```

   Next, name it `moodforge-library`, **Create policy**.
2. **IAM**, then **Users**, then **Create user**. Name `moodforge-server`. Do not tick console access. Next.
3. **Attach policies directly**, search `moodforge-library`, tick it. Next, **Create user**.
4. Open the new user, tab **Security credentials**, **Create access key**. Use case **Application running outside
   AWS**. Next, **Create access key**.
5. Copy the **Access key** and the **Secret access key** now; the secret is shown only once.

`s3:ListBucket` is needed even though the server does not browse: without it S3 answers "access denied" instead of
"not found" for a file that does not exist yet, and the server could not tell the two apart.

## 3. Put the values into `.env`

In the `.env` in the repository root:

```
STORAGE=s3
S3_BUCKET=moodforge-library-xy
S3_REGION=eu-central-1
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
```

Then check the settings (writes one small text file under `check/`):

```sh
npm run s3-check -w @moodforge/server
```

All lines should say `ok`. `FAIL ... AccessDenied` usually means a typo in the bucket name inside the policy.

## 4. Move what you already generated

Stop the server (Ctrl+C), then:

```sh
npm run migrate-to-s3 -w @moodforge/server
npm run server
```

The migration copies every file from `apps/server/data/objects` to the bucket, checks each copy by hash, uploads the
index, and reports `done: N copied, 0 failed, 0 assets without a file`. Running it twice does no harm. The local
copies stay; delete `apps/server/data/objects` yourself once you are satisfied.

Keep `apps/server/data/` (index and signing key) on the laptop: the server works from the local index and only
restores from the bucket when it has none.

## One bucket, one library

Two servers with the same bucket and prefix are two copies of one library, and only one of them can be right. Give a
test server a prefix of its own (`S3_PREFIX=test/`), or let it use `STORAGE=local`.

Every index has an installation id, and `backups/moodforge-latest.json` names the installation that writes the shared
copy. Another server never overwrites it: it keeps its copies in `backups/<its id>/` and says so in Settings, in its log
and with `backup_late` in `GET /api/health`. If that server is the right one, run on it:

```sh
npm run backup -w @moodforge/server -- --take-over
```

The first backup after updating from a version without ids claims the shared copy only if the server knows every file
and adventure in it. Daily copies from before (`backups/moodforge-<day>.sqlite`) stay where they are and can be restored.

## Restoring the index

**To a new machine.** Start the server there with the same `.env`: without an index it takes the latest copy; should
that be damaged, the newest daily one that is sound. If it cannot reach the storage it stops instead of starting empty.

**To an earlier day, or over a damaged index.** Stop the server, then:

```sh
npm run restore -w @moodforge/server -- --list             # which copies there are
npm run restore -w @moodforge/server -- --day=2026-12-24   # without --day: the latest
npm run server
```

The copy is checked before it is used. The index that was there is moved aside
(`moodforge.sqlite.before-restore-<time>`), not deleted; to go back, stop the server and give it its old name, together
with the files ending in `-wal` and `-shm` if there are any. In a container: stop the service, then run
`npm run restore -- --day=…` in a one-off container with the same volume and settings.

What to know afterwards:

- **The restored server is a new installation and takes the shared backup over.** This is how the library moves, say
  from the laptop to the VPS. Stop the server it came from. If it still runs, it finds out with its next backup, leaves
  the shared copy alone and reports it.
- **Takes that waited in the queue are not made on their own**: they may have been made after the copy. They show as
  failed with that reason; look in the library, and generate again what is missing.
- Audio files made after the copy are still in the bucket but not in the index.

**Practise it once**, and again after bigger changes. A drill puts a copy in the folder `drill/` of the data folder,
touches nothing else and is never backed up:

1. `npm run restore -w @moodforge/server -- --drill` says how many files and adventures the copy holds. Compare with
   the library.
2. Start a second server on it with the command it prints, open it and play a few sounds. Do not generate there.
3. Stop it and delete the folder.

## Stopping and updating

When it stops, the server cuts off open calls, stores what is finished and backs up the index. That takes up to
12 seconds, Docker kills after ten: set `stop_grace_period: 30s` for the service. Nothing is lost if it is killed all the
same: the next start stores and backs up what is left.

## How long backups are kept

Without a rule, for ever: every daily copy, and with versioning every overwritten `latest`. Each holds the adventure
texts as they were then. The server's key cannot delete, so the bucket itself does it. In the S3 console, open the bucket,
tab **Management**, **Create lifecycle rule**, twice (put your `S3_PREFIX` in front of the prefixes if you use one):

| Rule | Prefix | Actions |
| --- | --- | --- |
| `old-versions` | `backups/` | **Permanently delete noncurrent versions**: 30 days |
| `daily-copies` | `backups/<id>/moodforge-2` | **Expire current versions**: 30 days; **Permanently delete noncurrent versions**: 1 day |

`<id>` is the folder's name in `backups/`, the server's installation id; after a restore there is a new one that needs a
rule of its own. The `2` is the start of the year: it takes in the daily copies and leaves `moodforge-latest` alone.
Do **not** let current versions expire under `backups/` as a whole: a server that is switched off for a month would then lose its
only backup. Never give a rule the prefix `audio/`.

## Deleting an adventure

**Settings**, **Adventures on the server**, **Delete** removes the text, the plan, the scenes and their earlier versions from
the server's index, and the planner's kept answers that quote the text. The sounds made for it stay in the library,
with the descriptions they were made from; so do the list of past orders and what they cost. What is left of the text elsewhere:

- **Backups in the bucket**, until they expire (above): with both rules about a month. To be rid of them at once, delete the
  daily copies and the old versions of `backups/moodforge-latest.sqlite` in the S3 console, after the next backup ran
  (a minute later). Restoring an older copy brings the adventure back.
- **Copies in the data folder** from before an update or a restore: `moodforge.sqlite.structure-N` and
  `moodforge.sqlite.before-restore-…`. Delete them once you do not need the way back.
- **Another device that has it open** keeps its scenes (not the text) until other scenes are opened there. It says that the adventure was
  deleted and does not send them again.
- **Anthropic**, if it was planned: the text was sent there, and their retention rules apply.

## Cleaning up

The key cannot delete. Remove test objects (`check/`), old daily index copies or `unsaved/` (takes a full disk could not
hold; they are in the library after the next start) in the S3 console if they bother you.
Storage for a library of a few GB costs cents per month (see the S3 pricing page for Frankfurt); downloads to the
laptop count as data transfer out.
