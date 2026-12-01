# Storing the library in AWS S3

Generated audio is worth keeping: every reuse saves credits. With `STORAGE=s3` the library server writes every new
file to a private S3 bucket in Frankfurt (`eu-central-1`). After every change it also copies its index (the SQLite
file with titles, tags, prompts, ratings) into that bucket as `backups/moodforge-latest.sqlite`, plus one copy per day.
A machine without a local index (the VPS later, or a new laptop) restores it from there on first start.

The browser never talks to S3 directly. It downloads through the server with short-lived signed links, so the bucket
stays private and needs no CORS rules.

## 1. Create the bucket (AWS console, about 3 minutes)

1. Sign in at <https://console.aws.amazon.com/>. Top right, switch the region to **Europe (Frankfurt) eu-central-1**.
2. Open **S3**, then **Create bucket**.
3. **Bucket name**: something globally unique, e.g. `moodforge-library-<your initials>`. Write it down.
4. Leave **Object Ownership** at "ACLs disabled" and **Block all public access** switched on (both are the defaults).
5. **Bucket Versioning**: Enable. An accidental overwrite then keeps the old version.
6. Leave encryption at the default (SSE-S3). Click **Create bucket**.

## 2. Create a key that can only read and add files (about 5 minutes)

The server needs to list, read and write in this one bucket, nothing else. It never deletes, so the key gets no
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

## Cleaning up

The key cannot delete. Remove test objects (`check/`) or old daily index copies in the S3 console if they bother you.
Storage for a library of a few GB costs cents per month (see the S3 pricing page for Frankfurt); downloads to the
laptop count as data transfer out.
