# Back up and recover this installation

Keep a coordinated database backup and a copy of the objects in the private **app-files** bucket. Try the restore in a separate installation before treating a backup as usable. For a local rehearsal, use synthetic records and accounts.

## Capture a recovery point

1. Choose a quiet window for database and file changes so both copies describe the same state. Record the app revision, source project reference, recovery time, and the number of application records and attachments.
2. Capture a Supabase database backup or follow the portable export procedure for your installation. Include the application schemas and the Auth user identities you intend to recover. Confirm the scope of a CLI dump explicitly because its standard schema selection omits managed schemas. Record the required Auth settings and provider configuration names separately. Keep keys and connection strings in the operator's existing secret storage. [Supabase backup](https://supabase.com/docs/guides/platform/backups) · [Portable database backup](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
3. List the objects in **app-files** and download them with authorized Storage access. Save the original object keys and content types alongside the files. Database backups track object references, so the files need their own copy. Keep the database and files together in access-restricted, encrypted storage. [Supabase Storage download](https://supabase.com/docs/reference/javascript/storage-from-download)

## Restore into a separate installation

1. Create a separate target with the matching application schema and an empty dataset. Verify its project reference and keep the target's own keys and Auth configuration. Keep mail, text, payments, and scheduled jobs disabled during verification.
2. Restore the database using the supported path for the target. Upload each object to the target's private **app-files** bucket under its original key. Preserve the file content type.
3. Sign in with a restored owner account. Check the role and one known record, then download a private attachment through the workspace. Compare its bytes or checksum against the backup. Use an unrelated account to confirm the private record and attachment are outside its access. Reconcile record and object counts.
4. Review pending messages, scheduled work, and provider settings with the operator before connecting the replacement to any live service.

## Rehearse the database step on two local projects

For a reproducible local drill, start two fresh Supabase projects from this repo's schema with separate project IDs and ports. Seed the source with a test owner, a sample record and a private attachment. Use an empty target so the restore can run in one transaction. Set the two database container names and the private output directory in your terminal. The local Supabase CLI names database containers **supabase_db_<project-id>**.

```sh
(
set -eu
case "$source_db_container" in supabase_db_*) ;; *) exit 1 ;; esac
case "$target_db_container" in supabase_db_*) ;; *) exit 1 ;; esac
test "$source_db_container" != "$target_db_container"
test "$(docker exec "$target_db_container" psql -U postgres -d postgres -Atqc \
  'select (select count(*) from public.app_records) + (select count(*) from auth.users)')" = 0
umask 077

docker exec "$source_db_container" pg_dump -U postgres -d postgres \
  --data-only --no-owner --no-privileges \
  --table='public.*' --table=auth.users --table=auth.identities \
  > "$private_output_dir/application-data.sql"

docker exec -i "$target_db_container" psql -X -U postgres -d postgres \
  -1 -v ON_ERROR_STOP=1 \
  -c 'LOCK TABLE public.app_records, auth.users IN ACCESS EXCLUSIVE MODE' \
  -c 'DO $restore$
    BEGIN
      IF EXISTS (SELECT 1 FROM public.app_records) OR EXISTS (SELECT 1 FROM auth.users) THEN
        RAISE EXCEPTION USING MESSAGE = $$Restore target contains records or users.$$;
      END IF;
      IF to_regclass($$public.app_document_sequence$$) IS NOT NULL THEN
        DELETE FROM public.app_document_sequence;
      END IF;
    END $restore$;' \
  -c 'SET session_replication_role = replica' -f - \
  < "$private_output_dir/application-data.sql"
)
```

In this local-only example, the temporary restore session accepts circular references while loading rows already validated by the source. It copies Auth users and identities, so the restored owner can sign in again. For hosted migrations and Auth settings, use Supabase's supported procedure above. After the database step, copy the private attachment through Storage and perform the verification in the preceding section.
